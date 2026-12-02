# Hardened Node.js 22 (glibc) toolchain image for aidevos-open isolated sandboxes
# Supports pnpm 10 offline/hydrated execution + optional Codex, Claude Code, and OpenCode CLIs
FROM node:22-slim
ARG INSTALL_CODEX_CLI=false
ARG INSTALL_CLAUDE_CLI=false
ARG INSTALL_OPENCODE_CLI=false
RUN apt-get update && apt-get install -y --no-install-recommends git ripgrep ca-certificates bash curl \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable && corepack prepare pnpm@10.32.1 --activate \
  && if [ "$INSTALL_CODEX_CLI" = "true" ]; then npm install -g @openai/codex; fi \
  && if [ "$INSTALL_CLAUDE_CLI" = "true" ]; then npm install -g @anthropic-ai/claude-code; fi \
  && if [ "$INSTALL_OPENCODE_CLI" = "true" ]; then npm install -g opencode-ai; fi \
  && groupadd -g 10001 sandbox \
  && useradd -m -d /tmp -u 10001 -g 10001 -s /bin/bash sandbox \
  && mkdir -p /workspace /tmp && chown -R 10001:10001 /workspace /tmp
USER 10001:10001
ENV HOME=/tmp
WORKDIR /workspace
