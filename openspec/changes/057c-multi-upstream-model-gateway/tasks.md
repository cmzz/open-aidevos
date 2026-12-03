# Tasks: 057c-multi-upstream-model-gateway

## Implementation Tasks
- [ ] Upgrade `deploy/compose/demo-gateway.mjs` to export `createGatewayServer` / `parseGatewayRoutes`, support `LLM_GATEWAY_ROUTES_JSON` `/routes/<routeId>/v1/*` multi-upstream routing with header stripping, upstream-only auth injection, optional `modelOverride`, `404 unknown_gateway_route`, non-secret `/healthz`, backward-compatible `/v1/*`, and clean standalone CLI startup using only `process.env`.
- [ ] Create `apps/control-plane/src/demo-gateway.test.ts` testing OpenAI + Anthropic named routes, header stripping, upstream auth injection, model override, `404 unknown_gateway_route`, `/healthz` secret redaction, and standalone CLI process boot.

## Verification
- `pnpm build`
- `pnpm typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
