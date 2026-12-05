# syntax=docker/dockerfile:1.7
# MahiSys ERP web (office UI, operator PWA, portals). Build from the repository root:
#   docker build -f deploy/docker/web.Dockerfile -t mahisys-web .
# At runtime set API_INTERNAL_URL (where /api/* is forwarded). No API URL is baked into the image.

ARG NODE_VERSION=22.11.0

FROM node:${NODE_VERSION}-bookworm-slim AS build
# Corepack in this Node release ships outdated npm signing keys; install pnpm directly.
RUN npm install -g pnpm@10.28.0 && pnpm --version
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/domain/package.json packages/domain/
COPY packages/ui/package.json packages/ui/
COPY packages/i18n/package.json packages/i18n/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @mahisys/web...
COPY packages/domain packages/domain
COPY packages/ui packages/ui
COPY packages/i18n packages/i18n
COPY apps/web apps/web
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @mahisys/domain build && pnpm --filter @mahisys/web build

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=8080 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "apps/web/server.js"]
