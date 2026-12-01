import { describe, expect, it } from 'vitest';
import {
  buildCandidateBranchRef,
  buildPublishOperationKey,
  classifyFailureCode,
  decideNextTransition,
  verifyLeaseFencing,
} from './index.js';

describe('@aidevos-open/orchestration', () => {
  it('enforces strict lease fencing across generation, epoch, owner, and DB clock', () => {
    const active = {
      orgId: 'org-1',
      runId: 'run-1',
      taskId: 'task-1',
      generation: 2,
      leaseEpoch: 4,
      leaseOwner: 'worker-a',
      leaseUntilMs: 10_000,
      state: 'running',
    };

    expect(
      verifyLeaseFencing(active, {
        orgId: 'org-1',
        runId: 'run-1',
        taskId: 'task-1',
        generation: 2,
        leaseEpoch: 4,
        leaseOwner: 'worker-a',
        nowMs: 9_000,
      }),
    ).toEqual({ ok: true });

    expect(
      verifyLeaseFencing(active, {
        orgId: 'org-1',
        runId: 'run-1',
        taskId: 'task-1',
        generation: 2,
        leaseEpoch: 3,
        leaseOwner: 'worker-a',
        nowMs: 9_000,
      }),
    ).toEqual({ ok: false, reason: 'stale_lease_epoch' });

    expect(
      verifyLeaseFencing(active, {
        orgId: 'org-1',
        runId: 'run-1',
        taskId: 'task-1',
        generation: 2,
        leaseEpoch: 4,
        leaseOwner: 'worker-a',
        nowMs: 12_000,
      }),
    ).toEqual({ ok: false, reason: 'lease_expired' });
  });

  it('separates infra retries from bounded rework loops and halts on repeated failure fingerprint', () => {
    expect(classifyFailureCode('gateway_429_rate_limit')).toBe('infra_retryable');
    expect(classifyFailureCode('immutable_path_tamper')).toBe('policy_denied');

    expect(
      decideNextTransition({
        failureClass: 'verification_failed',
        attemptNo: 1,
        maxAttempts: 3,
        edgeLoopsUsed: 0,
        edgeMaxLoops: 2,
        runReworkLeft: 2,
        repeatedFingerprint: false,
      }),
    ).toEqual({ action: 'rework_loop', nextGenerationDelta: 1 });

    expect(
      decideNextTransition({
        failureClass: 'verification_failed',
        attemptNo: 1,
        maxAttempts: 3,
        edgeLoopsUsed: 0,
        edgeMaxLoops: 2,
        runReworkLeft: 2,
        repeatedFingerprint: true,
      }),
    ).toEqual({ action: 'fail_run', reason: 'repeated_failure_fingerprint' });
  });

  it('generates isolated per-generation candidate refs and deterministic publish operation keys', () => {
    const ref = buildCandidateBranchRef('Acme Core', '8a12f9b3-4411-9988', 2);
    expect(ref).toBe('refs/heads/ai-delivery/acme-core/8a12f9b3-441/g2');
    const key1 = buildPublishOperationKey('org-1', 'run-1', 2);
    const key2 = buildPublishOperationKey('org-1', 'run-1', 2);
    expect(key1).toBe(key2);
    expect(key1).toMatch(/^[0-9a-f]{64}$/);
  });
});
