# Digest-pin in enterprise production builds (e.g., node:22-alpine@sha256:...)
FROM node:22-alpine

RUN apk add --no-cache git ripgrep ca-certificates \
  && addgroup -g 10001 -S sandbox \
  && adduser -u 10001 -S sandbox -G sandbox \
  && mkdir -p /workspace /home/sandbox \
  && chown -R 10001:10001 /workspace /home/sandbox

USER 10001:10001
ENV HOME=/home/sandbox
WORKDIR /workspace
