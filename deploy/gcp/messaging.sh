#!/usr/bin/env bash
# Store messaging provider settings for one customer in Secret Manager; deploy.sh picks them up.
#   PROJECT_ID=my-project deploy/gcp/messaging.sh precision whatsapp   # Meta WhatsApp Cloud API
#   PROJECT_ID=my-project deploy/gcp/messaging.sh precision sms        # MSG91 (DLT-approved flows)
#   PROJECT_ID=my-project deploy/gcp/messaging.sh precision email      # any SMTP server
# Values are typed at hidden prompts so they never land in shell history. Then run deploy.sh again.
source "$(dirname "$0")/common.sh"
CHANNEL="${2:?usage: messaging.sh <customer> whatsapp|sms|email}"

ask() { # secret-suffix prompt [hidden]
  local v
  if [[ -n "${3:-}" ]]; then read -r -s -p "$2: " v; echo; else read -r -p "$2: " v; fi
  [[ -z "$v" ]] && { echo "  (skipped)"; return; }
  secret_put "${NAME}-$1" "$v"
  gc secrets add-iam-policy-binding "${NAME}-$1" --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null
}

case "$CHANNEL" in
  whatsapp)
    ask wa-phone-number-id "Phone number ID (Meta app → WhatsApp → API setup)"
    ask wa-token "Permanent access token (system user)" hidden
    ask wa-app-secret "App secret (for webhook signatures)" hidden
    ask wa-alert-template "Approved alert template name (one body variable {{1}})"
    ask wa-action-template "Approved template with quick-reply buttons (optional, Enter to skip)"
    ask wa-language "Template language code (e.g. en, hi, mr)"
    if ! secret_exists "${NAME}-wa-verify-token"; then
      secret_put "${NAME}-wa-verify-token" "$(openssl rand -hex 16)"
      gc secrets add-iam-policy-binding "${NAME}-wa-verify-token" --member "serviceAccount:${SA}" --role roles/secretmanager.secretAccessor >/dev/null
    fi
    WEB_URL="$(gc run services describe "${NAME}-web" --region "$REGION" --format 'value(status.url)' 2>/dev/null || echo 'https://<web-url>')"
    echo
    echo "In the Meta app → WhatsApp → Configuration, set the webhook:"
    echo "  Callback URL: ${WEB_URL}/api/webhooks/whatsapp/meta"
    echo "  Verify token: gcloud secrets versions access latest --secret ${NAME}-wa-verify-token --project ${PROJECT_ID}"
    echo "  Subscribe to: messages"
    ;;
  sms)
    ask msg91-auth-key "MSG91 auth key" hidden
    ask msg91-otp-template "MSG91 flow template ID for the OTP (variable ##otp##)"
    ask msg91-alert-template "MSG91 flow template ID for alerts (variable ##message##, optional)"
    ;;
  email)
    ask smtp-url "SMTP URL (smtps://user:password@smtp.example.com:465)" hidden
    ask email-from "From address (e.g. ERP <erp@yourcompany.in>)"
    ;;
  *) echo "unknown channel $CHANNEL"; exit 1 ;;
esac
echo "Saved. Run deploy/gcp/deploy.sh ${CUSTOMER} (SKIP_BUILD=1 TAG=<current tag> to only roll the config)."
