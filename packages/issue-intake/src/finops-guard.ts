export type TriageCapacityGuardReason =
  | 'allowed'
  | 'daily_triage_run_cap_exhausted'
  | 'tier1_triage_token_cap_exhausted'
  | 'tier2_spec_token_cap_exhausted'
  | 'pre_fanout_rate_limit_exceeded'
  | 'invalid_capacity_input';

export interface TriageCapacityGuardResult {
  allowed: boolean;
  reason: TriageCapacityGuardReason;
  retryAfterSeconds?: number;
}

export interface TriageCapacityGuardInput {
  dailyTriageRunCap: number;
  tier1TriageTokenCap: number;
  tier2SpecTokenCap: number;
  maxRequestsPerMinute: number;
  dailyTriageRuns?: number;
  triageRunsToday?: number;
  tier1TriageTokens?: number;
  tier1TriageTokensUsed?: number;
  tier1TokensUsed?: number;
  tier2SpecTokens?: number;
  tier2SpecTokensUsed?: number;
  tier2TokensUsed?: number;
  requestTimestamps?: readonly number[];
  recentRequestTimestamps?: readonly number[];
  now?: number;
}

const RATE_WINDOW_MILLISECONDS = 60_000;

function invalidInput(): TriageCapacityGuardResult {
  return {
    allowed: false,
    reason: 'invalid_capacity_input',
  };
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function resolveUsage(
  ...values: readonly (number | undefined)[]
): number | undefined {
  return values.find((value) => value !== undefined);
}

function resolveTimestamps(
  input: TriageCapacityGuardInput,
): readonly number[] | undefined {
  return input.requestTimestamps ?? input.recentRequestTimestamps;
}

function rateLimitResult(
  retryAfterSeconds: number,
): TriageCapacityGuardResult {
  return {
    allowed: false,
    reason: 'pre_fanout_rate_limit_exceeded',
    retryAfterSeconds,
  };
}

export function evaluateTriageCapacityGuard(
  input: TriageCapacityGuardInput,
): TriageCapacityGuardResult {
  const dailyTriageRuns = resolveUsage(
    input.dailyTriageRuns,
    input.triageRunsToday,
  );
  const tier1TriageTokens = resolveUsage(
    input.tier1TriageTokens,
    input.tier1TriageTokensUsed,
    input.tier1TokensUsed,
  );
  const tier2SpecTokens = resolveUsage(
    input.tier2SpecTokens,
    input.tier2SpecTokensUsed,
    input.tier2TokensUsed,
  );
  const requestTimestamps = resolveTimestamps(input);
  const now = input.now ?? Date.now();

  if (
    !isPositiveInteger(input.dailyTriageRunCap) ||
    !isPositiveInteger(input.tier1TriageTokenCap) ||
    !isPositiveInteger(input.tier2SpecTokenCap) ||
    !isPositiveInteger(input.maxRequestsPerMinute) ||
    !isNonNegativeInteger(dailyTriageRuns) ||
    !isNonNegativeInteger(tier1TriageTokens) ||
    !isNonNegativeInteger(tier2SpecTokens) ||
    !Array.isArray(requestTimestamps) ||
    !Number.isFinite(now) ||
    now < 0 ||
    requestTimestamps.some(
      (timestamp) => !Number.isFinite(timestamp) || timestamp < 0 || timestamp > now,
    )
  ) {
    return invalidInput();
  }

  if (dailyTriageRuns >= input.dailyTriageRunCap) {
    return {
      allowed: false,
      reason: 'daily_triage_run_cap_exhausted',
    };
  }
  if (tier1TriageTokens >= input.tier1TriageTokenCap) {
    return {
      allowed: false,
      reason: 'tier1_triage_token_cap_exhausted',
    };
  }
  if (tier2SpecTokens >= input.tier2SpecTokenCap) {
    return {
      allowed: false,
      reason: 'tier2_spec_token_cap_exhausted',
    };
  }

  const windowStart = now - RATE_WINDOW_MILLISECONDS;
  const recentTimestamps = requestTimestamps
    .filter((timestamp) => timestamp >= windowStart)
    .sort((left, right) => left - right);
  if (recentTimestamps.length >= input.maxRequestsPerMinute) {
    const oldestTimestamp = recentTimestamps[0] ?? now;
    return rateLimitResult(
      Math.max(1, Math.ceil((oldestTimestamp + RATE_WINDOW_MILLISECONDS - now) / 1_000)),
    );
  }

  return {
    allowed: true,
    reason: 'allowed',
  };
}
