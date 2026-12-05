import crypto from 'node:crypto';
import path from 'node:path';
import type { ObjectStore } from '@aidevos-open/evidence';

export type RunLogEntry = Record<string, unknown>;

export interface TraceContext {
  traceparent: string;
  traceId: string;
  spanId: string;
}

export interface PersistentRunLogStoreOptions {
  maxEntries?: number;
  maxBytes?: number;
  maxCachedRuns?: number;
  resolveObjectUri?: (key: string) => string;
}

interface CachedRunLogs {
  entries: RunLogEntry[];
  bytes: number;
}

const DEFAULT_MAX_ENTRIES = 200;
const DEFAULT_MAX_BYTES = 64 * 1024;
const DEFAULT_MAX_CACHED_RUNS = 500;

function logKey(orgId: string, runId: string): string {
  if (!orgId || !runId || orgId.includes('/') || runId.includes('/') || orgId.includes('..') || runId.includes('..')) {
    throw new Error('Run log identifiers must be non-empty path-safe values');
  }
  return `logs/${orgId}/${runId}.json`;
}

function cacheKey(orgId: string, runId: string): string {
  return JSON.stringify([orgId, runId]);
}

function entryBytes(entry: RunLogEntry): number {
  return Buffer.byteLength(JSON.stringify(entry), 'utf8');
}

function isMissingObjectError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes('Object not found') ||
    message.includes('S3 GET failed (404)') ||
    message.includes('NoSuchKey')
  );
}

function isUnsupportedKeyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    message.includes('cannot read non-file URI') ||
    message.includes('bucket mismatch') ||
    message.includes('path escape blocked')
  );
}

function inferObjectUri(objectStore: ObjectStore, key: string): string | null {
  const store = objectStore as unknown as {
    root?: unknown;
    config?: { bucket?: unknown };
  };
  if (objectStore.kind === 'filesystem' && typeof store.root === 'string') {
    return `file://${path.resolve(store.root, key)}`;
  }
  if (objectStore.kind === 's3' && typeof store.config?.bucket === 'string') {
    return `s3://${store.config.bucket}/${key}`;
  }
  return null;
}

export class PersistentRunLogStore {
  private readonly objectStore: ObjectStore;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxCachedRuns: number;
  private readonly resolveObjectUri?: (key: string) => string;
  private readonly cache = new Map<string, CachedRunLogs>();
  private readonly objectUris = new Map<string, string>();
  private readonly pendingWrites = new Map<string, Promise<void>>();

  constructor(objectStore: ObjectStore, options: PersistentRunLogStoreOptions = {}) {
    this.objectStore = objectStore;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.maxCachedRuns = options.maxCachedRuns ?? DEFAULT_MAX_CACHED_RUNS;
    this.resolveObjectUri = options.resolveObjectUri;
    if (this.maxEntries < 1 || this.maxBytes < 1 || this.maxCachedRuns < 1) {
      throw new RangeError('PersistentRunLogStore limits must be positive');
    }
  }

  async append(
    orgId: string,
    runId: string,
    entryOrEntries: RunLogEntry | RunLogEntry[],
  ): Promise<RunLogEntry[]> {
    const entries = Array.isArray(entryOrEntries) ? entryOrEntries : [entryOrEntries];
    const key = cacheKey(orgId, runId);
    const previous = this.pendingWrites.get(key) ?? Promise.resolve();
    const write = previous.then(async () => {
      await this.appendEntries(orgId, runId, entries);
    });
    this.pendingWrites.set(key, write);
    try {
      await write;
    } finally {
      if (this.pendingWrites.get(key) === write) {
        this.pendingWrites.delete(key);
      }
    }
    return this.getEntries(orgId, runId);
  }

  async get(orgId: string, runId: string): Promise<RunLogEntry[]> {
    return this.getEntries(orgId, runId);
  }

  async getEntries(orgId: string, runId: string): Promise<RunLogEntry[]> {
    const key = cacheKey(orgId, runId);
    const cached = this.cache.get(key);
    if (cached) {
      this.cache.delete(key);
      this.cache.set(key, cached);
      return cached.entries.map((entry) => ({ ...entry }));
    }
    const persisted = await this.readPersisted(orgId, runId);
    const bounded = this.boundEntries(persisted);
    if (bounded.entries.length > 0) {
      this.cache.set(key, bounded);
      this.evictCache();
    }
    return bounded.entries.map((entry) => ({ ...entry }));
  }

  async clear(): Promise<void> {
    this.cache.clear();
    this.objectUris.clear();
    this.pendingWrites.clear();
  }

  private async appendEntries(
    orgId: string,
    runId: string,
    incoming: RunLogEntry[],
  ): Promise<void> {
    const key = cacheKey(orgId, runId);
    const current = this.cache.get(key) ?? this.boundEntries(await this.readPersisted(orgId, runId));
    const entries = [...current.entries, ...incoming.map((entry) => ({ ...entry }))];
    const bounded = this.boundEntries(entries);
    this.cache.set(key, bounded);
    this.evictCache();
    const objectKey = logKey(orgId, runId);
    const ref = await this.objectStore.putJson(objectKey, bounded.entries);
    this.objectUris.set(key, ref.uri);
  }

  private boundEntries(entries: RunLogEntry[]): CachedRunLogs {
    const bounded: RunLogEntry[] = [];
    let bytes = 0;
    for (const entry of entries) {
      const size = entryBytes(entry);
      if (size > this.maxBytes) {
        continue;
      }
      bounded.push(entry);
      bytes += size;
      while (bounded.length > this.maxEntries || bytes > this.maxBytes) {
        const removed = bounded.shift();
        if (!removed) break;
        bytes -= entryBytes(removed);
      }
    }
    return { entries: bounded, bytes };
  }

  private evictCache(): void {
    while (this.cache.size > this.maxCachedRuns) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private async readPersisted(orgId: string, runId: string): Promise<RunLogEntry[]> {
    const key = cacheKey(orgId, runId);
    const objectKey = logKey(orgId, runId);
    const store = this.objectStore as ObjectStore & {
      getJsonByKey?: <T>(key: string) => Promise<T>;
    };
    const candidates: string[] = [];
    if (store.getJsonByKey) {
      try {
        return await this.readEntryArray(await store.getJsonByKey<unknown>(objectKey));
      } catch (error) {
        if (!isMissingObjectError(error) && !isUnsupportedKeyError(error)) throw error;
      }
    }
    candidates.push(objectKey);
    const rememberedUri = this.objectUris.get(key);
    if (rememberedUri) candidates.push(rememberedUri);
    const resolvedUri = this.resolveObjectUri?.(objectKey);
    if (resolvedUri) candidates.push(resolvedUri);
    const inferredUri = inferObjectUri(this.objectStore, objectKey);
    if (inferredUri) candidates.push(inferredUri);

    for (const candidate of candidates) {
      try {
        return this.readEntryArray(await this.objectStore.getJson<unknown>(candidate));
      } catch (error) {
        if (!isMissingObjectError(error) && !isUnsupportedKeyError(error)) throw error;
      }
    }
    return [];
  }

  private readEntryArray(payload: unknown): RunLogEntry[] {
    if (!Array.isArray(payload)) {
      throw new Error('Persisted run logs must be a JSON array');
    }
    return payload.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error('Persisted run log entries must be JSON objects');
      }
      return { ...(entry as RunLogEntry) };
    });
  }
}

export function resolveTraceContext(
  traceparent?: string | string[] | undefined,
): TraceContext {
  const raw = Array.isArray(traceparent) ? traceparent[0] : traceparent;
  const match = raw?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i);
  if (match && match[1] !== '0'.repeat(32) && match[2] !== '0'.repeat(16)) {
    return {
      traceparent: raw as string,
      traceId: match[1] as string,
      spanId: match[2] as string,
    };
  }
  const traceId = crypto.randomBytes(16).toString('hex');
  const spanId = crypto.randomBytes(8).toString('hex');
  return {
    traceparent: `00-${traceId}-${spanId}-01`,
    traceId,
    spanId,
  };
}

export class TokenBudgetTracker {
  private readonly usage = new Map<string, { day: string; tokens: number }>();
  private readonly now: () => Date;

  constructor(now: () => Date = () => new Date()) {
    this.now = now;
  }

  recordUsage(orgId: string, tokens: number): void {
    if (!Number.isSafeInteger(tokens) || tokens < 0) {
      throw new RangeError('Token usage must be a non-negative safe integer');
    }
    const day = this.utcDay();
    const current = this.usage.get(orgId);
    const normalized = current?.day === day ? current.tokens : 0;
    this.usage.set(orgId, { day, tokens: normalized + tokens });
  }

  getDailyUsage(orgId: string): number {
    const current = this.usage.get(orgId);
    return current?.day === this.utcDay() ? current.tokens : 0;
  }

  checkBudget(orgId: string, dailyTokenBudget?: number | null): boolean {
    if (dailyTokenBudget === undefined || dailyTokenBudget === null) {
      return true;
    }
    if (!Number.isSafeInteger(dailyTokenBudget) || dailyTokenBudget < 0) {
      throw new RangeError('dailyTokenBudget must be a non-negative safe integer');
    }
    return this.getDailyUsage(orgId) < dailyTokenBudget;
  }

  private utcDay(): string {
    return this.now().toISOString().slice(0, 10);
  }
}

export interface ControlPlaneMetricsSnapshot {
  runsDispatched: number;
  prsPublished: number;
  webhooksReceived: number;
  workerClaims: number;
  leaseReaps: number;
  tokenBudgetRejections: number;
}

export class ControlPlaneMetrics {
  private readonly counters: ControlPlaneMetricsSnapshot = {
    runsDispatched: 0,
    prsPublished: 0,
    webhooksReceived: 0,
    workerClaims: 0,
    leaseReaps: 0,
    tokenBudgetRejections: 0,
  };
  private readonly httpRequests = new Map<string, { method: string; statusClass: string; count: number; durationMs: number }>();
  private readonly tokensConsumed = new Map<string, number>();

  incrementRunsDispatched(count = 1): void {
    this.counters.runsDispatched += count;
  }

  incrementPrsPublished(count = 1): void {
    this.counters.prsPublished += count;
  }

  incrementWebhooksReceived(count = 1): void {
    this.counters.webhooksReceived += count;
  }

  incrementWorkerClaims(count = 1): void {
    this.counters.workerClaims += count;
  }

  incrementLeaseReaps(count = 1): void {
    this.counters.leaseReaps += count;
  }

  incrementTokenBudgetRejections(count = 1): void {
    this.counters.tokenBudgetRejections += count;
  }

  recordHttpRequest(method: string, status: number, durationMs: number): void {
    const normalizedMethod = method.toUpperCase();
    const statusClass = status >= 100 && status < 600 ? `${Math.floor(status / 100)}xx` : 'unknown';
    const key = JSON.stringify([normalizedMethod, statusClass]);
    const current = this.httpRequests.get(key) ?? {
      method: normalizedMethod,
      statusClass,
      count: 0,
      durationMs: 0,
    };
    current.count += 1;
    current.durationMs += Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
    this.httpRequests.set(key, current);
  }

  recordTokenUsage(orgId: string, tokens: number): void {
    if (!Number.isSafeInteger(tokens) || tokens < 0) {
      throw new RangeError('Token usage must be a non-negative safe integer');
    }
    this.tokensConsumed.set(orgId, (this.tokensConsumed.get(orgId) ?? 0) + tokens);
  }

  snapshot(): ControlPlaneMetricsSnapshot {
    return { ...this.counters };
  }

  formatPrometheus(): string {
    const lines = [
      '# HELP aidevos_runs_dispatched_total Total delivery runs dispatched',
      '# TYPE aidevos_runs_dispatched_total counter',
      `aidevos_runs_dispatched_total ${this.counters.runsDispatched}`,
      '# HELP aidevos_prs_published_total Total verified PRs/MRs published',
      '# TYPE aidevos_prs_published_total counter',
      `aidevos_prs_published_total ${this.counters.prsPublished}`,
      '# HELP aidevos_webhooks_received_total Total verified Forge webhooks processed',
      '# TYPE aidevos_webhooks_received_total counter',
      `aidevos_webhooks_received_total ${this.counters.webhooksReceived}`,
      '# HELP aidevos_worker_claims_total Total worker task claims',
      '# TYPE aidevos_worker_claims_total counter',
      `aidevos_worker_claims_total ${this.counters.workerClaims}`,
      '# HELP aidevos_lease_reaps_total Total expired task leases reaped',
      '# TYPE aidevos_lease_reaps_total counter',
      `aidevos_lease_reaps_total ${this.counters.leaseReaps}`,
      '# HELP aidevos_http_requests_total Total HTTP requests by method and status class',
      '# TYPE aidevos_http_requests_total counter',
    ];
    for (const value of this.httpRequests.values()) {
      const labels = `{method="${escapeLabel(value.method)}",status_class="${escapeLabel(value.statusClass)}"}`;
      lines.push(`aidevos_http_requests_total${labels} ${value.count}`);
    }
    lines.push(
      '# HELP aidevos_http_request_duration_ms_sum Total HTTP request duration in milliseconds',
      '# TYPE aidevos_http_request_duration_ms_sum counter',
    );
    for (const value of this.httpRequests.values()) {
      const labels = `{method="${escapeLabel(value.method)}",status_class="${escapeLabel(value.statusClass)}"}`;
      lines.push(`aidevos_http_request_duration_ms_sum${labels} ${value.durationMs}`);
    }
    lines.push(
      '# HELP aidevos_http_request_duration_ms_count Total HTTP requests measured for duration',
      '# TYPE aidevos_http_request_duration_ms_count counter',
    );
    for (const value of this.httpRequests.values()) {
      const labels = `{method="${escapeLabel(value.method)}",status_class="${escapeLabel(value.statusClass)}"}`;
      lines.push(`aidevos_http_request_duration_ms_count${labels} ${value.count}`);
    }
    lines.push(
      '# HELP aidevos_tokens_consumed_total Total engineering token capacity consumed by organization',
      '# TYPE aidevos_tokens_consumed_total counter',
    );
    for (const [orgId, tokens] of this.tokensConsumed) {
      lines.push(`aidevos_tokens_consumed_total{org_id="${escapeLabel(orgId)}"} ${tokens}`);
    }
    lines.push(
      '# HELP aidevos_token_budget_rejections_total Total dispatches rejected by engineering token budget',
      '# TYPE aidevos_token_budget_rejections_total counter',
      `aidevos_token_budget_rejections_total ${this.counters.tokenBudgetRejections}`,
    );
    return `${lines.join('\n')}\n`;
  }

  renderPrometheus(): string {
    return this.formatPrometheus();
  }
}

function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}
