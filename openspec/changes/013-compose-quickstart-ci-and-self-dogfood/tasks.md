# Tasks: 013 Compose Quickstart, CI & Self-Dogfood

- [ ] Create `deploy/images/control-plane.Dockerfile` and `deploy/images/worker.Dockerfile` and upgrade `node.Dockerfile` with `pnpm`
- [ ] Implement full DB migration + Gitea provisioning in `deploy/compose/bootstrap.mjs` and update `docker-compose.yml` with shared workspace volume
- [ ] Add `.github/workflows/ci.yml` and structured JSON logging + `/metrics`
- [ ] Run 3x clean cold-start `< 10 min` Compose PR verifications and execute 1st self-dogfood PR on `aidevos-open`
- [ ] Verify with `pnpm typecheck && pnpm test && pnpm build`
