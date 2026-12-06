# MahiSys Manufacturing ERP

An ERP for owner-led Indian manufacturers (20–500 people). In this ERP, **every transaction creates the next person's task**, with an owner, a due time, reminders and an escalation path.

- `docs/SPEC.md` is the source of truth.
- `docs/DECISIONS.md` records choices and assumptions.
- `docs/API.md` lists every endpoint.
- `docs/RUNBOOK.md` covers setup and operations.

## Layout

```
apps/api            NestJS modular monolith: platform + 17 modules, REST, worker
apps/web            Next.js office UI, shop-floor PWA, portals
packages/domain     Pure business logic (costing, MRP, valuation, posting rules, GST, SLA) — unit tested
packages/db         Prisma schema, SQL migrations with DB-enforced invariants, demo seed
packages/integrations  Adapters: GSP (e-invoice / e-way bill), WhatsApp/email/SMS, HRMS — with mocks
packages/ui, packages/i18n  Shared components from design tokens; en / mr / hi catalogues
design/             Reference screens and app.css tokens
deploy/docker       Production images (API + worker with Chromium for PDFs; web standalone)
deploy/gcp          Google Cloud: Cloud Build, provision / deploy / bootstrap scripts, guide
```

## Quick start

```bash
docker compose up -d                      # postgres, redis, minio
pnpm install && cp .env.example .env
pnpm --filter @mahisys/domain build && pnpm --filter @mahisys/integrations build && pnpm --filter @mahisys/db build
pnpm --filter @mahisys/api demo           # reset DB, seed Precision Components Pvt Ltd, run real transactions
pnpm dev:api                              # http://localhost:4000  (OpenAPI: /docs)
pnpm dev:web                              # http://localhost:3000  — sign in rahul@precision.example / mahisys123
```

## What is built

**Platform**
- Auth: password with argon2, OTP by SMS for shop-floor roles, TOTP two-factor with recovery codes, hashed sessions.
- Role, resource and action permissions enforced on the server, with plant scope and field-level masking.
- Full audit trail.
- Effective-dated settings.
- Gap-free number series per financial year.
- Custom fields, including formula fields.
- Form layouts, saved views, print templates.
- List framework with pagination, sort, filter and CSV export.

**Events and tasks**
- Transactional outbox with idempotent consumers.
- Task and workflow engine:
  - the owner is resolved from role, plant and shift roster, with backup and head-role fallback;
  - due times are counted on the plant working calendar;
  - reminder ladder and escalation ladder;
  - one-tap actions;
  - tasks close automatically when the document moves;
  - quiet hours with a digest.
- 33 seeded workflow rules from SPEC §6.5.
- Workflow versioning and dry run.

**Modules**
- Sales and CRM, estimation: enquiry → cost sheet → quotation (margin-floor hold) → customer PO compared line by line → order with credit check.
- Engineering: multi-level BOM with cycle check, routing, drawing revisions with one released at a time, ECN with impact list and approval.
- Planning: regenerative MRP on every accepted order, which drafts work orders and indents; capacity load; scheduling board that refuses double-booking and recalculates the promised date.
- Purchase: indent → approval matrix → rate-contract auto-PO or manual PO → acknowledgement and delivery follow-ups → vendor rating.
- Stores: stock is a ledger; weighted average or FIFO valuation; lots, heat numbers and QC hold; FIFO/FEFO issue; transfers; cycle count with variance posting; reorder; forward and backward traceability.
- Production: work-order release with QR job cards; operator entries idempotent for the offline queue; downtime routing; WIP absorption; scrap; FG receipt into QC hold; close with variance; OEE.
- Job work: challan drafted when an outside operation is reached; material-at-vendor ledger; receipts with process loss; close only when fully explained; statutory return clock; job-work bill; ITC-04 data.
- Quality: inspections with readings and calibration block; NCR and dispositions (return to vendor, scrap, use as is under approval); repeat-defect alert; test certificate with heat numbers.
- Maintenance: breakdowns are critical tasks and start the downtime clock, with a delivery-impact notice; PM slots on the board; MTBF and MTTR.
- Dispatch and GST e-invoice: one action creates the invoice, issues stock, posts sales and COGS, generates the live IRN and the e-way bill. Timeout → pending → retry with duplicate protection. Rejection → task. Cancellation only inside the window. Printing is blocked until the IRN exists.
- Finance: three-way match, with mismatched bills held unposted; MSME due-date clock; TDS; payments; receipts; ageing; job cost.
- Bank reconciliation: statement import, auto and manual match, BRS. GST return data: GSTR-1 B2B and HSN summary, GSTR-3B working. CSV import templates with all-or-nothing validation. Tally XML export of ledgers and vouchers.
- Accounts: posting service for every row of SPEC §9.2; DB-enforced balanced, immutable vouchers and period lock; general ledger; day book; trial balance; P&L with gross and net profit; vertical balance sheet with a balanced check; nightly invariants.
- Credit and debit note screens (`/notes`):
  - raise against an invoice or vendor bill with only the quantities still returnable;
  - choose what happens to the goods (QC hold, rejected, or a rate credit with no goods), with a live GST preview;
  - credit notes get their own IRN; debit notes tell the vendor on WhatsApp.
- Messaging: Meta WhatsApp Cloud API (templates, quick-reply buttons, signed inbound webhook), MSG91 SMS, SMTP email; each falls back to a mock until configured.
- GSTR-1 JSON in the GST offline-tool format (b2b, b2cs, cdnr, hsn). Standard vs actual job cost per element.
- Owner dashboard read model and a "Where is SO-2284?" query handler; WhatsApp inbound webhook; customer and vendor portals; compliance calendar.

## Deploying

Google Cloud (Cloud Run, Cloud SQL, Cloud Storage, Secret Manager): see `deploy/gcp/README.md`. To run the production images locally: `docker compose --profile app up --build`.

## Tests

- `pnpm --filter @mahisys/domain test`: 188 unit tests.
- `pnpm --filter @mahisys/api test`: integration tests on real Postgres with a fake clock and the mock GSP. They cover:
  - flows A, B, C and F of SPEC §11 end to end;
  - the accounting invariants;
  - e-invoice timeout, duplicate protection, rejection and cancellation window;
  - permissions;
  - escalation;
  - idempotent replay.

## Not built yet (next steps in build order)

- Real GSP adapter (pending the GSP choice; the interface and mock exist).
- Real machine gateway (MQTT) and weighbridge drivers. The interfaces and the ingest endpoint exist.
- BullMQ for high-volume jobs.
- Performance hardening at 100k rows.
