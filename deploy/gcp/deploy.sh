#!/usr/bin/env bash
# Build and roll out a release for one customer (run provision.sh once first).
#   PROJECT_ID=my-project deploy/gcp/deploy.sh precision            # builds the current commit
#   PROJECT_ID=my-project TAG=3257c08 SKIP_BUILD=1 deploy/gcp/deploy.sh precision
# Env: STAGING=1 allows the mock GSP/WhatsApp adapters (demo/staging only); DOMAIN=erp.acme.in when
# a custom domain is mapped to the web service (sets the allowed web origin).
source "$(dirname "$0")/common.sh"
cd "$(dirname "$0")/../.."
TAG="${TAG:-$(git rev-parse --short HEAD)}"

if [[ -z "${SKIP_BUILD:-}" ]]; then
  echo "== Building images ${TAG} with Cloud Build"
  gc builds submit --config deploy/gcp/cloudbuild.yaml --substitutions "_REGION=${REGION},_REPO=${REPO},_TAG=${TAG}" .
fi

SECRET_ENV="DATABASE_URL=${NAME}-database-url:latest,SECRETS_KEY=${NAME}-secrets-key:latest,WHATSAPP_WEBHOOK_TOKEN=${NAME}-whatsapp-webhook-token:latest,MACHINE_GATEWAY_TOKEN=${NAME}-machine-gateway-token:latest"

echo "== Migrations (Cloud Run job ${NAME}-migrate)"
gc run jobs deploy "${NAME}-migrate" --region "$REGION" --image "${REGISTRY}/migrate:${TAG}" \
  --service-account "$SA" --set-cloudsql-instances "$CONN" \
  --set-secrets "DATABASE_URL=${NAME}-database-url:latest" --max-retries 0 --task-timeout 600s
gc run jobs execute "${NAME}-migrate" --region "$REGION" --wait

echo "== API (internal only; one instance with CPU always on because it also runs the background worker)"
WEB_ORIGIN_VALUE="${DOMAIN:+https://${DOMAIN}}"
if [[ -z "$WEB_ORIGIN_VALUE" ]]; then
  WEB_ORIGIN_VALUE="$(gc run services describe "${NAME}-web" --region "$REGION" --format 'value(status.url)' 2>/dev/null || true)"
fi
gc run deploy "${NAME}-api" --region "$REGION" --image "${REGISTRY}/api:${TAG}" \
  --service-account "$SA" --ingress internal --allow-unauthenticated \
  --add-cloudsql-instances "$CONN" --set-secrets "$SECRET_ENV" \
  --set-env-vars "NODE_ENV=production,STORAGE_ADAPTER=gcs,GCS_BUCKET=${BUCKET},WEB_ORIGIN=${WEB_ORIGIN_VALUE:-https://pending.invalid},ALLOW_MOCK_ADAPTERS=${STAGING:+true}" \
  --min-instances 1 --max-instances 1 --no-cpu-throttling --cpu 2 --memory 2Gi --cpu-boost \
  --concurrency 80 --timeout 300 --execution-environment gen2 --port 8080
API_URL="$(gc run services describe "${NAME}-api" --region "$REGION" --format 'value(status.url)')"

echo "== Web (public; reaches the internal API over the VPC)"
gc run deploy "${NAME}-web" --region "$REGION" --image "${REGISTRY}/web:${TAG}" \
  --service-account "$SA" --ingress all --allow-unauthenticated \
  --network "$NETWORK" --subnet "$SUBNET" --vpc-egress all-traffic \
  --set-env-vars "API_INTERNAL_URL=${API_URL}" \
  --min-instances "${WEB_MIN_INSTANCES:-0}" --max-instances 5 --cpu 1 --memory 512Mi --port 8080
WEB_URL="$(gc run services describe "${NAME}-web" --region "$REGION" --format 'value(status.url)')"

if [[ -z "${DOMAIN:-}" && "$WEB_ORIGIN_VALUE" != "$WEB_URL" ]]; then
  echo "== Pointing the API's allowed origin at ${WEB_URL}"
  gc run services update "${NAME}-api" --region "$REGION" --update-env-vars "WEB_ORIGIN=${WEB_URL}"
fi

echo
echo "Deployed ${TAG}: ${DOMAIN:+https://${DOMAIN} (custom domain) / }${WEB_URL}"
echo "Health: curl ${WEB_URL}/api/health"
