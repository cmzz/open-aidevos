# Tasks: 064-settings-routing-preset-discovery-ux

- [ ] Add `CoderBackendName` validation to `normalizeSettings` and `normalizeRoutingPreset`, and register `GET /api/v1/settings/runtime-capabilities` with fail-soft `/healthz` gateway probing in `apps/control-plane/src/settings-routes.ts`.
- [ ] Add control-plane tests in `apps/control-plane/src/settings-routes.test.ts` covering runtime capabilities discovery, unreachable gateway fallback, and invalid backend rejection.
- [ ] Add `RuntimeCapabilities` types in `apps/web/src/lib/types.ts` and `getRuntimeCapabilities()` in `apps/web/src/lib/api.ts`.
- [ ] Fix `settings.wireApi` Chinese translation and add bilingual keys for structured routing preset controls in `apps/web/src/lib/locales/en-US.ts` and `apps/web/src/lib/locales/zh-CN.ts`.
- [ ] Upgrade `apps/web/src/features/settings/SettingsLayout.tsx` to use discovered backend selects, backend-linked model suggestions, protocol descriptions, and gateway route select with custom route fallback.
- [ ] Add frontend unit tests in `apps/web/src/settings-hub.test.ts` covering `getRuntimeCapabilities()`, routing preset selection helpers, and `settings.wireApi` localization.
- [ ] Run control-plane and web typecheck, unit tests, and web build to verify all checks pass.
