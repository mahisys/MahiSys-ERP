# Deploying MahiSys ERP on Google Cloud

One instance per customer (SPEC §3.1): every customer gets their own database, files bucket, secrets and Cloud Run services. One Cloud SQL instance can hold several customers' databases, or you can give a customer a dedicated instance with `SQL_INSTANCE=mahisys-<customer>`.

```
            Internet
               │  HTTPS (Google-managed certificate)
     ┌─────────▼──────────┐   /api/* forwarded    ┌──────────────────────────┐
     │ Cloud Run  web     │ ───── over VPC ─────▶ │ Cloud Run  api (internal)│
     │ mahisys-<c>-web    │                       │ 1 instance, CPU always on│
     │ (public)           │                       │ API + background worker  │
     └────────────────────┘                       └──┬──────────┬────────┬───┘
                                                     │          │        │
                                         Cloud SQL Postgres 16  │   Secret Manager
                                         (backups + PITR)       │   (DB URL, key, tokens)
                                                       Cloud Storage bucket
                                                       (files; private, versioned)
```

- **Region:** `asia-south1` (Mumbai) by default, so data stays in India. Change it with `REGION=`.
- **Only the web service is public.** The API accepts internal traffic only. The browser calls `/api/*` on the web origin, and the web server forwards those calls over the VPC.
- **Inbound webhooks** (WhatsApp, machine gateway) also come in through the web URL. Meta WhatsApp: `https://<web>/api/webhooks/whatsapp/meta` (signature-checked with the app secret). Machine gateway: `https://<web>/api/webhooks/…?token=…`.
- **The API runs as exactly one instance** with CPU always allocated, because the outbox, SLA timers, IRN retries and daily jobs run inside it (`docs/DECISIONS.md` D5). During a deploy, old and new revisions overlap for a few seconds. Event consumers and notifications are idempotent, so nothing is sent twice.
- **PDFs** are rendered inside the API container by the Chromium installed in the image.

## What you need

- A Google Cloud project with billing enabled, and the `gcloud` CLI signed in as a user with Owner, or with Editor plus Security Admin, on that project.
- `openssl` and `git` on the machine running the scripts.
- **For a live customer:**
  - a GSP account for e-invoice and e-way bill. The GSP adapter is written once the GSP is chosen; until then deploy as staging (`STAGING=1`);
  - WhatsApp: a Meta WhatsApp Business account with a phone number, a permanent system-user token and approved templates;
  - SMS for shop-floor sign-in: an MSG91 account with DLT-registered OTP (and optionally alert) templates;
  - email (optional): any SMTP server.
- In production mode the API refuses to start while the GSP, WhatsApp or SMS is still a mock.

## Messaging providers

Run once per channel, then deploy again. Values are typed at hidden prompts and stored in Secret Manager:

```bash
PROJECT_ID=my-project deploy/gcp/messaging.sh precision whatsapp
PROJECT_ID=my-project deploy/gcp/messaging.sh precision sms
PROJECT_ID=my-project deploy/gcp/messaging.sh precision email
```

- `deploy.sh` switches each channel from the mock to the real provider when its settings exist.
- For WhatsApp, the script prints the callback URL and how to read the verify token for the Meta webhook settings.
- Template shapes the adapters expect:
  - WhatsApp alert template: one body variable `{{1}}`;
  - WhatsApp action template (optional): `{{1}}` plus up to three quick-reply buttons;
  - MSG91 OTP flow: variable `##otp##`; alert flow: `##message##`.

## First deployment of a customer

```bash
export PROJECT_ID=my-gcp-project REGION=asia-south1
deploy/gcp/provision.sh precision    # once: APIs, Cloud SQL, database, bucket, service account, secrets
STAGING=1 deploy/gcp/deploy.sh precision   # build images, run migrations, deploy API and web
deploy/gcp/bootstrap.sh precision    # once: company, GSTIN, plant and first admin (asks for details)
```

`deploy.sh` prints the web URL. Sign in with the admin email, change the password, then:
1. Create users and roles (`POST /admin/users`).
2. Load masters and opening stock (`/imports/*` CSV templates).
3. Confirm every setting flagged `needs_verification` with your chartered accountant.

`provision.sh` creates the Cloud SQL instance with:
- edition Enterprise and tier `db-custom-1-3840`;
- daily backups at 03:00 IST, kept for 30 days;
- point-in-time recovery;
- deletion protection.

Use `DB_TIER=` and `DB_AVAILABILITY=regional` for a high-availability instance.

## Fresh start (delete all data)

```bash
PROJECT_ID=my-project deploy/gcp/reset.sh demo
```

- It asks you to type the customer name to confirm, then asks for the company details and one owner login, the same as bootstrap.
- It checks the GSTIN before deleting anything.
- Then it deletes every row (masters, transactions, users) and recreates the company from defaults with that single owner.
- Cloud SQL point-in-time recovery can still restore the old data for 7 days.

## If something is refused

- **`allUsers` / "domain restricted sharing" error on `--allow-unauthenticated`.** Your organisation enforces `iam.allowedPolicyMemberDomains` (common in organisations created since 2024). An organisation admin can allow public Cloud Run for this project only:

  ```bash
  gcloud resource-manager org-policies reset iam.allowedPolicyMemberDomains --project "$PROJECT_ID"
  ```

  Alternatively, put the web service behind a load balancer with Identity-Aware Proxy. Then re-run `deploy.sh`.
- **Cloud Build "permission denied" on push or logs.** Re-run `provision.sh`, which grants the build service account Artifact Registry writer and log writer.
- **The API revision fails to start.** Check its logs: `gcloud run services logs read mahisys-<c>-api --region $REGION --limit 50`. A `"refusing to start"` line lists the missing settings, for example `STAGING=1` while the adapters are still mocks.

## Releasing a new version

```bash
deploy/gcp/deploy.sh precision                      # builds the current commit and rolls out
TAG=3257c08 SKIP_BUILD=1 deploy/gcp/deploy.sh other  # same images for another customer
```

Each release:
1. builds the `api`, `migrate` and `web` images with Cloud Build into Artifact Registry `mahisys`;
2. runs `prisma migrate deploy` as the Cloud Run job `mahisys-<c>-migrate`, and the deploy stops if that fails;
3. then rolls out the API and the web app.

**Rollback:**

```bash
gcloud run revisions list --service mahisys-precision-api --region asia-south1
gcloud run services update-traffic mahisys-precision-api --region asia-south1 --to-revisions <previous>=100
gcloud run services update-traffic mahisys-precision-web --region asia-south1 --to-revisions <previous>=100
```

Migrations only ever add (SPEC §19: never edit an applied migration), so rolling back the code stays compatible with the newer schema.

## Custom domain

Point the domain at the **web** service, using either of these:
- `gcloud beta run domain-mappings create --service mahisys-precision-web --domain erp.precision.example --region asia-south1`, then add the DNS records it prints;
- a global external HTTPS load balancer with a serverless network endpoint group (NEG) for the web service. This is the way to add Cloud Armor.

Then redeploy with `DOMAIN=erp.precision.example deploy/gcp/deploy.sh precision`, so the API allows that origin.

## Operations

| Task | How |
| --- | --- |
| Logs | Cloud Logging. The API writes one JSON line per event and every response carries `x-request-id`. |
| Health | `curl https://<web>/api/health` (checks the database). |
| Nightly checks | Accounting invariants run inside the API daily. Alert on log entries with `"msg":"accounting invariants failed"`. |
| Backups | Cloud SQL automated backups with PITR. The bucket keeps old versions for 30 days. |
| Restore drill | `gcloud sql backups list --instance mahisys-pg`, then `gcloud sql backups restore <id> --restore-instance=<scratch-instance>`, then run `GET /accounts/invariants` against it. |
| Rotate a secret | `printf '%s' NEW \| gcloud secrets versions add mahisys-<c>-secrets-key --data-file=-`, then redeploy. Rotating `secrets-key` makes stored integration credentials unreadable, so re-enter them afterwards. |
| Scale | Web: `--max-instances`. API: leave at one instance until BullMQ replaces the inline worker. Raise `--cpu` / `--memory` and `DB_TIER` for bigger plants. |

## Costs

The always-on API instance (2 vCPU, 2 GiB, CPU always allocated), the Cloud SQL instance and Cloud Build minutes are the main costs. The web service scales to zero when idle. Use the Google Cloud pricing calculator for your region and sizes before committing.

## Local run of the same images

```bash
docker compose --profile app up --build   # postgres, migrations, API on :4000, web on :3000
# first company and admin (all BOOTSTRAP_* variables are listed in packages/db/src/seed/bootstrap.ts)
docker compose run --rm -e BOOTSTRAP_COMPANY_NAME="Acme Engineering Pvt Ltd" -e BOOTSTRAP_GSTIN=27ABCDE1234F1Z5 \
  -e BOOTSTRAP_ADDRESS="Plot 4, MIDC Bhosari" -e BOOTSTRAP_PINCODE=411026 -e BOOTSTRAP_PLANT_CODE=BHOSARI \
  -e BOOTSTRAP_PLANT_NAME="Bhosari Plant" -e BOOTSTRAP_ADMIN_EMAIL=it@acme.example -e BOOTSTRAP_ADMIN_NAME="IT Admin" \
  -e BOOTSTRAP_ADMIN_PASSWORD='choose-a-long-password' migrate node dist/seed/bootstrap.js
```
