#!/usr/bin/env bash
# One-time setup of a customer instance on Google Cloud (idempotent: safe to re-run).
#   PROJECT_ID=my-project REGION=asia-south1 deploy/gcp/provision.sh precision
# Creates: APIs, Artifact Registry repo, Cloud SQL Postgres 16 instance (shared, with backups + PITR),
# the customer's database and user, a private versioned Cloud Storage bucket, a service account with
# least-privilege roles, and secrets (database URL, encryption key, webhook tokens).
source "$(dirname "$0")/common.sh"

echo "== APIs"
gc services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com \
  artifactregistry.googleapis.com cloudbuild.googleapis.com compute.googleapis.com iam.googleapis.com

echo "== Artifact Registry"
gc artifacts repositories describe "$REPO" --location "$REGION" >/dev/null 2>&1 || \
  gc artifacts repositories create "$REPO" --repository-format=docker --location "$REGION" --description "MahiSys ERP images"

echo "== Network: Private Google Access so the web service reaches the internal API over the VPC"
gc compute networks subnets update default --region "$REGION" --enable-private-ip-google-access >/dev/null

echo "== Cloud SQL instance ${SQL_INSTANCE}"
if ! gc sql instances describe "$SQL_INSTANCE" >/dev/null 2>&1; then
  gc sql instances create "$SQL_INSTANCE" --database-version=POSTGRES_16 --region="$REGION" \
    --tier="${DB_TIER:-db-custom-1-3840}" --edition=ENTERPRISE --storage-type=SSD --storage-auto-increase \
    --availability-type="${DB_AVAILABILITY:-zonal}" \
    --backup-start-time=21:30 --retained-backups-count=30 --enable-point-in-time-recovery \
    --maintenance-window-day=SUN --maintenance-window-hour=21 --deletion-protection
fi

echo "== Database and user for ${CUSTOMER}"
gc sql databases describe "mahisys_${SLUG_DB}" --instance "$SQL_INSTANCE" >/dev/null 2>&1 || \
  gc sql databases create "mahisys_${SLUG_DB}" --instance "$SQL_INSTANCE"
if ! secret_exists "${NAME}-database-url"; then
  DB_PASS="$(openssl rand -hex 24)"
  gc sql users create "mahisys_${SLUG_DB}" --instance "$SQL_INSTANCE" --password "$DB_PASS" >/dev/null 2>&1 || \
    gc sql users set-password "mahisys_${SLUG_DB}" --instance "$SQL_INSTANCE" --password "$DB_PASS"
  # Unix socket provided by Cloud Run's Cloud SQL connector.
  secret_put "${NAME}-database-url" "postgresql://mahisys_${SLUG_DB}:${DB_PASS}@localhost/mahisys_${SLUG_DB}?host=/cloudsql/${CONN}&connection_limit=10"
  unset DB_PASS
fi

echo "== Secrets"
secret_exists "${NAME}-secrets-key" || secret_put "${NAME}-secrets-key" "$(openssl rand -base64 32)"
secret_exists "${NAME}-whatsapp-webhook-token" || secret_put "${NAME}-whatsapp-webhook-token" "$(openssl rand -hex 24)"
secret_exists "${NAME}-machine-gateway-token" || secret_put "${NAME}-machine-gateway-token" "$(openssl rand -hex 24)"

echo "== Files bucket gs://${BUCKET} (private, versioned)"
if ! gc storage buckets describe "gs://${BUCKET}" >/dev/null 2>&1; then
  gc storage buckets create "gs://${BUCKET}" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
  gc storage buckets update "gs://${BUCKET}" --versioning
  printf '{"rule":[{"action":{"type":"Delete"},"condition":{"daysSinceNoncurrentTime":30,"isLive":false}}]}' > /tmp/mahisys-lifecycle.json
  gc storage buckets update "gs://${BUCKET}" --lifecycle-file=/tmp/mahisys-lifecycle.json && rm -f /tmp/mahisys-lifecycle.json
fi

echo "== Service account ${SA}"
gc iam service-accounts describe "$SA" >/dev/null 2>&1 || \
  gc iam service-accounts create "$NAME" --display-name "MahiSys ERP ${CUSTOMER}"
gc projects add-iam-policy-binding "$PROJECT_ID" --member "serviceAccount:${SA}" --role roles/cloudsql.client --condition=None >/dev/null
gc storage buckets add-iam-policy-binding "gs://${BUCKET}" --member "serviceAccount:${SA}" --role roles/storage.objectAdmin >/dev/null
for s in database-url secrets-key whatsapp-webhook-token machine-gateway-token; do
  gc secrets add-iam-policy-binding "${NAME}-${s}" --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null
done

echo
echo "Provisioned ${CUSTOMER}. Next: deploy/gcp/deploy.sh ${CUSTOMER}, then deploy/gcp/bootstrap.sh ${CUSTOMER}."
