#!/usr/bin/env bash
# Restore a backup into an EMPTY database, then verify accounting invariants.
# Usage: DATABASE_URL=postgresql://.../mahisys_restore scripts/restore.sh backups/mahisys-YYYYmmdd-HHMMSS.dump
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
file="${1:?backup file required}"
pg_restore --no-owner --exit-on-error --dbname "$DATABASE_URL" "$file"
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "SELECT CASE WHEN SUM(debit_paise) = SUM(credit_paise) THEN 'trial balance OK' ELSE 'TRIAL BALANCE MISMATCH' END FROM voucher_line;"
echo "restore complete; run GET /accounts/invariants against this database to confirm all checks"
