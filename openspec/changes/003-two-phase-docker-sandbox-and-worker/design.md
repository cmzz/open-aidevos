# Design: Two-Phase Docker Sandbox & Worker

## Isolation Matrix
| Phase | Container Network | Secrets Mounted | Filesystem |
| :--- | :--- | :--- | :--- |
| `hydrate` | Private mirror / bridge | Ephemeral mirror auth only | Produces immutable workspace tar/volume digest |
| `agent` | `aidevos_gateway_only` (internal=true) | Zero DB / zero Docker / zero Forge write tokens | Ephemeral worktree from `base_sha` + frozen OpenSpec |
| `verifier` | `none` | Zero secrets | Fresh checkout from read-only candidate `git bundle` |

## Anti-Reward-Hacking & CBSE Defenses
1. Before running verifier commands, inspect `git diff --name-status base_sha..head_sha` with `core.hooksPath=/dev/null`:
   - Reject changes matching `immutablePaths` (e.g. `.github/workflows/**`, `.gitlab-ci.yml`, protected test harnesses) with `policy_denied:immutable_path_tamper`.
   - Reject changes outside `allowedWriteGlobs` when declared (e.g. `test-backfill` template forbids modifying production `src/`).
   - Reject any `.git/` or hook injection in exported bundles.
2. Container exit code handling is fail-closed: only integer `StatusCode === 0` counts as pass.
3. Startup and periodic orphan GC lists containers matching `aidevos-open.managed=true` + `aidevos-open.worker_id` and terminates any container whose lease is no longer active.
