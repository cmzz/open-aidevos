# Multi-stage production image for @aidevos-open/worker (trusted sandbox orchestrator)
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate && apk add --no-cache git
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps/worker ./apps/worker
RUN pnpm install --frozen-lockfile && pnpm --filter @aidevos-open/worker... build

FROM node:22-alpine AS runtime
WORKDIR /app
RUN apk add --no-cache git ca-certificates tar
COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/worker ./apps/worker
RUN mkdir -p /var/lib/aidevos/objects /var/lib/aidevos/workspaces /var/lib/aidevos/mirrors
ENV NODE_ENV=production
CMD ["node", "apps/worker/dist/index.js"]
