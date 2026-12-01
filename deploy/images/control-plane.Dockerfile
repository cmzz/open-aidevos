# Multi-stage production image for @aidevos-open/control-plane (includes git + built 4-screen Fleet Console)
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.32.1 --activate && apk add --no-cache git
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY apps ./apps
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:22-alpine AS runtime
WORKDIR /app
RUN apk add --no-cache git ca-certificates tar && addgroup -g 10001 aidevos && adduser -D -u 10001 -G aidevos aidevos
COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages ./packages
COPY --from=builder /app/apps/control-plane ./apps/control-plane
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY templates ./templates
RUN mkdir -p /var/lib/aidevos/objects /var/lib/aidevos/mirrors && chown -R 10001:10001 /var/lib/aidevos
USER 10001:10001
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4100
EXPOSE 4100
CMD ["node", "apps/control-plane/dist/server.js"]
