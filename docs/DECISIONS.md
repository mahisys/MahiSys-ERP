# Decisions and assumptions

SPEC.md wins over this file. This file records (a) choices made where the spec was silent, (b) every `// ASSUMPTION:` in code, and (c) why each dependency was added (SPEC §19). Statutory defaults are seeded with `needs_verification = true` and must be confirmed by a chartered accountant before any go-live (SPEC §18 #10).

## Open decisions from SPEC §18 — defaults used

| # | Decision | Default used |
| --- | --- | --- |
| 1 | Single instance vs multi-tenant | Single instance per customer; every table still carries `company_id`. |
| 2 | Standalone vs Business OS pack | Standalone repo. |
| 3 | Stack | MahiSys HRMS repo was not available, so SPEC §3.2 stack. |
| 4 | GSP | `MockGspAdapter` until chosen. |
| 5 | WhatsApp provider | Meta WhatsApp Cloud API direct (`WHATSAPP_ADAPTER=meta`), no BSP. SMS through MSG91, email over SMTP. Mock when not configured. |
| 6 | Tally | Optional export adapter built: `GET /accounts/tally-export` (Tally XML). Outstanding import from Tally is not built. |
| 7 | Machine / IoT | Adapter interface only (not built yet). |
| 8 | First preset | Machined and auto components (seed data). |
| 9 | Shop-floor languages | en, mr, hi. |
| 10 | CA verification | Required; all statutory settings flagged `needs_verification`. |

## Architecture choices

- **D1. One Nest module.** Business modules are folders under `apps/api/src/modules/` with their own services. They are registered in one `AppModule` to keep dependency injection simple. Boundaries are kept by convention: a module calls another module only through its exported service, and reacts to it through domain events.
- **D2. Prisma with snake_case names.** Prisma model and field names are snake_case, matching the spec's entity names (`stock_ledger_entry`, `doc_no`), so there is no mapping layer.
- **D3. Cross-module references are plain uuid columns.** Real Prisma relations exist only between a document and its lines. This keeps modules decoupled (SPEC §3.3). Referential checks happen in services.
- **D4. Invariants in SQL.** Prisma cannot express these, so migration `20261201113900_invariants` adds:
  - a deferred constraint trigger enforcing balanced vouchers (`sum(debit) = sum(credit)`, at least two lines);
  - immutable posted vouchers (a header may only change from posted to reversed);
  - the period lock;
  - an append-only stock ledger and audit log;
  - one released drawing revision per drawing and one released BOM per item (partial unique indexes);
  - pg_trgm search indexes.
- **D5. Background work is a DB-polling worker, not BullMQ, in v1.** The worker in `apps/api/src/worker.ts` handles outbox dispatch every 2 s, plus task timers and IRN retries every minute.
  - Task timers are stored on the task row (`next_reminder_at`, `next_escalation_at`), so a missed tick is repaired on the next one. That is the reconciler SPEC §6.2 asks for.
  - It is deterministic under a fake clock in tests, and needs no extra infrastructure on single-server installs.
  - Redis remains in docker-compose for when BullMQ is added for high-volume MRP and imports.
- **D6. Sessions are in Postgres, not Redis.** They live in the `session` table and are stored as SHA-256 hashes of opaque tokens. That removes one moving part for single-server installs. Swapping to Redis touches only `AuthService`.
- **D7. The e-invoice GSP call runs outside the invoice transaction.** A slow GSP never holds row locks. The invoice is committed first as `pending`, then the IRN call runs. On timeout the status is `failed_retrying`; on screen it shows as pending.
- **D8. Money in JSON is a string.** Paise travel as integer strings because `BigInt.prototype.toJSON` returns a string. Clients must never parse money as a float.
- **D9. Customisation.** Custom fields are validated server-side against `field_definition`. Formula fields are computed by a small safe arithmetic evaluator, so `eval` is never used. Print templates use a minimal `{{field}}` / `{{#each}}` / `{{#if}}` renderer with HTML escaping.
- **D10. List framework.** Every list endpoint takes `page`, `pageSize`, `sort`, `q`, `filter` (JSON) and `format=csv`. Sort and filter fields are whitelisted per endpoint.

## Hosting on Google Cloud (owner's decision, 1 Dec 2026)

- **G1. Services.** Cloud Run runs two services per customer: `web` (public) and `api` (internal ingress). The browser only talks to the web origin, and `apps/web/app/api/[...path]/route.ts` forwards `/api/*` to the API. This means no CORS, first-party cookies, and no public API address. Webhooks enter through the same forwarder.
- **G2. One API instance.** The API runs with min = max = 1 instance and CPU always allocated, because the background worker runs inside it (D5). Moving to BullMQ, or Cloud Scheduler plus Cloud Tasks, would allow horizontal scaling.
- **G3. Database.** Cloud SQL Postgres 16 in `asia-south1` (data in India), with automated backups, 30-day retention and point-in-time recovery. Each customer has its own database in a shared instance, or a dedicated instance on request.
- **G4. Files.** Files go to Cloud Storage (`GcsStorage`, Application Default Credentials). Buckets are private, use uniform access and keep versions for 30 days.
- **G5. Secrets.** Secret Manager holds the database URL, `SECRETS_KEY` and webhook tokens. Nothing secret goes in environment variables or images.
- **G6. Migrations and bootstrap** run as Cloud Run jobs from the `migrate` image. `bootstrap.js` creates the company and first admin with no demo data.
- **G7. Images.** The Prisma client is generated inside `@mahisys/db` (`generated/client`), so the pruned `pnpm deploy` bundle used by the API image contains it. CI builds both images and smoke-tests them on every push.

## Messaging, two-factor, costing, GST (2 Dec 2026)

- **M1. Messaging adapters** live in `packages/integrations/src/messaging/providers.ts` and are chosen by `messagingFromEnv`. Request shapes follow the providers' public APIs (Meta Cloud API v21, MSG91 Flow v5) and are marked ASSUMPTION: verify against current provider docs at go-live.
- **M2. Meta inbound webhook** `GET|POST /webhooks/whatsapp/meta`. GET answers the verify-token handshake. POST is accepted only with a valid `X-Hub-Signature-256` over the raw body (Nest `rawBody: true`). Messages go through the same inbound handling as the generic webhook.
- **M3. OTP** is sent by SMS template `otp` (`params.code`). A provider failure is logged without the code; the API still answers `sent: true`, so it never reveals whether a number exists.
- **M4. TOTP two-factor** (RFC 6238, SHA-1, 6 digits, 30 s, ±1 step). The secret is encrypted with `SECRETS_KEY`. Eight single-use recovery codes are stored hashed. Login returns a signed challenge valid 5 minutes.
- **M5. Standard cost per element.** At work-order creation the cost sheet (released BOM, routing, work-centre rates, overhead %, no packing, freight or margin) is stored in `work_order.standard_breakdown`. Job cost compares it element by element with actual. `standard_cost_paise` (item standard × qty) is unchanged and still drives FG valuation and the close variance.
- **M6. GSTR-1 JSON** `GET /gst/gstr1/json?period=YYYY-MM[&gstin=]` builds b2b, b2cs, cdnr and hsn in the GST offline-tool shape (rupees, dd-mm-yyyy dates, fp MMYYYY). Unregistered-customer notes (cdnur) and b2cl are reported as warnings, not exported. Flagged needs_verification: check against the current GSTN schema before uploading.

## Known gaps (to close in hardening, SPEC §16 step 16)

- **Plant scope on document actions.**
  - What is enforced: `PermissionGuard` loads the document behind any `:id` route of a plant-scoped resource and checks its company and plant against the actor's grants. Creation checks the plant in the body.
  - Lists: users without an all-plants grant see only their own plants' documents.
- **CSRF and secrets.**
  - Cookie-authenticated writes need an `X-Requested-With` header and an allowed `Origin`. Bearer-token clients (the web app, mobile) are unaffected.
  - Integration credentials are encrypted with AES-256-GCM using `SECRETS_KEY` (`common/secrets.ts`).
- **Rate limiting.** Login and OTP are rate limited in memory per process. Put a reverse-proxy limit in front for multi-process installs.
- **File storage.**
  - Built: upload (base64 JSON, type allow-list, 15 MB cap) and HMAC-signed download links valid for 10 minutes. They go through `StorageAdapter`.
  - The only implementation today is `LocalDiskStorage` (`FILES_DIR`); an S3/MinIO adapter still needs writing for multi-server installs.

## Business-rule assumptions (marked `// ASSUMPTION:` in code)

API:
1. **A task type without an SLA rule** is due in 8 working hours with no escalation (`task-engine.service.ts`).
2. **Stock transfers between warehouses of the same GSTIN** do not post; book value moves at cost. Inter-GSTIN transfers use the `interstate_stock_transfer` posting rule, which is not exposed in the v1 UI (`stores.service.ts`).
3. **Rejected material returned before billing** posts Dr GRNI / Cr Inventory, a keyed journal through PostingService. Billed lines need a debit note, using the `purchase_return` rule (`posting.service.ts`).
4. **Customer receipts must be fully allocated to invoices in v1**, with no on-account receipts. This keeps the receivable control account equal to open documents (`finance.service.ts`).
5. **DB-polling worker instead of BullMQ** (D5).
6. **Mismatched vendor bills** (three-way match fails) are saved `on_hold` and do not post until released through `POST /purchase/bills/:id/release` with a note. Held bills are excluded from the payable invariant.
7. **Finished goods** are received from WIP at actual accumulated WIP. Standard cost is used only when the item's custom field `fg_valuation = "standard"` and a standard cost exists. The work-order close posts whatever WIP remains as production variance.
8. **Scrap in production** is valued at the average WIP cost per piece still in process at the time of rejection.
9. **Outside (job-work) operations on WIP** are tracked by the challan, which is the material-at-vendor ledger valued at WIP cost per piece. Stock items sent on a challan (with a lot) move to an "at vendor" warehouse and stay valued.
10. **A production rejection above the item limit** creates an NCR dispositioned as scrap, and alerts Quality Head and Supervisor. A review task can be added as a workflow rule.
11. **Spares consumed on a breakdown ticket** are recorded on the ticket but not posted yet.
12. **Tool life** is counted from production entries on the machine where the tool is mounted (`machine.custom.mounted_tool`).
13. **Quote follow-ups "day 3, 7, 14"** are modelled as a 14-day clock task with reminders 11 and 7 days before due, then escalation to Sales Head.
14. **"PO delivery due" and "job-work material due back"** tasks are due at 17:00 IST on the document's due date.
15. **A partial job-work receipt** keeps the outside operation open. The next operation becomes ready only when the challan is fully explained.
16. **Credit check at order acceptance** blocks when outstanding invoices + open order value + the new order exceed the limit, or when any invoice is overdue. Approval goes Accounts Head → Owner.
19. **RFQ recommendation score:** 50 % landed cost (cheapest = 100), 20 % lead time (fastest = 100), 15 % on-time %, 15 % quality % (100 − PPM ÷ 10,000). The weights are constants for now and should become settings.
18. **Files are stored on local disk** (`FILES_DIR`) until an S3/MinIO adapter is configured.
17. **A quotation is held for Owner approval** when the margin implied by the quoted rate over the cost sheet's unit cost is below the customer's margin floor, or the company default if the customer has none.

Domain package (`packages/domain`, each marked in code): see the list in `packages/domain/README.md`. Main ones:
- Scrap % is a mark-up on net quantity.
- Three-way match passes under-billing and fails only over-billing beyond tolerance.
- E-way bill validity ends at midnight of day D+N.
- With no deliveries or receipts yet, a vendor scores 100 on that dimension.
- An inspection with no readings fails.

## Statutory defaults seeded (needs_verification = true)

| Setting | Default |
| --- | --- |
| MSME payment limit | 15 days without a written agreement, 45 days with one |
| E-invoice | Reporting window 30 days, HSN 6 digits, timeout 5 s |
| E-invoice cancellation window | 24 h |
| E-way bill threshold | ₹50,000 |
| E-way bill validity | 200 km per day |
| Job-work return limit | Inputs 1 year, capital goods 3 years |
| GST rate on job-work services | 12 % |
| TDS 194C | 2 %; thresholds ₹30,000 single and ₹1,00,000 aggregate; 20 % without PAN |
| TDS 194Q | 0.1 % above ₹50 lakh |

## Dependencies and why

| Package | Where | Why |
| --- | --- | --- |
| @nestjs/* 10.4, reflect-metadata, rxjs | api | Backend framework (SPEC §3.2). |
| @nestjs/swagger | api | OpenAPI docs at `/docs` (SPEC §3.2 REST + OpenAPI). |
| prisma / @prisma/client 6.1 | db | ORM and migrations (SPEC §3.2). |
| argon2 | api, db | Password hashing (SPEC §14). |
| zod | api | Request validation with readable errors. |
| cookie-parser | api | httpOnly session cookie for the web app. |
| jest, ts-jest, supertest | api (dev) | Integration tests. Jest instead of vitest because Nest DI needs emitted decorator metadata. |
| vitest | domain (dev) | Unit tests for the pure domain package. |
| ts-node | dev | Run scripts (seed, demo data). |
| playwright-core | api | Server-side HTML → PDF for invoices (SPEC §3.2). Drives an installed Chromium (`CHROMIUM_PATH`) and downloads no browsers. |
| @google-cloud/storage | integrations | Cloud Storage adapter for files on Google Cloud (Cloud Run has no persistent disk). |
| nodemailer | integrations | Email over SMTP for the email channel (any provider). |
| qrcode-generator | api | Draws the signed e-invoice QR as an inline SVG on the PDF (same library as the web app; no native dependencies). |

## First-day usability (N)

- **N1. Bank accounts are added in the app.** A new company had no bank account record, so receipts and vendor payments could not be recorded. `POST /accounts/banks` (button "+ Bank account" on Accounts) takes bank name, account number and IFSC. The first one takes over the ready-made "Bank Account (Current)" ledger; later ones get their own ledger. Only the last four digits of the number are stored. The demo's "HDFC" ledger name is now generic.
- **N2. Issue to a department.** `POST /stores/issues` accepts `department` + `plant_id` instead of `work_order_id`. There is no work order to absorb the cost, so it posts as a negative stock adjustment (expense to the Stock Adjustment account). ASSUMPTION: a dedicated "stores consumed" account may suit a chartered accountant better; it can be added as a new account key later.
- **N3. Lot-wise stock.** A transfer with no lot chosen now moves lots oldest-first (as issues already did) instead of taking stock from "no lot", which drove the no-lot balance negative. Cycle counts are scheduled per lot, so a shortfall adjusts only that lot.
- **N4. Get-started checklist** on the owner's dashboard: customers, vendors, items, work centres and machines, BOM and routing, opening stock, bank account, team. It ticks itself and can be hidden.
- Item category: not added to the item form. Inventory accounts follow the item type, so a category is optional and a first-day user does not need it.
