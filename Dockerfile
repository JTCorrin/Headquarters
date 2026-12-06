# syntax=docker/dockerfile:1

FROM node:22-slim AS builder
WORKDIR /app

RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:22-slim AS runner
WORKDIR /app

ARG SUPABASE_CLI_VERSION=2.111.0

# Pre-install Supabase CLI so platform pre-deploy commands (`./scripts/pre-deploy.sh`
# or `supabase db push --db-url "$DATABASE_URL" --yes`) run cleanly on Debian glibc
# without downloading the CLI on every deploy.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && npm install -g "supabase@${SUPABASE_CLI_VERSION}" \
  && npm cache clean --force

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    BODY_SIZE_LIMIT=10M

COPY --from=builder --chown=node:node /app/build ./build
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/supabase ./supabase
COPY --from=builder --chown=node:node /app/scripts/pre-deploy.sh ./scripts/pre-deploy.sh

RUN chmod +x ./scripts/pre-deploy.sh

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "build/index.js"]
