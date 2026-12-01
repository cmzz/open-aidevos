# Hardened Node.js 22 toolchain image for aidevos-open isolated sandboxes
# Supports pnpm offline/hydrated execution + optional Coding CLI installation via build args
FROM node:22-alpine
ARG INSTALL_CODEX_CLI=false
RUN apk add --no-cache git ripgrep ca-certificates bash \
  && corepack enable && corepack prepare pnpm@10 --activate \
  && if [ "$INSTALL_CODEX_CLI" = "true" ]; then npm install -g @openai/codex; fi \
  && addgroup -g 10001 sandbox \
  && adduser -D -u 10001 -G sandbox sandbox \
  && mkdir -p /workspace /tmp && chown -R 10001:10001 /workspace /tmp
USER 10001:10001
WORKDIR /workspace
