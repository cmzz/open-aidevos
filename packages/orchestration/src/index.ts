import crypto from 'node:crypto';
import type { FailureClass } from '@aidevos-open/contracts';

export const DEFAULT_LEASE_SECONDS = 60;
export const DEFAULT_HEARTBEAT_SECONDS = 15;
export const DEFAULT_INFRA_MAX_ATTEMPTS = 3;

export function buildCandidateBranchRef(orgSlug: string, runId: string, generation: number): string {
  const safeOrg = orgSlug.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  const shortRun = runId.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 12);
  return `refs/heads/ai-delivery/${safeOrg}/${shortRun}/g${generation}`;
}

export function buildPublishOperationKey(orgId: string, runId: string, generation: number): string {
  return crypto
    .createHash('sha256')
    .update(`publish:${orgId}:${runId}:g${generation}`)
    .digest('hex');
}

export interface LeaseSnapshot {
  orgId: string;
  runId: string;
  taskId: string;
  generation: number;
  leaseEpoch: number;
  leaseOwner: string | null;
  leaseUntilMs: number | null;
  state: string;
}

export interface LeaseClaimAttempt {
  orgId: string;
  runId: string;
  taskId: string;
  generation: number;
  leaseEpoch: number;
  leaseOwner: string;
  nowMs: number;
}

export function verifyLeaseFencing(
  current: LeaseSnapshot,
  incoming: LeaseClaimAttempt,
): { ok: true } | { ok: false; reason: string } {
  if (current.state !== 'leased' && current.state !== 'running') {
    return { ok: false, reason: `task_not_active:${current.state}` };
  }
  if (
    current.orgId !== incoming.orgId ||
    current.runId !== incoming.runId ||
    current.taskId !== incoming.taskId
  ) {
    return { ok: false, reason: 'identity_mismatch' };
  }
  if (current.generation !== incoming.generation) {
    return { ok: false, reason: 'stale_generation' };
  }
  if (current.leaseEpoch !== incoming.leaseEpoch) {
    return { ok: false, reason: 'stale_lease_epoch' };
  }
  if (current.leaseOwner !== incoming.leaseOwner) {
    return { ok: false, reason: 'lease_owner_mismatch' };
  }
  if (current.leaseUntilMs === null || incoming.nowMs > current.leaseUntilMs) {
    return { ok: false, reason: 'lease_expired' };
  }
  return { ok: true };
}

export function classifyFailureCode(code: string): FailureClass {
  const normalized = code.toLowerCase();
  if (
    normalized.includes('timeout') ||
    normalized.includes('429') ||
    normalized.includes('503') ||
    normalized.includes('502') ||
    normalized.includes('sandbox_start') ||
    normalized.includes('network_transient')
  ) {
    return 'infra_retryable';
  }
  if (
    normalized.includes('approval') ||
    normalized.includes('permission_required') ||
    normalized.includes('human_gate')
  ) {
    return 'approval_required';
  }
  if (
    normalized.includes('policy') ||
    normalized.includes('tamper') ||
    normalized.includes('signature') ||
    normalized.includes('quota') ||
    normalized.includes('immutable_path')
  ) {
    return 'policy_denied';
  }
  return 'verification_failed';
}

export function decideNextTransition(input: {
  failureClass: FailureClass;
  attemptNo: number;
  maxAttempts: number;
  edgeLoopsUsed: number;
  edgeMaxLoops: number;
  runReworkLeft: number;
  repeatedFingerprint: boolean;
}):
  | { action: 'retry_infra'; backoffMs: number }
  | { action: 'rework_loop'; nextGenerationDelta: 1 }
  | { action: 'block_for_approval' }
  | { action: 'fail_run'; reason: string } {
  if (input.failureClass === 'approval_required') {
    return { action: 'block_for_approval' };
  }
  if (input.failureClass === 'policy_denied') {
    return { action: 'fail_run', reason: 'policy_denied' };
  }
  if (input.failureClass === 'infra_retryable') {
    if (input.attemptNo < input.maxAttempts) {
      const backoffMs = Math.min(30_000, 1_000 * 2 ** input.attemptNo);
      return { action: 'retry_infra', backoffMs };
    }
    return { action: 'fail_run', reason: 'infra_attempts_exhausted' };
  }

  // verification_failed -> bounded failure_loop with duplicate fingerprint circuit-breaker
  if (input.repeatedFingerprint) {
    return { action: 'fail_run', reason: 'repeated_failure_fingerprint' };
  }
  if (input.edgeLoopsUsed < input.edgeMaxLoops && input.runReworkLeft > 0) {
    return { action: 'rework_loop', nextGenerationDelta: 1 };
  }
  return { action: 'fail_run', reason: 'rework_budget_exhausted' };
}

export function sortResourceLocksDeterministically(locks: readonly string[]): string[] {
  return [...new Set(locks)].sort((a, b) => a.localeCompare(b));
}

export * from './scheduler.js';
export * from './batch-waves.js';
export * from './product-topology.js';


