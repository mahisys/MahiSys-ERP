#!/usr/bin/env bash
# Create the customer's company and first administrator (runs once, as a Cloud Run job).
#   PROJECT_ID=my-project deploy/gcp/bootstrap.sh precision
# Prompts for company details; the admin password is stored in Secret Manager, never on disk or in logs.
source "$(dirname "$0")/common.sh"
source "$(dirname "$0")/company-prompts.sh"
ask_company
secret_put "${NAME}-bootstrap-admin-password" "$ADMIN_PASSWORD"; unset ADMIN_PASSWORD
gc secrets add-iam-policy-binding "${NAME}-bootstrap-admin-password" --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null

# Same release as the running API.
IMG="$(gc run services describe "${NAME}-api" --region "$REGION" --format 'value(spec.template.spec.containers[0].image)' | sed 's#/api:#/migrate:#')"
gc run jobs deploy "${NAME}-bootstrap" --region "$REGION" --image "$IMG" \
  --service-account "$SA" --set-cloudsql-instances "$CONN" --max-retries 0 --task-timeout 300s \
  --command node --args dist/seed/bootstrap.js \
  --set-secrets "DATABASE_URL=${NAME}-database-url:latest,BOOTSTRAP_ADMIN_PASSWORD=${NAME}-bootstrap-admin-password:latest" \
  --set-env-vars "$(company_env)"
if ! gc run jobs execute "${NAME}-bootstrap" --region "$REGION" --wait; then
  echo; echo "Bootstrap failed. Reason:"; job_logs "${NAME}-bootstrap"; exit 1
fi
# The job is one-off: remove it and the stored bootstrap password.
gc run jobs delete "${NAME}-bootstrap" --region "$REGION"
gc secrets delete "${NAME}-bootstrap-admin-password"
echo "Company created. Sign in as ${ADMIN_EMAIL} and change the password (avatar → My account)."
