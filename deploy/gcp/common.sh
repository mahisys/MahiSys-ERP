# Shared settings for the Google Cloud scripts. Source, do not run.
set -euo pipefail
: "${PROJECT_ID:?Set PROJECT_ID (your Google Cloud project id)}"
REGION="${REGION:-asia-south1}"            # Mumbai: keeps data in India
SQL_INSTANCE="${SQL_INSTANCE:-mahisys-pg}" # one Cloud SQL instance can hold several customers' databases
REPO="${REPO:-mahisys}"
CUSTOMER="${1:?usage: $0 <customer-slug>   (lowercase letters, digits, hyphen; e.g. precision)}"
[[ "$CUSTOMER" =~ ^[a-z][a-z0-9-]{1,20}$ ]] || { echo "customer slug must be 2-21 chars: lowercase letters, digits, hyphen"; exit 1; }
SLUG_DB="${CUSTOMER//-/_}"
NAME="mahisys-${CUSTOMER}"
SA="${NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
BUCKET="${PROJECT_ID}-${NAME}-files"
REGISTRY="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}"
CONN="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"
NETWORK="${NETWORK:-mahisys}"               # dedicated VPC (new organisations often have no "default" network)
SUBNET="${SUBNET:-mahisys-${REGION}}"
gc() { gcloud --project "$PROJECT_ID" --quiet "$@"; }
secret_put() { # name value  — create or add a new version
  if gc secrets describe "$1" >/dev/null 2>&1; then printf '%s' "$2" | gc secrets versions add "$1" --data-file=- >/dev/null
  else printf '%s' "$2" | gc secrets create "$1" --replication-policy=user-managed --locations="$REGION" --data-file=- >/dev/null; fi
}
secret_exists() { gc secrets describe "$1" >/dev/null 2>&1; }
