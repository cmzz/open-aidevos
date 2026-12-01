import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildControlPlaneApp } from './app.js';

describe('@aidevos-open/control-plane API & repo-native OpenSpec sync', () => {
  it('exposes healthz with all 4 enterprise forges and enforces OIDC in production mode', async () => {
    const app = buildControlPlaneApp({ authMode: 'oidc' });
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json().forges).toEqual(['github', 'ghe', 'gitlab', 'gitea']);

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/forges' });
    expect(unauth.statusCode).toBe(401);
    await app.close();
  });

  it('syncs repo-native OpenSpecs idempotently, increments revision on edit, and triggers via GitHub push webhook', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-cp-sync-'));
    const repoDir = path.join(tmpDir, 'repo');
    const objectsDir = path.join(tmpDir, 'objects');
    const changeDir = path.join(repoDir, 'openspec', 'changes', '001-demo-sync');
    fs.mkdirSync(changeDir, { recursive: true });
    fs.writeFileSync(
      path.join(changeDir, 'proposal.md'),
      '# Proposal: Demo Sync\n\n## Target Paths\n- `src/a.ts`\n\n## Acceptance Criteria\n- Passes\n\n## Verification Commands\n- `pnpm test`\n',
    );

    const app = buildControlPlaneApp({
      authMode: 'dev',
      objectStoreRoot: objectsDir,
      webhookSecrets: { github: 'gh-webhook-secret' },
    });

    try {
      const projRes = await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: {
          forgeKind: 'github',
          forgeInstance: 'github.com',
          forgeRepoId: 'cmzz/open-aidevos',
          localRepoPath: repoDir,
        },
      });
      expect(projRes.statusCode).toBe(201);
      const project = projRes.json();

      // 1st sync -> creates revision 1 (frozen)
      const sync1 = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/sync-specs`,
        payload: { sourceSha: '1'.repeat(40) },
      });
      expect(sync1.statusCode).toBe(200);
      expect(sync1.json().created).toHaveLength(1);
      expect(sync1.json().created[0]).toMatchObject({
        changeKey: '001-demo-sync',
        revision: 1,
        state: 'frozen',
        sourceSha: '1'.repeat(40),
      });

      // 2nd sync with identical content -> idempotent unchanged
      const sync2 = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${project.id}/sync-specs`,
        payload: { sourceSha: '1'.repeat(40) },
      });
      expect(sync2.json().created).toHaveLength(0);
      expect(sync2.json().unchanged).toHaveLength(1);

      // Modify spec in source repo & trigger via signed GitHub push webhook -> creates revision 2
      fs.writeFileSync(
        path.join(changeDir, 'proposal.md'),
        '# Proposal: Demo Sync v2\n\n## Target Paths\n- `src/a.ts`\n- `src/b.ts`\n\n## Acceptance Criteria\n- Passes v2\n\n## Verification Commands\n- `pnpm test`\n',
      );
      const pushBody = JSON.stringify({
        ref: 'refs/heads/main',
        after: '2'.repeat(40),
        repository: {
          full_name: 'cmzz/open-aidevos',
          html_url: 'https://github.com/cmzz/open-aidevos',
        },
        commits: [{ modified: ['openspec/changes/001-demo-sync/proposal.md'] }],
      });
      const sig = `sha256=${crypto.createHmac('sha256', 'gh-webhook-secret').update(pushBody).digest('hex')}`;

      const hookRes = await app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': sig,
          'x-github-delivery': 'delivery-push-1',
        },
        payload: pushBody,
      });
      expect(hookRes.statusCode).toBe(200);
      expect(hookRes.json().synced).toBe(true);
      expect(hookRes.json().summary.created[0]).toMatchObject({
        changeKey: '001-demo-sync',
        revision: 2,
        sourceSha: '2'.repeat(40),
      });

      // Both revision 1 and revision 2 preserved intact
      const allRevs = await app.inject({
        method: 'GET',
        url: `/api/v1/projects/${project.id}/specs?latestOnly=false`,
      });
      expect(allRevs.json().specs.map((s: { revision: number }) => s.revision)).toEqual([2, 1]);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
