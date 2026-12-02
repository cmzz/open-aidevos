## Summary

Describe the problem and the smallest verified change that resolves it.

## OpenSpec

- Change: `openspec/changes/<change-id>/`
- Declared Target Paths: ``

## Checklist

- [ ] This PR links to its Repo-Native OpenSpec and stays within the declared Target Paths.
- [ ] Local verification passes with `pnpm build && pnpm typecheck && pnpm test`.
- [ ] Every commit is DCO signed with a `Signed-off-by: Your Name <you@example.com>` trailer.
- [ ] Verification and publication remain fail-closed for the current `generation`, `head_sha`, and `diff_sha`.
- [ ] No tests, attestations, CI checks, or immutable verification guards were weakened or bypassed.
- [ ] Task sandboxes receive no `DATABASE_URL`, `docker.sock`, attestation keys, Forge write tokens, or raw upstream LLM API keys.
- [ ] This change adds no SaaS billing, pricing pages, payment adapters, or commercial delivery workflow.
