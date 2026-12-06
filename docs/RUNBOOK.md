# Runbook

Production hosting on Google Cloud (Cloud Run, Cloud SQL, Cloud Storage, Secret Manager) is described in `deploy/gcp/README.md`. This file covers local development and day-to-day operations.

## Local development

You need Node 20+, pnpm 10, Postgres 16 and Redis 7. `docker compose up -d` starts Postgres, Redis and MinIO.

```bash
pnpm install
cp .env.example .env
pnpm --filter @mahisys/domain build && pnpm --filter @mahisys/integrations build && pnpm --filter @mahisys/db build
pnpm db:migrate            # applies packages/db/prisma/migrations
pnpm db:seed               # demo company only (masters, roles, rules)
pnpm --filter @mahisys/api demo   # OR: reset + seed + run real transactions for a full demo
pnpm dev:api               # http://localhost:4000, OpenAPI at /docs, worker runs inline
pnpm dev:web               # http://localhost:3000
```

Demo sign-ins (dev only; password `mahisys123`):

| User | Role |
| --- | --- |
| rahul@precision.example | Owner |
| swati@precision.example | Accountant |
| ramesh@precision.example | Operator (Marathi) |
| kavita@precision.example | Quality inspector |

The other demo users are in `packages/db/src/seed/masters.ts`.

## Tests

```bash
pnpm --filter @mahisys/domain test     # unit tests, pure functions
pnpm --filter @mahisys/api test        # integration tests: real Postgres (mahisys_erp_test), fake clock, mock GSP
```

The API tests reset `TEST_DATABASE_URL` (default `postgresql://mahisys:mahisys@localhost:5432/mahisys_erp_test`) and run serially.

## Processes

- **API:** `node apps/api/dist/main.js`. By default it also runs the worker loop.
- **Worker:** set `RUN_WORKER_INLINE=false` on the API and run `node apps/api/dist/worker.js` separately. The worker:
  - delivers outbox events every 2 s;
  - runs task reminders and escalations every minute (the reconciler);
  - retries pending IRNs with backoff.
- **Daily jobs:** to schedule (not yet wired to cron):
  - `FinanceService.dailyDues` (MSME alerts, customer payment reminders);
  - `MaintenanceService.generatePmDue`;
  - `ReportsService.invariants` (alert if `ok` is false);
  - `StockService.cacheMatchesLedger`, then `rebuildCache` if needed;
  - `NotificationService.flushDigest` at the start of each shift.

## Production configuration

With `NODE_ENV=production`, the API refuses to start unless these are set:
- `DATABASE_URL`;
- `SECRETS_KEY`, at least 32 characters (`openssl rand -base64 32`);
- `WEB_ORIGIN`;
- a real GSP adapter, or `ALLOW_MOCK_ADAPTERS=true` for a demo or staging install.

## Health and observability

- `GET /health` checks the database.
- Every response carries `x-request-id`. The audit log stores the request id, IP and device.
- Errors are logged as one JSON line each.
- Nightly, run `GET /accounts/invariants`. Every check must be `ok: true`; a `false` means a posting bug, so stop and investigate before closing the period.

## Backups and restore

`scripts/backup.sh` writes a compressed `pg_dump` into `BACKUP_DIR` and prunes copies older than `RETAIN_DAYS`. `scripts/restore.sh <file>` restores into a fresh database and runs the invariant check. Test a restore every month. For point-in-time recovery, enable WAL archiving on the host.

## Customer provisioning (single instance per customer)

On Google Cloud, use `deploy/gcp/provision.sh`, `deploy.sh` and `bootstrap.sh` (see `deploy/gcp/README.md`). For a self-hosted single server, follow the steps below.

1. Run `scripts/provision.sh <customer-slug>`. It creates the database and an `.env` with a fresh `SECRETS_KEY`, then applies migrations.
2. Create the company and first admin with `node packages/db/dist/seed/bootstrap.js` (the `BOOTSTRAP_*` variables are listed in that file). Then load masters through the import templates. Never use the demo seed for a real customer.
3. Set settings with effective dates. Every `needs_verification` setting needs CA sign-off before go-live (SPEC §18 #10).
4. Configure the GSP and WhatsApp adapters per GSTIN. Credentials are encrypted with `SECRETS_KEY`.

## Common operations

- **Lock a period:** `POST /accounts/periods/:id/lock`. Corrections then need a reversing voucher in an open period.
- **Release a held vendor bill:** `POST /purchase/bills/:id/release {note}`.
- **Retry an IRN by hand:** `POST /dispatch/invoices/:id/retry-irn`. It always checks `getIrnByDoc` first, so a document never gets two IRNs.
- **Stuck events:** `outbox_event` rows with `attempts > 0` and `last_error` set. Fix the cause; the worker retries up to 10 times. Re-delivery is idempotent through `event_consumption`.

## Performance notes

Migration `20261201150000_list_indexes` adds `(company_id, doc_date DESC)` and `(company_id, status)` indexes on the document tables, partial indexes for open-task timers and the pending outbox, and ledger and stock lookup indexes.

Measured on 1 Dec 2026 with 100,000 invoices (Postgres 16, 4 vCPU):
- a sorted page at offset 500 runs in 2 ms;
- the total count runs in under 20 ms.

Repeat measurements in a scratch database, never in a live or demo database.

## Browser end-to-end checks

Start the API and the web app on demo data, then run `pnpm e2e`. The script uses the preinstalled Playwright and checks:
- owner dashboard and the ask box;
- every module page renders with no horizontal scroll at 1600 px and 390 px;
- the trial balance shows as balanced;
- the operator PWA queues an entry offline and syncs it without duplicates.
