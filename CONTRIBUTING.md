# Contributing to `aidevos-open`

Thank you for helping build `aidevos-open` — an open-source enterprise AI-Native delivery engine.

## Developer Certificate of Origin (DCO)

Every commit must include a `Signed-off-by` line confirming you have the right to submit the contribution under the Apache-2.0 license:

```bash
git commit -s -m "feat(forge): add GitLab merge train enqueue support"
```

## Engineering Principles

1. **Zero Commercialization Baggage**: `aidevos-open` is strictly an enterprise internal R&D delivery platform. Do not add SaaS billing, checkout, payment adapters, or marketing gates.
2. **Fail-Closed Verification**: Never allow PR/MR publication when `head_sha`, `diff_sha`, `generation`, required verification gates, or human approval mismatch.
3. **Zero-Secret Sandboxes**: Task containers must never receive PostgreSQL credentials, `docker.sock`, or raw Forge write tokens.
4. **Contract-First Adapters**: Any new Forge, Coder, LLM Gateway, or Sandbox adapter must pass the shared contract test suite.

## Local Verification

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```
