# Proposal: 057c-multi-upstream-model-gateway

## Summary
Upgrade `deploy/compose/demo-gateway.mjs` into a route-table multi-upstream LLM gateway (`/routes/<routeId>/v1/*`) supporting OpenAI and Anthropic upstreams, upstream-only API key injection via environment variable names, optional per-route model overrides, non-secret `/healthz` route metadata, and an importable server factory with dedicated Vitest coverage.

## Target Paths
- `deploy/compose/demo-gateway.mjs`
- `apps/control-plane/src/demo-gateway.test.ts`

## Security & Architecture Guardrails (Mandatory)
1. **Zero-Secret Sandbox Invariant**: Upstream LLM API keys exist ONLY in the gateway process `process.env[route.apiKeyEnv]`. Client `authorization` and `x-api-key` headers from task sandboxes MUST be stripped before forwarding, and `GET /healthz` MUST NEVER emit API keys, tokens, or raw secret values.
2. **Safe Standalone Entrypoint**: The standalone CLI startup block in `deploy/compose/demo-gateway.mjs` MUST read strictly from `process.env` (never undefined properties such as `process.legacyEnv`) and guard `server.listen(...)` so importing the module in Vitest does not bind sockets or leak open handles.

## Design & Requirements
1. **`deploy/compose/demo-gateway.mjs`**:
   - Export `createGatewayServer(config)` (and optional `parseGatewayRoutes(rawJson, env)`) so unit tests can instantiate and close ephemeral servers cleanly without spawning orphaned sockets.
   - Support an optional JSON route table via `LLM_GATEWAY_ROUTES_JSON` mapping `routeId` to `{ protocol: 'openai' | 'anthropic', upstreamUrl, apiKeyEnv?, allowKeyless?, modelOverride? }`.
   - Route `/routes/<routeId>/v1/*` to the matching upstream:
     - Strip `/routes/<routeId>` before joining `/v1/*` onto `route.upstreamUrl`.
     - Strip incoming client `authorization` and `x-api-key` headers.
     - Inject upstream auth header resolved exclusively from `env[route.apiKeyEnv]` (`Authorization: Bearer ...` for `openai`, `x-api-key: ...` for `anthropic`), failing closed with `502` if `allowKeyless` is not true and no key is resolved.
     - Apply optional `modelOverride` on JSON POST request bodies when configured.
     - Return `404 { error: 'unknown_gateway_route' }` for unknown route IDs.
   - Preserve 100% backward compatibility for existing `/v1/*` OpenAI/Anthropic proxy and offline deterministic fallback.
   - Include non-secret configured route IDs and protocols (never keys or secret env values!) in `GET /healthz`.
2. **`apps/control-plane/src/demo-gateway.test.ts`**:
   - Test multi-upstream `/routes/<routeId>/v1/*` forwarding for both `openai` and `anthropic` routes against ephemeral local mock HTTP servers.
   - Verify client auth header stripping, upstream auth header injection, optional `modelOverride`, and `404 unknown_gateway_route`.
   - Verify `GET /healthz` JSON body (`JSON.stringify(healthBody)`) lists route IDs & protocols and never leaks any configured upstream API key value.
   - Spawn `deploy/compose/demo-gateway.mjs` directly via `child_process.spawn(process.execPath, ...)` on an ephemeral port, verify `/healthz` responds `200`, and cleanly terminate the child process so standalone CLI boot is proven crash-free.

## Acceptance Criteria
1. `deploy/compose/demo-gateway.mjs` cleanly supports `/routes/<routeId>/v1/*` multi-upstream routing, upstream-only auth injection, model override, non-secret `/healthz`, and backward-compatible `/v1/*`.
2. Standalone CLI startup and importable `createGatewayServer` both pass Vitest verification with zero leaked sockets or secrets.
3. Verification commands pass cleanly.
