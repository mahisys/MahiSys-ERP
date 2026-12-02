# Shared prompts for bootstrap.sh and reset.sh. Source after common.sh, do not run.

# GSTIN format and check character (same rule as packages/domain validateGstin).
gstin_problem() {
  node -e '
const s = (process.argv[1] || "").trim().toUpperCase();
const C = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
if (s.length !== 15) { console.log("GSTIN must be 15 characters (you typed " + s.length + ")"); process.exit(); }
if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(s)) { console.log("GSTIN format is wrong: 2-digit state code, 10-character PAN, entity number, Z, check character"); process.exit(); }
let sum = 0;
for (let i = 0; i < 14; i++) { const p = C.indexOf(s[i]) * (i % 2 ? 2 : 1); sum += Math.floor(p / 36) + (p % 36); }
const want = C[(36 - (sum % 36)) % 36];
if (want !== s[14]) console.log("GSTIN check character should be " + want + ", you typed " + s[14] + ": re-check the GSTIN");
' "$1"
}

ask() { # prompt  — repeats until something is typed
  local v=""
  while [[ -z "$v" ]]; do read -r -p "$1: " v; done
  printf '%s' "$v"
}

ask_company() {
  COMPANY="$(ask 'Company name (as on GST registration)')"
  while :; do
    GSTIN="$(ask 'GSTIN (15 characters)' | tr '[:lower:]' '[:upper:]' | tr -d ' ')"
    p="$(gstin_problem "$GSTIN")"; [[ -z "$p" ]] && break; echo "  $p"
  done
  ADDRESS="$(ask 'Registered address (one line)')"
  while :; do PINCODE="$(ask 'PIN code (6 digits)')"; [[ "$PINCODE" =~ ^[0-9]{6}$ ]] && break; echo "  PIN code must be 6 digits"; done
  while :; do PLANT_CODE="$(ask 'Plant code, one word (e.g. PUNE)' | tr '[:lower:]' '[:upper:]')"; [[ "$PLANT_CODE" =~ ^[A-Z0-9-]{2,20}$ ]] && break; echo "  Use 2-20 letters, digits or hyphen, no spaces"; done
  PLANT_NAME="$(ask 'Plant name (e.g. Pune Plant)')"
  while :; do ADMIN_EMAIL="$(ask 'Owner email (this is the login)' | tr '[:upper:]' '[:lower:]')"; [[ "$ADMIN_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] && break; echo "  That is not an email address"; done
  ADMIN_NAME="$(ask 'Owner name')"
  while :; do
    read -r -s -p "Owner password (12+ characters; nothing shows while you type): " ADMIN_PASSWORD; echo
    if [[ ${#ADMIN_PASSWORD} -lt 12 ]]; then echo "  Too short (${#ADMIN_PASSWORD} characters). Try again."; continue; fi
    read -r -s -p "Type the password again: " again; echo
    [[ "$ADMIN_PASSWORD" == "$again" ]] && break; echo "  The two passwords differ. Try again."
  done
  unset again
  echo
  echo "Company: $COMPANY | GSTIN: $GSTIN | Plant: $PLANT_CODE ($PLANT_NAME) | Login: $ADMIN_EMAIL"
  read -r -p "Correct? (y/n): " ok; [[ "$ok" == "y" || "$ok" == "Y" ]] || { echo "Cancelled. Nothing was changed."; exit 1; }
}

company_env() { # for --set-env-vars with | as the separator
  printf '^|^BOOTSTRAP_COMPANY_NAME=%s|BOOTSTRAP_GSTIN=%s|BOOTSTRAP_ADDRESS=%s|BOOTSTRAP_PINCODE=%s|BOOTSTRAP_PLANT_CODE=%s|BOOTSTRAP_PLANT_NAME=%s|BOOTSTRAP_ADMIN_EMAIL=%s|BOOTSTRAP_ADMIN_NAME=%s' \
    "$COMPANY" "$GSTIN" "$ADDRESS" "$PINCODE" "$PLANT_CODE" "$PLANT_NAME" "$ADMIN_EMAIL" "$ADMIN_NAME"
}

job_logs() { # job-name — print the job's recent log lines (why it failed)
  sleep 5
  gc logging read "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"$1\"" --limit 10 --freshness 15m --format 'value(textPayload)' | grep -v '^$' | tac
}
