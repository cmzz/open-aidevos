import { describe, expect, it } from 'vitest';
import { DagSchedulerEngine } from './scheduler.js';

const STANDARD_WORKFLOW = {
  slug: 'standard-feature',
  version: 1,
  name: 'Standard Feature',
  nodes: [
    { key: 'implement', kind: 'agent', backend: 'claude-code' },
    { key: 'verify', kind: 'script', commands: ['pnpm test'] },
    { key: 'review_gate', kind: 'human_gate' },
    { key: 'publish', kind: 'system', action: 'publish_pr' },
  ],
  edges: [
    { from: 'implement', to: 'verify', kind: 'success', maxLoops: 0 },
    { from: 'verify', to: 'implement', kind: 'failure_loop', maxLoops: 2 },
    { from: 'verify', to: 'review_gate', kind: 'success', maxLoops: 0 },
    { from: 'review_gate', to: 'publish', kind: 'success', maxLoops: 0 },
  ],
};

describe('002 DagSchedulerEngine — concurrency, lease fencing, and bounded failure_loop', () => {
  it('runs multiple independent specs targeting main concurrently and enforces requestKey idempotency', () => {
    const engine = new DagSchedulerEngine({ nowFn: () => 1_000_000 });
    const tpl = engine.registerTemplate('org-1', STANDARD_WORKFLOW);

    const runA = engine.createRun({
      orgId: 'org-1',
      projectId: 'proj-1',
      specId: 'spec-1',
      specChangeKey: '001-a',
      specBundleSha: 'a'.repeat(64),
      templateId: tpl.id,
      requestKey: 'req-a',
      targetRef: 'refs/heads/main',
      baseSha: '1'.repeat(40),
    });
    const runAReplay = engine.createRun({
      orgId: 'org-1',
      projectId: 'proj-1',
      specId: 'spec-1',
      specChangeKey: '001-a',
      specBundleSha: 'a'.repeat(64),
      templateId: tpl.id,
      requestKey: 'req-a',
      targetRef: 'refs/heads/main',
      baseSha: '1'.repeat(40),
    });
    expect(runAReplay.created).toBe(false);
    expect(runAReplay.run.id).toBe(runA.run.id);

    const runB = engine.createRun({
      orgId: 'org-1',
      projectId: 'proj-1',
      specId: 'spec-2',
      specChangeKey: '002-b',
      specBundleSha: 'b'.repeat(64),
      templateId: tpl.id,
      requestKey: 'req-b',
      targetRef: 'refs/heads/main',
      baseSha: '1'.repeat(40),
    });

    const claim1 = engine.claimNextTask({ workerId: 'worker-1' });
    const claim2 = engine.claimNextTask({ workerId: 'worker-2' });
    expect(new Set([claim1?.run.id, claim2?.run.id])).toEqual(new Set([runA.run.id, runB.run.id]));
    expect(claim1?.run.sourceRef).not.toBe(claim2?.run.sourceRef);
  });

  it('rejects stale worker completion after lease expiration and reaper reassignment (fencing)', () => {
    let now = 1_000_000;
    const engine = new DagSchedulerEngine({ nowFn: () => now });
    const tpl = engine.registerTemplate('org-1', STANDARD_WORKFLOW);
    engine.createRun({
      orgId: 'org-1',
      projectId: 'proj-1',
      specId: 'spec-1',
      specChangeKey: '001-a',
      specBundleSha: 'a'.repeat(64),
      templateId: tpl.id,
      requestKey: 'req-fence',
      targetRef: 'refs/heads/main',
      baseSha: '1'.repeat(40),
    });

    const claimA = engine.claimNextTask({ workerId: 'worker-A', leaseSeconds: 60 })!;
    expect(claimA.task.leaseEpoch).toBe(1);

    // Advance past 60s lease -> reaper re-queues -> worker-B claims at epoch 2
    now += 65_000;
    const reaped = engine.reapExpiredLeases();
    expect(reaped.reapedTaskIds).toEqual([claimA.task.id]);

    const claimB = engine.claimNextTask({ workerId: 'worker-B', leaseSeconds: 60 })!;
    expect(claimB.task.leaseEpoch).toBe(2);

    // Stale worker-A tries to complete epoch 1 -> MUST fail closed
    const staleComplete = engine.completeTask({
      orgId: 'org-1',
      runId: claimA.run.id,
      taskId: claimA.task.id,
      generation: claimA.task.generation,
      leaseEpoch: 1,
      leaseOwner: 'worker-A',
      status: 'succeeded',
      headSha: '2'.repeat(40),
    });
    expect(staleComplete).toEqual({ ok: false, reason: 'stale_lease_epoch' });

    // Active worker-B completes epoch 2 cleanly
    const validComplete = engine.completeTask({
      orgId: 'org-1',
      runId: claimB.run.id,
      taskId: claimB.task.id,
      generation: claimB.task.generation,
      leaseEpoch: 2,
      leaseOwner: 'worker-B',
      status: 'succeeded',
      headSha: '3'.repeat(40),
      diffSha: 'd'.repeat(64),
    });
    expect(validComplete.ok).toBe(true);
  });

  it('bumps generation on verification failure_loop and halts on repeated failure fingerprint', () => {
    const engine = new DagSchedulerEngine({ nowFn: () => 2_000_000 });
    const tpl = engine.registerTemplate('org-1', STANDARD_WORKFLOW);
    const { run } = engine.createRun({
      orgId: 'org-1',
      projectId: 'proj-1',
      specId: 'spec-1',
      specChangeKey: '001-loop',
      specBundleSha: 'a'.repeat(64),
      templateId: tpl.id,
      requestKey: 'req-loop',
      targetRef: 'refs/heads/main',
      baseSha: '1'.repeat(40),
    });

    const cImpl = engine.claimNextTask({ workerId: 'w1' })!;
    engine.completeTask({
      orgId: 'org-1',
      runId: run.id,
      taskId: cImpl.task.id,
      generation: 1,
      leaseEpoch: cImpl.task.leaseEpoch,
      leaseOwner: 'w1',
      status: 'succeeded',
      headSha: '2'.repeat(40),
      diffSha: 'e'.repeat(64),
    });

    const cVerify = engine.claimNextTask({ workerId: 'w1' })!;
    expect(cVerify.task.nodeKey).toBe('verify');
    const failed1 = engine.completeTask({
      orgId: 'org-1',
      runId: run.id,
      taskId: cVerify.task.id,
      generation: 1,
      leaseEpoch: cVerify.task.leaseEpoch,
      leaseOwner: 'w1',
      status: 'failed',
      failureCode: 'unit_test_failed',
      failureFingerprint: 'fp-1',
    });
    expect(failed1.ok && failed1.action).toBe('rework_loop');
    expect(run.generation).toBe(2);
    expect(run.reworkLeft).toBe(1);
    expect(run.headSha).toBeNull();

    // Generation 2 re-runs implement -> verify fails with IDENTICAL fingerprint -> circuit breaker trips
    const cImpl2 = engine.claimNextTask({ workerId: 'w1' })!;
    expect(cImpl2.task.generation).toBe(2);
    engine.completeTask({
      orgId: 'org-1',
      runId: run.id,
      taskId: cImpl2.task.id,
      generation: 2,
      leaseEpoch: cImpl2.task.leaseEpoch,
      leaseOwner: 'w1',
      status: 'succeeded',
      headSha: '3'.repeat(40),
      diffSha: 'f'.repeat(64),
    });
    const cVerify2 = engine.claimNextTask({ workerId: 'w1' })!;
    const failed2 = engine.completeTask({
      orgId: 'org-1',
      runId: run.id,
      taskId: cVerify2.task.id,
      generation: 2,
      leaseEpoch: cVerify2.task.leaseEpoch,
      leaseOwner: 'w1',
      status: 'failed',
      failureCode: 'unit_test_failed',
      failureFingerprint: 'fp-1',
    });
    expect(failed2.ok && failed2.action).toBe('failed:repeated_failure_fingerprint');
    expect(run.state).toBe('failed');
  });
});
