# Design: Git-Pinned Sync & Sandboxed Coder/Verifier

## Security Boundaries
- `agent` containers never receive `/var/run/docker.sock`, `DATABASE_URL`, `ATTESTATION_*`, or Forge write tokens, and attach exclusively to the internal `gateway-only` Docker network.
- `verifier` containers mount the checked-out candidate workspace read-only (`:ro`) with `--network=none` and write scratch files only to a bounded `/tmp` tmpfs.
- Candidate handoff exports a self-contained bundle or loads trusted `baseSha` from the managed mirror before importing incremental commits.
