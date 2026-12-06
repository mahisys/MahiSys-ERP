#!/usr/bin/env bash
# Load the demo company (Precision Components, users with password mahisys123) into an EMPTY database.
# For demos and staging only; a database with a company refuses it. Use bootstrap.sh for a real customer.
#   PROJECT_ID=my-project deploy/gcp/demo-seed.sh demo
source "$(dirname "$0")/common.sh"
IMG="$(gc run services describe "${NAME}-api" --region "$REGION" --format 'value(spec.template.spec.containers[0].image)' | sed 's#/api:#/migrate:#')"
gc run jobs deploy "${NAME}-seed" --region "$REGION" --image "$IMG" \
  --service-account "$SA" --set-cloudsql-instances "$CONN" \
  --set-secrets "DATABASE_URL=${NAME}-database-url:latest" \
  --command node --args dist/seed/index.js --max-retries 0
gc run jobs execute "${NAME}-seed" --region "$REGION" --wait
echo "Demo company loaded. Sign in as rahul@precision.example / mahisys123 (owner)."
