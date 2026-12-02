# Tasks: 025-worker-resilience-sse-unwrap-and-archive-tests

- [ ] Guard worker poll loop against transient network errors (`ECONNREFUSED`) with retry backoff in `apps/worker/src/index.ts`.
- [ ] Add `restart: unless-stopped` to long-lived Compose services in `docker-compose.yml`.
- [ ] Unwrap `{ payload }` envelope in `apps/web/src/App.tsx`'s `task_log` SSE listener.
- [ ] Add readable integration test for automatic OpenSpec archiving on re-sync in `apps/control-plane/src/app.test.ts`.
- [ ] Run package builds, typechecks, web build, and unit tests cleanly.
