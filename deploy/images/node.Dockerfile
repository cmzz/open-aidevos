# Hardened Node.js 22 toolchain image for aidevos-open isolated sandboxes
# Supports pnpm offline/hydrated execution + optional Codex & Claude Code CLI installation
FROM node:22-alpine
ARG INSTALL_CODEX_CLI=false
ARG INSTALL_CLAUDE_CLI=false
RUN apk add --no-cache git ripgrep ca-certificates bash \
  && corepack enable && corepack prepare pnpm@10.32.1 --activate \
  && if [ "$INSTALL_CODEX_CLI" = "true" ]; then npm install -g @openai/codex; fi \
  && if [ "$INSTALL_CLAUDE_CLI" = "true" ]; then npm install -g @anthropic-ai/claude-code; fi \
  && addgroup -g 10001 sandbox \
  && adduser -D -u 10001 -G sandbox sandbox \
  && mkdir -p /workspace /tmp && chown -R 10001:10001 /workspace /tmp
USER 10001:10001
ENV HOME=/tmp
WORKDIR /workspace
