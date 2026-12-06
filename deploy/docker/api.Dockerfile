# syntax=docker/dockerfile:1.7
# MahiSys ERP API (+ inline worker). Build from the repository root:
#   docker build -f deploy/docker/api.Dockerfile -t mahisys-api .
# Targets: `runtime` (default; serves the API) and `migrate` (runs prisma migrate deploy).

ARG NODE_VERSION=22.11.0

FROM node:${NODE_VERSION}-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
# Corepack in this Node release ships outdated npm signing keys; install pnpm directly.
RUN npm install -g pnpm@10.28.0 && pnpm --version
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/domain/package.json packages/domain/
COPY packages/integrations/package.json packages/integrations/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @mahisys/api... --filter @mahisys/db...
COPY packages/domain packages/domain
COPY packages/integrations packages/integrations
COPY packages/db packages/db
COPY apps/api apps/api
RUN pnpm --filter @mahisys/domain build \
 && pnpm --filter @mahisys/integrations build \
 && pnpm --filter @mahisys/db build \
 && pnpm --filter @mahisys/api build \
 # Pruned production bundle: dist + only runtime dependencies (workspace packages included,
 # with the Prisma client generated inside @mahisys/db).
 && pnpm --filter @mahisys/api deploy --prod --legacy /out

# One-off migrations job (Cloud Run job / docker compose run). Uses the full build stage (prisma CLI).
FROM build AS migrate
WORKDIR /repo/packages/db
ENV NODE_ENV=production
CMD ["npx", "prisma", "migrate", "deploy"]

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
# Chromium renders invoice PDFs; fonts cover Latin, ₹ and Devanagari (Marathi / Hindi).
RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium fonts-noto-core fonts-inter openssl ca-certificates tini \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    CHROMIUM_PATH=/usr/bin/chromium \
    API_PORT=8080 \
    STORAGE_ADAPTER=gcs
WORKDIR /app
RUN mkdir -p /data/files && chown node:node /data/files
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||process.env.API_PORT)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/main.js"]
