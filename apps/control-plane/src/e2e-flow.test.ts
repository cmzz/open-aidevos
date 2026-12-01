import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractCanonicalGitDiff } from '@aidevos-open/evidence';
import { evaluateDiffPolicy } from '@aidevos-open/sandbox';
import { buildControlPlaneApp } from './app.js';

describe('Wave 1 Full End-to-End Delivery Flow (001 -> 002 -> 003 -> 004 -> 005)', () => {
  it('syncs repo-native OpenSpec, dispatches batch run, verifies diff policy & SHA evidence, and approves cleanly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-e2e-'));
    const repoDir = path.join(tmpDir, 'repo');
    const objectsDir = path.join(tmpDir, 'objects');

    fs.mkdirSync(path.join(repoDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'openspec', 'changes', '001-health-meta'), { recursive: true });

    fs.writeFileSync(path.join(repoDir, 'src', 'health.ts'), 'export const health = () => "ok";\n');
    fs.writeFileSync(
      path.join(repoDir, 'openspec', 'changes', '001-health-meta', 'proposal.md'),
      '# Proposal: Health Meta\n\n## Target Paths\n- `src/health.ts`\n\n## Acceptance Criteria\n- Returns metadata\n\n## Verification Commands\n- `pnpm test`\n',
    );

    const git = (args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@corp.internal', ...args], {
        cwd: repoDir,
        encoding: 'utf8',
      }).trim();

    git(['init', '-b', 'main']);
    git(['add', '-A']);
    git(['commit', '--no-gpg-sign', '-m', 'init repo with OpenSpec']);
    const baseSha = git(['rev-parse', 'HEAD']);

    const app = buildControlPlaneApp({ authMode: 'dev', objectStoreRoot: objectsDir });

    try {
      // 1. Register repo & sync repo-native OpenSpec (001)
      const proj = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          payload: {
            forgeKind: 'gitea',
            forgeInstance: '127.0.0.1:3000',
            forgeRepoId: 'demo/sample-service',
            localRepoPath: repoDir,
          },
        })
      ).json();

      const sync = (
        await app.inject({
          method: 'POST',
          url: `/api/v1/projects/${proj.id}/sync-specs`,
          payload: {},
        })
      ).json();
      expect(sync.sourceSha).toBe(baseSha);
      expect(sync.created).toHaveLength(1);
      const specId = sync.created[0].id;

      // 2. Dispatch batch run (002)
      const batch = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/batches',
          payload: { projectId: proj.id, specIds: [specId], templateSlug: 'standard-feature' },
        })
      ).json();
      expect(batch.dispatchedCount).toBe(1);
      const runId = batch.runs[0].id;

      // 3. Worker claims 'implement' task, produces real Git commit + canonical diff (003/004)
      const claim1 = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'worker-e2e' },
        })
      ).json().claimed;
      expect(claim1.task.nodeKey).toBe('implement');

      fs.writeFileSync(
        path.join(repoDir, 'src', 'health.ts'),
        'export const health = () => ({ status: "ok", version: "0.1.0" });\n',
      );
      git(['add', 'src/health.ts']);
      git(['commit', '--no-gpg-sign', '-m', 'feat: add health metadata']);
      const headSha = git(['rev-parse', 'HEAD']);
      const diff = extractCanonicalGitDiff({ workdir: repoDir, baseSha, headSha });

      const policyCheck = evaluateDiffPolicy({
        changedFiles: ['src/health.ts'],
        immutablePaths: ['.github/workflows/**', '.gitlab-ci.yml'],
      });
      expect(policyCheck.allowed).toBe(true);

      const complete1 = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: claim1.run.orgId,
          runId,
          taskId: claim1.task.id,
          generation: claim1.task.generation,
          leaseEpoch: claim1.task.leaseEpoch,
          leaseOwner: 'worker-e2e',
          status: 'succeeded',
          headSha,
          diffSha: diff.diffSha,
          unifiedDiff: diff.unifiedDiff,
        },
      });
      expect(complete1.statusCode).toBe(200);

      // 4. Worker claims offline 'verify' task -> succeeds -> run enters awaiting_review
      const claim2 = (
        await app.inject({
          method: 'POST',
          url: '/api/v1/worker/claim',
          payload: { workerId: 'worker-e2e' },
        })
      ).json().claimed;
      expect(claim2.task.nodeKey).toBe('verify');

      const complete2 = await app.inject({
        method: 'POST',
        url: '/api/v1/worker/complete',
        payload: {
          orgId: claim2.run.orgId,
          runId,
          taskId: claim2.task.id,
          generation: claim2.task.generation,
          leaseEpoch: claim2.task.leaseEpoch,
          leaseOwner: 'worker-e2e',
          status: 'succeeded',
          headSha,
          diffSha: diff.diffSha,
          exitCode: 0,
        },
      });
      expect(complete2.json().run.state).toBe('awaiting_review');

      // 5. Screen 4 Evidence Cockpit fetches parsed diff hunks & exact SHA (005)
      const evidenceRes = await app.inject({ method: 'GET', url: `/api/v1/runs/${runId}/evidence` });
      expect(evidenceRes.statusCode).toBe(200);
      const evidenceBody = evidenceRes.json();
      expect(evidenceBody.run.headSha).toBe(headSha);
      expect(evidenceBody.run.diffSha).toBe(diff.diffSha);
      expect(evidenceBody.parsedDiff[0].newPath).toBe('src/health.ts');
      expect(evidenceBody.parsedDiff[0].additions).toBe(1);

      // 6. Approve with exact SHA -> advances human_gate to publishing
      const approveRes = await app.inject({
        method: 'POST',
        url: `/api/v1/runs/${runId}/approve`,
        headers: { 'x-actor-subject': 'lead@corp.internal' },
        payload: {
          expectedGeneration: 1,
          expectedHeadSha: headSha,
          expectedDiffSha: diff.diffSha,
        },
      });
      expect(approveRes.statusCode).toBe(200);
      expect(approveRes.json().run.state).toBe('publishing');
      expect(approveRes.json().approvalEvidenceId).toBeTruthy();
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
