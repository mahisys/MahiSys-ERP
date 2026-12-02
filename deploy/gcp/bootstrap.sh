#!/usr/bin/env bash
# Create the customer's company and first administrator (runs once, as a Cloud Run job).
#   PROJECT_ID=my-project deploy/gcp/bootstrap.sh precision
# Prompts for company details; the admin password is stored in Secret Manager, never on disk or in logs.
source "$(dirname "$0")/common.sh"
TAG="${TAG:-$(git -C "$(dirname "$0")" rev-parse --short HEAD)}"
ask() { local v; read -r -p "$1: " v; [[ -n "$v" ]] || { echo "$1 is required"; exit 1; }; printf '%s' "$v"; }
COMPANY="$(ask 'Company name (as on GST registration)')"
GSTIN="$(ask 'GSTIN')"
ADDRESS="$(ask 'Registered address (one line)')"
PINCODE="$(ask 'PIN code')"
PLANT_CODE="$(ask 'Plant code (e.g. CHAKAN)')"
PLANT_NAME="$(ask 'Plant name')"
ADMIN_EMAIL="$(ask 'Admin email')"
ADMIN_NAME="$(ask 'Admin name')"
read -r -s -p "Admin password (12+ characters, change it after first sign-in): " ADMIN_PASSWORD; echo
[[ ${#ADMIN_PASSWORD} -ge 12 ]] || { echo "password too short"; exit 1; }
secret_put "${NAME}-bootstrap-admin-password" "$ADMIN_PASSWORD"; unset ADMIN_PASSWORD
gc secrets add-iam-policy-binding "${NAME}-bootstrap-admin-password" --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null

gc run jobs deploy "${NAME}-bootstrap" --region "$REGION" --image "${REGISTRY}/migrate:${TAG}" \
  --service-account "$SA" --set-cloudsql-instances "$CONN" --max-retries 0 --task-timeout 300s \
  --command node --args dist/seed/bootstrap.js \
  --set-secrets "DATABASE_URL=${NAME}-database-url:latest,BOOTSTRAP_ADMIN_PASSWORD=${NAME}-bootstrap-admin-password:latest" \
  --set-env-vars "^|^BOOTSTRAP_COMPANY_NAME=${COMPANY}|BOOTSTRAP_GSTIN=${GSTIN}|BOOTSTRAP_ADDRESS=${ADDRESS}|BOOTSTRAP_PINCODE=${PINCODE}|BOOTSTRAP_PLANT_CODE=${PLANT_CODE}|BOOTSTRAP_PLANT_NAME=${PLANT_NAME}|BOOTSTRAP_ADMIN_EMAIL=${ADMIN_EMAIL}|BOOTSTRAP_ADMIN_NAME=${ADMIN_NAME}"
gc run jobs execute "${NAME}-bootstrap" --region "$REGION" --wait
# The job is one-off: remove it and the stored bootstrap password.
gc run jobs delete "${NAME}-bootstrap" --region "$REGION"
gc secrets delete "${NAME}-bootstrap-admin-password"
echo "Company created. Sign in as ${ADMIN_EMAIL} and change the password (Settings → Password)."
