# Proposal: Runtime Capabilities Discovery & Structured Routing Preset UX

## Motivation

In System Settings under Model Routing Presets, the Add Routing Preset form currently uses plain free-text inputs for coding backend, reviewer backend, model route, reviewer route, and gateway route. Users must memorize exact internal backend identifiers such as `codex` or `claude-code` and configured gateway route IDs without any discovery from the running control plane or LLM gateway, while invalid backend names are accepted by the settings API until runtime failure. In addition, the Chinese label for `settings.wireApi` is currently mistranslated as `线上 API` instead of protocol-oriented wording.

This change adds a read-only runtime capabilities discovery endpoint and backend enum validation to settings routes, and upgrades the Settings routing form to use structured selectors, live gateway route discovery, backend-linked model suggestions, and accurate bilingual labels.

## Target Paths

- apps/control-plane/src/settings-routes.ts
- apps/control-plane/src/settings-routes.test.ts
- apps/web/src/lib/types.ts
- apps/web/src/lib/api.ts
- apps/web/src/features/settings/SettingsLayout.tsx
- apps/web/src/lib/locales/en-US.ts
- apps/web/src/lib/locales/zh-CN.ts
- apps/web/src/settings-hub.test.ts

## Design

### 1. Control-Plane Capabilities Discovery & Strict Backend Validation

In `settings-routes.ts`:
- Enforce that `defaultBackend`, `routingPresets[i].backend`, and optional `routingPresets[i].reviewerBackend` match the canonical `CoderBackendName` set (`codex`, `claude-code`, `opencode`, `internal-cli`, `acp`, `demo`), rejecting unknown values with HTTP 400 (`invalid_request`).
- Add `GET /api/v1/settings/runtime-capabilities` returning `{ capabilities: RuntimeCapabilities }` with:
  - `backends`: ordered metadata for all six `CoderBackendName` backends (`id`, `label`, `supportsWireApi`, `recommendedModels`), deduplicating and prepending `DEFAULT_AGENT_MODEL` into the matching backend when configured.
  - `wireApis`: `['responses', 'chat']`.
  - `defaults`: `{ backend, model }` derived from `DEFAULT_AGENT_BACKEND` (when valid) and `DEFAULT_AGENT_MODEL`.
  - `gateway`: `{ configured, reachable, mode, providers: { openai, anthropic }, routes: Array<{ id, protocol }> }` probed from the `/healthz` endpoint derived from `LLM_GATEWAY_ENDPOINT` (with an optional injectable `gatewayHealthProbe` dependency on `SettingsRouteDeps` for deterministic tests and a short fetch timeout). Never include API keys or secret values. If the gateway is unconfigured or unreachable, return HTTP 200 gracefully with `reachable: false`, `mode: 'unknown'`, and `routes: []`.

### 2. Frontend API Client & Types

- Add `CoderBackendName`, `BackendCapability`, `GatewayRouteOption`, and `RuntimeCapabilities` interfaces to `apps/web/src/lib/types.ts`.
- Add `getRuntimeCapabilities()` to `apps/web/src/lib/api.ts` calling `GET /api/v1/settings/runtime-capabilities` and unwrapping `{ capabilities }`.

### 3. Structured Routing Preset Form & Localization

In `SettingsLayout.tsx`:
- Query `api.getRuntimeCapabilities()` when viewing `models` or `general`, with safe static backend fallback metadata while loading.
- Upgrade the Add Routing Preset form:
  - Replace free-text `<Input>` for `backend` with a `<Select>` populated from discovered `backends`.
  - Replace free-text `<Input>` for `reviewerBackend` with a `<Select>` offering a default empty option (`Same as coding backend` / `同编码后端`) plus all discovered `backends`.
  - Pair `model` and `reviewerModel` inputs with backend-linked `<datalist>` options and clickable quick-pick recommendation chips (derived from the selected backend's `recommendedModels` and runtime defaults) while keeping free-text entry for custom upstream model aliases.
  - Clarify the `wireApi` `<Select>` options (`Auto default`, `OpenAI Responses API`, `Chat Completions API`) and display a subtle hint when the selected coding backend has `supportsWireApi === false`.
  - Replace the plain `gatewayRoute` `<Input>` with a `<Select>` populated from discovered `gateway.routes` (labeled with route ID and protocol), plus `Default gateway route` and `Custom route ID...` (which reveals a text `<Input>` only when selected), alongside a compact gateway status indicator.
  - Wire the same discovered backend options and model `<datalist>` suggestions into the `general` defaults panel (`defaultBackend`, `defaultModel`, `defaultReviewerModel`).
- Export pure helper functions from `SettingsLayout.tsx` (such as resolving recommended models for a backend and deriving gateway route selection mode) so frontend unit tests can verify them deterministically.
- Fix `'settings.wireApi'` in `zh-CN.ts` from `'线上 API'` to `'接口协议 (Wire API)'` and add bilingual keys for all new dropdown options, hints, and gateway status labels in both `en-US.ts` and `zh-CN.ts`.

## Acceptance Criteria

1. `GET /api/v1/settings/runtime-capabilities` returns all six `CoderBackendName` backends with `recommendedModels`, `wireApis`, env `defaults`, and live-probed `gateway` metadata without exposing secrets, and degrades gracefully with HTTP 200 when the gateway is unreachable.
2. `PUT /api/v1/settings` rejects invalid `defaultBackend`, `routingPresets[].backend`, and `routingPresets[].reviewerBackend` values with HTTP 400 while preserving existing valid settings behavior and secret rejection checks.
3. `apps/web/src/lib/api.ts` exposes `getRuntimeCapabilities()` matching the control-plane contract.
4. `SettingsLayout.tsx` renders `<Select>` controls for coding backend, reviewer backend, wire API, and discovered gateway routes (with custom route ID fallback), plus backend-linked model suggestions for model route and reviewer route.
5. `zh-CN.ts` fixes `settings.wireApi` to `'接口协议 (Wire API)'` and maintains strict bilingual key parity with `en-US.ts`.
6. Both `apps/control-plane/src/settings-routes.test.ts` and `apps/web/src/settings-hub.test.ts` cover the new discovery API, validation, client call, and helper logic, and all typecheck, test, and build checks pass.

## Verification

- `pnpm --filter @aidevos-open/control-plane typecheck`
- `pnpm --filter @aidevos-open/control-plane test`
- `pnpm --filter @aidevos-open/web typecheck`
- `pnpm --filter @aidevos-open/web test`
- `pnpm --filter @aidevos-open/web build`
