import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
const root = resolve(__dirname, '../../..');
const read = (p: string) => { const f = resolve(root, p); expect(existsSync(f)).toBe(true); return readFileSync(f, 'utf8'); };
describe('documentation guards', () => {
  it('guards SECURITY.md invariants', () => { const s = read('SECURITY.md'); for (const x of ['Zero-Secret Two-Phase Sandboxes','--network=none','read-only','Fail-closed exact-SHA attestation','(org_id, run_id, generation, head_sha, diff_sha)','FORCE ROW LEVEL SECURITY','uid=10001','CapDrop=ALL','DATABASE_URL','docker.sock','attestation signing keys','Forge write tokens','raw upstream LLM API keys','3 business days','30 calendar days']) expect(s).toContain(x); });
  it('guards quickstart', () => { const s = read('docs/quickstart.md'); for (const x of ['compose-demo','POSTGRES_HOST_PORT','GITEA_HOST_PORT','CONTROL_PLANE_HOST_PORT','GitHub or GitLab','codex','claude-code','opencode','internal-cli','OPENAI_UPSTREAM_URL','OPENAI_API_KEY','ANTHROPIC_API_KEY','Backend/Model']) expect(s).toContain(x); });
});
