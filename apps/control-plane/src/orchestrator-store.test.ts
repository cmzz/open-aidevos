import { describe, expect, it } from 'vitest';
import { DagSchedulerEngine } from '@aidevos-open/orchestration';
import { ControlPlaneOrchestrator } from './orchestrator-store.js';

describe('ControlPlaneOrchestrator verification command scoping', () => {
  it('preserves commands for non-verify script nodes', async () => {
    const orgId = '50000000-0000-0000-0000-000000000001';
    const scheduler = new DagSchedulerEngine();
    const orchestrator = new ControlPlaneOrchestrator(scheduler, null, []);
    const template = await orchestrator.registerTemplate(orgId, {
      slug: 'role-scoped-verification',
      version: 1,
      name: 'Role Scoped Verification',
      nodes: [
        {
          key: 'implement',
          kind: 'agent',
          backend: 'demo',
          role: 'implement',
        },
        {
          key: 'lint_spec',
          kind: 'script',
          role: 'lint_spec',
          commands: ['pnpm lint:spec'],
        },
        {
          key: 'verify',
          kind: 'script',
          role: 'verify',
          commands: ['pnpm test'],
        },
        {
          key: 'unscoped_check',
          kind: 'script',
          commands: ['pnpm check'],
        },
      ],
      edges: [
        { from: 'implement', to: 'lint_spec', kind: 'success' },
        { from: 'lint_spec', to: 'verify', kind: 'success' },
        { from: 'verify', to: 'unscoped_check', kind: 'success' },
      ],
    });
    const { run } = await orchestrator.createRun({
      orgId,
      projectId: '60000000-0000-0000-0000-000000000002',
      specId: '70000000-0000-0000-0000-000000000003',
      specChangeKey: '028a3-role-scoped',
      specBundleSha: 'a'.repeat(64),
      template,
      requestKey: 'role-scoped-verification',
      targetRef: 'refs/heads/main',
      baseSha: 'b'.repeat(40),
      specMeta: {
        verificationCommands: ['pnpm spec:verify'],
      },
    });
    const detail = await orchestrator.getRun(orgId, run.id);

    expect(detail?.tasks.find((task) => task.nodeKey === 'lint_spec')?.input.commands).toEqual([
      'pnpm lint:spec',
    ]);
    expect(detail?.tasks.find((task) => task.nodeKey === 'verify')?.input.commands).toEqual([
      'pnpm spec:verify',
    ]);
    expect(
      detail?.tasks.find((task) => task.nodeKey === 'unscoped_check')?.input.commands,
    ).toEqual(['pnpm spec:verify']);
  });
});
