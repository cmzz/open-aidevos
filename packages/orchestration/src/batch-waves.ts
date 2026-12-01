import { detectBatchPathOverlaps, type OpenSpecInput } from '@aidevos-open/openspec';
import { buildCandidateBranchRef } from './index.js';

export interface ExecutionWave {
  waveIndex: number;
  changeKeys: string[];
}

export interface BatchWavePlan {
  waves: ExecutionWave[];
  conflictCount: number;
}

/**
 * Partitions many OpenSpecs into minimal sequential waves using greedy conflict-graph coloring.
 * Specs with disjoint targetPaths execute concurrently in the same wave; overlapping specs serialize.
 */
export function planBatchExecutionWaves(specs: readonly OpenSpecInput[]): BatchWavePlan {
  const conflicts = detectBatchPathOverlaps(specs);
  const neighbors = new Map<string, Set<string>>();
  for (const s of specs) {
    neighbors.set(s.changeKey, new Set());
  }
  for (const c of conflicts) {
    neighbors.get(c.specA)?.add(c.specB);
    neighbors.get(c.specB)?.add(c.specA);
  }

  const waveBuckets: string[][] = [];
  for (const s of specs) {
    const blockedPeers = neighbors.get(s.changeKey) ?? new Set();
    let assigned = false;
    for (const bucket of waveBuckets) {
      const hasConflict = bucket.some((existingKey) => blockedPeers.has(existingKey));
      if (!hasConflict) {
        bucket.push(s.changeKey);
        assigned = true;
        break;
      }
    }
    if (!assigned) {
      waveBuckets.push([s.changeKey]);
    }
  }

  return {
    waves: waveBuckets.map((changeKeys, idx) => ({ waveIndex: idx + 1, changeKeys })),
    conflictCount: conflicts.length,
  };
}

export function planBoundedRebaseGeneration(input: {
  orgSlug: string;
  runId: string;
  currentGeneration: number;
  rebasesUsed: number;
  maxRebases?: number;
  newBaseSha: string;
}):
  | {
      allowed: true;
      nextGeneration: number;
      nextSourceRef: string;
      nextBaseSha: string;
      supersedeOldPrState: 'stale';
      requiresReverification: true;
      requiresReapproval: true;
    }
  | { allowed: false; reason: 'rebase_budget_exhausted' } {
  const limit = input.maxRebases ?? 1;
  if (input.rebasesUsed >= limit) {
    return { allowed: false, reason: 'rebase_budget_exhausted' };
  }
  const nextGeneration = input.currentGeneration + 1;
  return {
    allowed: true,
    nextGeneration,
    nextSourceRef: buildCandidateBranchRef(input.orgSlug, input.runId, nextGeneration),
    nextBaseSha: input.newBaseSha,
    supersedeOldPrState: 'stale',
    requiresReverification: true,
    requiresReapproval: true,
  };
}

export function buildOpenSpecArchivePath(changeKey: string, mergedAt = new Date()): string {
  const yyyy = mergedAt.getUTCFullYear();
  const mm = String(mergedAt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(mergedAt.getUTCDate()).padStart(2, '0');
  return `openspec/changes/archive/${yyyy}-${mm}-${dd}-${changeKey}`;
}
