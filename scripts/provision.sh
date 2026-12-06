#!/usr/bin/env bash
# Create a new single-instance customer database and env file.
# Usage: PGADMIN_URL=postgresql://postgres@localhost:5432/postgres scripts/provision.sh acme
set -euo pipefail
slug="${1:?customer slug required}"
[[ "$slug" =~ ^[a-z0-9_]+$ ]] || { echo "slug must be lowercase letters, digits, underscore"; exit 1; }
: "${PGADMIN_URL:?PGADMIN_URL is required}"
db="mahisys_${slug}"
pw="$(openssl rand -hex 16)"
psql "$PGADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE ROLE ${db} LOGIN PASSWORD '${pw}';" -c "CREATE DATABASE ${db} OWNER ${db};"
mkdir -p "deploy/customers/${slug}"
cat > "deploy/customers/${slug}/.env" <<ENV
DATABASE_URL=postgresql://${db}:${pw}@localhost:5432/${db}
REDIS_URL=redis://localhost:6379
SECRETS_KEY=$(openssl rand -base64 32)
GSP_ADAPTER=mock
WHATSAPP_ADAPTER=mock
ENV
chmod 600 "deploy/customers/${slug}/.env"
(cd packages/db && DATABASE_URL="postgresql://${db}:${pw}@localhost:5432/${db}" npx prisma migrate deploy)
echo "provisioned ${db}; env at deploy/customers/${slug}/.env (keep it out of git)"
