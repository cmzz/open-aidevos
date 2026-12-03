# Proposal: 059-k8s-kind-smoke-inbox-polish-and-v020-docs

## Summary
Complete the final `v0.2.0` milestone deliverables: align Helm `values.yaml` `worker.sandboxImage` to `node:22-alpine`, add a reproducible Kubernetes/Helm smoke verifier (`scripts/verify-k8s-kind-smoke.mjs` + `package.json` `verify:k8s-smoke` script), add `Approve & Publish` + `Open Workbench` action buttons alongside `Request Changes` in `/inbox` Code PR Reviews (`apps/web/src/features/reviews/ReviewQueuePage.tsx`), and update `README.md`, `CHANGELOG.md`, `docs/architecture.md`, and `packages/openspec/src/docs-guard.test.ts` for the `v0.2.0` release.

## Target Paths
- `deploy/k8s/helm/aidevos-open/values.yaml`
- `deploy/k8s/helm/aidevos-open/values-kind.yaml`
- `scripts/verify-k8s-kind-smoke.mjs`
- `package.json`
- `apps/web/src/features/reviews/ReviewQueuePage.tsx`
- `README.md`
- `CHANGELOG.md`
- `docs/architecture.md`
- `packages/openspec/src/docs-guard.test.ts`

## Security & Documentation Guardrails (Mandatory)
1. **Zero Commercialization Substrings**: NEVER include forbidden words (`Stripe`, `WeChat Pay`, `Alipay`, `pricing page`, `billing`, `payment gateway`, `commercial delivery`, `OPC`) anywhere in `README.md` or `CHANGELOG.md` (not even in negative phrases — use "engineering capacity limits" / "zero commercialization" instead).
2. **Preserve Existing Docs Guards**: Keep all existing v0.1.0 / Phase D / Phase E guard strings in `README.md` and `CHANGELOG.md` (`13-table`, `FORCE ROW LEVEL SECURITY`, `issue_intakes`, `Anti-Slop`, `aidevos intakes <projectId>`, `Anti-Laziness`, `MISSING_TARGET_PATH`, `MISSING_TEST_DELTA`, `Independent Spec Auditor`, `criteriaVerdicts`, `GET /api/v1/capacity`, `Fleet`, `Review Queue`, `Specs`, `Issues`, `Templates`, `Capacity & Locks`, `Draft Spec PR`, `1 -> N`, `verify:issue-webhook-e2e`).
3. **Zero-Secret Sandbox Invariant**: `scripts/verify-k8s-kind-smoke.mjs` must verify rendered Kubernetes manifests and `KubernetesSandboxProvider` invariants (dual pod labels `aidevos.io/role` + `app.kubernetes.io/component`, non-root `uid=10001`, dropped capabilities, fail-closed `subPath`, zero raw secrets in pod specs).

## Design & Requirements
1. **`deploy/k8s/helm/aidevos-open/values.yaml`**:
   - Align `worker.sandboxImage` to `"node:22-alpine"` (matching `values-kind.yaml` and all Node 22 Dockerfiles).
2. **`scripts/verify-k8s-kind-smoke.mjs` & `package.json`**:
   - Add `"verify:k8s-smoke": "node scripts/verify-k8s-kind-smoke.mjs"` to root `package.json` (and bump root `version` to `"0.2.0"`).
   - Implement `scripts/verify-k8s-kind-smoke.mjs`:
     - Support `--self-check` / `--dry-run`: validate `deploy/k8s/helm/aidevos-open/Chart.yaml` (`0.2.0`), `values.yaml` (`node:22-alpine`), and `values-kind.yaml` (`node:22-alpine`); run `helm lint --strict` and `helm template` with `values-kind.yaml` when `helm` is installed on PATH, verifying zero duplicate manifests, `NetworkPolicy` egress isolation, and zero raw secret literals; also verify `packages/sandbox/src/k8s-provider.ts` enforces fail-closed `subPath` validation and dual labels.
     - Without `--self-check`: check if `kubectl` + an active cluster context are available; if absent, exit with a clear diagnostic instructing how to run with a `kind` cluster or `--self-check`; if present, render and apply a dry-run server/client manifest check cleanly.
3. **`apps/web/src/features/reviews/ReviewQueuePage.tsx`**:
   - In the `codeReviews` tab header, render three cohesive actions side-by-side:
     - `Open Workbench` (`variant="ghost"`, navigating to `/runs/${evidenceView.run.id}/g/${evidenceView.run.generation}`)
     - `Request Changes (g+1)` (`variant="danger"`, opening the request-changes modal)
     - `Approve & Publish` (`variant="primary"`, calling `approveRun(evidenceView.run)` with `disabled={!evidenceView.run.headSha || !evidenceView.run.diffSha}`)
4. **`README.md`, `CHANGELOG.md`, `docs/architecture.md`, `packages/openspec/src/docs-guard.test.ts`**:
   - Add a comprehensive **`v0.2.0`** section in `CHANGELOG.md`, update `README.md` and `docs/architecture.md` to reflect the `v0.2.0` architecture:
     - `21-table` PostgreSQL 16 schema with `FORCE ROW LEVEL SECURITY` (`0004_accounts_and_settings.sql` + `0005_review_comments.sql` + upgrade app-role grants)
     - Bilingual `zh-CN` / `en-US` Craft Engineering Console (4-item primary delivery nav `/inbox`, `/issues`, `/specs`, `/runs`, bespoke geometric `BrandMark`, full-page 9-section `/settings/*` System Settings Hub)
     - Enterprise Accounts, RBAC (`owner` / `maintainer` / `reviewer` / `viewer`), Local Setup Wizard, HttpOnly Sessions, `aid_pat_` Personal Access Tokens, and fail-closed `AUTH_MODE=oidc`
     - Interactive Human-AI Collaboration Workbench (`POST /api/v1/projects/:id/issue-intakes`, inline Clarification Q&A `/clarify`, OpenSpec Markdown Reader `/specs/:specId/files`, line-anchored `review_comments`, and `request-changes` feeding `g+1` `previousFailureFeedback`)
     - Multi-Upstream LLM Gateway (`/routes/<routeId>/v1/*`) & Multi-CLI hardening (`codex`, `claude-code`, `opencode`, `internal-cli`)
     - Unified Helm Chart `0.2.0` & `verify:k8s-smoke`
   - Add a `v0.2.0` test case in `packages/openspec/src/docs-guard.test.ts` verifying `verify:k8s-smoke` script registration, `node:22-alpine` alignment across both Helm values files, `README.md`/`CHANGELOG.md`/`docs/architecture.md` v0.2.0 highlights, and zero commercialization terms.

## Acceptance Criteria
1. `deploy/k8s/helm/aidevos-open/values.yaml` uses `node:22-alpine`, and `scripts/verify-k8s-kind-smoke.mjs` runs cleanly in `--self-check` mode via `verify:k8s-smoke`.
2. `/inbox` Code PR Reviews header provides `Open Workbench`, `Request Changes (g+1)` (`danger`), and `Approve & Publish` (`primary`).
3. `README.md`, `CHANGELOG.md`, `docs/architecture.md`, and `packages/openspec/src/docs-guard.test.ts` document all `v0.2.0` capabilities while passing every existing and new guard check.
4. Verification commands pass cleanly.
