# Tasks: 021-live-sandbox-log-stream-api

- [ ] Add bounded per-run log ring buffer, `POST /api/v1/worker/logs` (worker-auth protected + SSE `task_log` broadcast), and org-scoped `GET /api/v1/runs/:id/logs` in `apps/control-plane/src/app.ts`.
- [ ] Emit best-effort lifecycle progress milestones (`hydrate_started`, `agent_started`, `agent_completed`, `verifier_started`, `verifier_completed`) and pass `NO_COLOR=1` / `FORCE_COLOR=0` to offline verifiers in `apps/worker/src/index.ts`.
- [ ] Add readable integration tests in `apps/control-plane/src/app.test.ts` covering fail-closed worker auth (`401`), bounded log storage, and org isolation (`404`).
- [ ] Run package builds, typechecks, and unit tests cleanly.
