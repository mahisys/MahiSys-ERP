#!/usr/bin/env bash
# Quick demo inside Google Cloud Shell (or any machine with Docker + Node 20+):
# Postgres in Docker, demo company with real transactions, API on :4000, web on :8080.
# Open it with Cloud Shell "Web preview" → "Preview on port 8080". Sign in: rahul@precision.example / mahisys123
set -euo pipefail
cd "$(dirname "$0")/.."
LOG=/tmp/mahisys-demo; mkdir -p "$LOG"
export DATABASE_URL=postgresql://mahisys:mahisys@localhost:5432/mahisys_erp

step() { echo; echo "==> $*"; }

step "Postgres 16 (Docker)"
docker rm -f mahisys-pg >/dev/null 2>&1 || true
docker run -d --name mahisys-pg -e POSTGRES_USER=mahisys -e POSTGRES_PASSWORD=mahisys -e POSTGRES_DB=mahisys_erp -p 5432:5432 postgres:16 >/dev/null

step "pnpm and dependencies (2-3 min)"
command -v pnpm >/dev/null || npm install -g pnpm@10.28.0 >/dev/null
pnpm install --frozen-lockfile --reporter=silent

step "Build shared packages"
pnpm --filter @mahisys/domain build >/dev/null
pnpm --filter @mahisys/integrations build >/dev/null
pnpm --filter @mahisys/db build >/dev/null

step "Build the web app in the background"
( cd apps/web && API_INTERNAL_URL=http://localhost:4000 pnpm build > "$LOG/web-build.log" 2>&1 ) &
WEB_BUILD=$!

step "Wait for Postgres"
for i in $(seq 1 60); do docker exec mahisys-pg pg_isready -U mahisys >/dev/null 2>&1 && break; sleep 1; done

step "Demo company and transactions (Precision Components Pvt Ltd)"
( cd apps/api && npx ts-node --transpile-only src/scripts/demo-transactions.ts 2>&1 | tail -1 )

step "Start the API on :4000"
pkill -f "src/main.ts" 2>/dev/null || true
( cd apps/api && WEB_ORIGIN=http://localhost:8080 nohup npx ts-node --transpile-only src/main.ts > "$LOG/api.log" 2>&1 & )

step "Waiting for the web build"
wait "$WEB_BUILD" || { echo "web build failed:"; tail -30 "$LOG/web-build.log"; exit 1; }
cd apps/web
rm -rf .next/standalone/apps/web/.next/static .next/standalone/apps/web/public
mkdir -p .next/standalone/apps/web/.next
cp -r .next/static .next/standalone/apps/web/.next/static
cp -r public .next/standalone/apps/web/public
pkill -f "apps/web/server.js" 2>/dev/null || true
( cd .next/standalone && PORT=8080 HOSTNAME=0.0.0.0 API_INTERNAL_URL=http://localhost:4000 nohup node apps/web/server.js > "$LOG/web.log" 2>&1 & )

step "Health check"
for i in $(seq 1 60); do curl -fs http://localhost:8080/api/health >/dev/null 2>&1 && break; sleep 1; done
curl -fs http://localhost:8080/api/health && echo
echo
echo "READY. In Cloud Shell click 'Web preview' (top right) → 'Preview on port 8080'."
echo "Sign in: rahul@precision.example / mahisys123   (owner)"
echo "Others:  swati@ (accountant), ramesh@ (operator, /operator), kavita@ (quality) — same password, @precision.example"
echo "Logs: $LOG"
