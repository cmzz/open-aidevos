FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends git ripgrep ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd -g 10001 sandbox \
  && useradd -u 10001 -g 10001 -m -d /home/sandbox sandbox \
  && mkdir -p /workspace && chown -R 10001:10001 /workspace /home/sandbox

USER 10001:10001
ENV HOME=/home/sandbox
WORKDIR /workspace
