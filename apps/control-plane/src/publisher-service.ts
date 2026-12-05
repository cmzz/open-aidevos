import crypto from 'node:crypto';
import type {
  AttestationPayload,
  Attestor,
  EvidenceKind,
  GitForgeAdapter,
  PrState,
  RepoRef,
  SignatureEnvelope,
} from '@aidevos-open/contracts';
import type { PgOrchestrationRepository } from '@aidevos-open/db';
import {
  parseUnifiedDiff,
  verifyReleaseEligibility,
  type ObjectStore,
  type ParsedDiffFile,
} from '@aidevos-open/evidence';
import { buildPublishOperationKey } from '@aidevos-open/orchestration';

export interface StoredEvidenceRecord {
  id: string;
  orgId: string;
  runId: string;
  taskId: string;
  generation: number;
  leaseEpoch: number;
  kind: EvidenceKind;
  slot: string;
  headSha: string | null;
  diffSha: string | null;
  objectSha: string;
  objectUri: string;
  envelope?: SignatureEnvelope;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export interface StoredPullRequest {
  orgId: string;
  runId: string;
  generation: number;
  projectId: string;
  attestationId: string;
  operationKey: string;
  sourceRef: string;
  targetRef: string;
  baseSha: string;
  headSha: string;
  externalId: string | null;
  url: string | null;
  state: PrState;
  createdAt: string;
}

export interface AuditEventRecord {
  id: number;
  orgId: string;
  runId: string | null;
  eventKey: string;
  eventType: string;
  actorSubject: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export type PersistenceErrorReporter = (operation: string, error: unknown) => void;

export interface TrustedEvidenceAndPublisherOptions {
  objectStore?: ObjectStore;
  pgRepo?: PgOrchestrationRepository | null;
  onPersistenceError?: PersistenceErrorReporter;
  maxMemoryEntries?: number;
}

export class TrustedEvidenceAndPublisher {
  private readonly evidence: StoredEvidenceRecord[] = [];
  private readonly pullRequests = new Map<string, StoredPullRequest>();
  private readonly auditEvents: AuditEventRecord[] = [];
  private auditSeq = 0;
  private readonly deps: TrustedEvidenceAndPublisherOptions;
  private readonly onPersistenceError: PersistenceErrorReporter;
  private readonly maxMemoryEntries: number;

  constructor(private readonly attestor: Attestor, options: TrustedEvidenceAndPublisherOptions = {}) {
    if (
      options.pgRepo &&
      options.maxMemoryEntries !== undefined &&
      (!Number.isInteger(options.maxMemoryEntries) || options.maxMemoryEntries < 0)
    ) {
      throw new RangeError('maxMemoryEntries must be a non-negative integer');
    }
    this.deps = options;
    this.onPersistenceError = options.onPersistenceError ?? console.error;
    this.maxMemoryEntries = options.pgRepo
      ? options.maxMemoryEntries ?? 2000
      : Number.POSITIVE_INFINITY;
  }

  private reportPersistenceError(operation: string, error: unknown): void {
    this.onPersistenceError(operation, error);
  }

  private trimMemoryCaches(): void {
    if (!this.deps.pgRepo) return;
    if (this.evidence.length > this.maxMemoryEntries) {
      this.evidence.splice(0, this.evidence.length - this.maxMemoryEntries);
    }
    if (this.auditEvents.length > this.maxMemoryEntries) {
      this.auditEvents.splice(0, this.auditEvents.length - this.maxMemoryEntries);
    }
    while (this.pullRequests.size > this.maxMemoryEntries) {
      const oldestKey = this.pullRequests.keys().next().value;
      if (oldestKey === undefined) break;
      this.pullRequests.delete(oldestKey);
    }
  }

  private cachePullRequest(key: string, pullRequest: StoredPullRequest): void {
    this.pullRequests.delete(key);
    this.pullRequests.set(key, pullRequest);
    this.trimMemoryCaches();
  }

  recordEvidence(
    record: Omit<StoredEvidenceRecord, 'id' | 'createdAt'>,
    options: { skipPg?: boolean } = {},
  ): StoredEvidenceRecord {
    const saved: StoredEvidenceRecord = {
      ...record,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.evidence.push(saved);
    if (this.deps.pgRepo && !options.skipPg) {
      void this.deps.pgRepo
        .recordEvidence({
          id: saved.id,
          orgId: saved.orgId,
          runId: saved.runId,
          taskId: saved.taskId,
          generation: saved.generation,
          leaseEpoch: saved.leaseEpoch,
          kind: saved.kind,
          slot: saved.slot,
          headSha: saved.headSha,
          diffSha: saved.diffSha,
          objectSha: saved.objectSha,
          objectUri: saved.objectUri,
          envelope: saved.envelope ?? (saved.payload as unknown as SignatureEnvelope | null) ?? null,
        })
        .catch((error: unknown) => {
          this.reportPersistenceError('recordEvidence', error);
        });
    }
    this.trimMemoryCaches();
    return saved;
  }

  async recordEvidenceDurable(
    record: Omit<StoredEvidenceRecord, 'id' | 'createdAt' | 'objectSha' | 'objectUri'> & {
      objectSha?: string;
      objectUri?: string;
    },
  ): Promise<StoredEvidenceRecord> {
    let objectSha = record.objectSha;
    let objectUri = record.objectUri;
    if (this.deps.objectStore && (!objectUri || objectUri.startsWith('memory://'))) {
      const key = `evidence/${record.orgId}/${record.runId}/g${record.generation}/${record.kind}-${record.slot}-${Date.now()}.json`;
      const ref = await this.deps.objectStore.putJson(key, record.payload ?? {});
      objectSha = objectSha ?? ref.sha256;
      objectUri = ref.uri;
    }
    const serialized = JSON.stringify(record.payload ?? {});
    const finalSha = objectSha ?? crypto.createHash('sha256').update(serialized).digest('hex');
    const finalUri = objectUri ?? `memory://${record.kind}/${finalSha}`;

    const saved = this.recordEvidence(
      {
        ...record,
        objectSha: finalSha,
        objectUri: finalUri,
      },
      { skipPg: true },
    );
    if (this.deps.pgRepo) {
      await this.deps.pgRepo.recordEvidence({
        id: saved.id,
        orgId: saved.orgId,
        runId: saved.runId,
        taskId: saved.taskId,
        generation: saved.generation,
        leaseEpoch: saved.leaseEpoch,
        kind: saved.kind,
        slot: saved.slot,
        headSha: saved.headSha,
        diffSha: saved.diffSha,
        objectSha: saved.objectSha,
        objectUri: saved.objectUri,
        envelope: saved.envelope ?? (saved.payload as unknown as SignatureEnvelope | null) ?? null,
      });
    }
    return saved;
  }

  listEvidence(orgId: string, runId: string, generation?: number): StoredEvidenceRecord[] {
    return this.evidence.filter(
      (e) =>
        e.orgId === orgId &&
        e.runId === runId &&
        (generation === undefined || e.generation === generation),
    );
  }

  async listEvidenceDurable(orgId: string, runId: string, generation?: number): Promise<StoredEvidenceRecord[]> {
    if (!this.deps.pgRepo) return this.listEvidence(orgId, runId, generation);
    const rows = await this.deps.pgRepo.listEvidence(orgId, runId, generation);
    const hydrated: StoredEvidenceRecord[] = [];
    for (const r of rows) {
      let payload: Record<string, unknown> | undefined;
      if (this.deps.objectStore && !r.objectUri.startsWith('memory://') && r.objectUri.endsWith('.json')) {
        payload = await this.deps.objectStore
          .getJson<Record<string, unknown>>(r.objectUri)
          .catch(() => undefined);
      }
      if (!payload && r.kind !== 'attestation' && r.envelope && typeof r.envelope === 'object') {
        payload = r.envelope as unknown as Record<string, unknown>;
      }
      hydrated.push({
        id: r.id,
        orgId: r.orgId,
        runId: r.runId,
        taskId: r.taskId,
        generation: r.generation,
        leaseEpoch: r.leaseEpoch,
        kind: r.kind,
        slot: r.slot,
        headSha: r.headSha,
        diffSha: r.diffSha,
        objectSha: r.objectSha,
        objectUri: r.objectUri,
        envelope: r.kind === 'attestation' ? (r.envelope ?? undefined) : undefined,
        payload,
        createdAt: r.createdAt,
      });
    }
    return hydrated;
  }

  appendAudit(input: {
    orgId: string;
    runId?: string;
    eventKey?: string;
    eventType: string;
    actorSubject: string;
    payload?: Record<string, unknown>;
  }): AuditEventRecord {
    const key = input.eventKey ?? crypto.randomUUID();
    const existing = this.auditEvents.find((a) => a.orgId === input.orgId && a.eventKey === key);
    if (existing) return existing;
    this.auditSeq += 1;
    const evt: AuditEventRecord = {
      id: this.auditSeq,
      orgId: input.orgId,
      runId: input.runId ?? null,
      eventKey: key,
      eventType: input.eventType,
      actorSubject: input.actorSubject,
      payload: input.payload ?? {},
      createdAt: new Date().toISOString(),
    };
    this.auditEvents.push(evt);
    if (this.deps.pgRepo) {
      void this.deps.pgRepo
        .appendAuditEvent({
          orgId: input.orgId,
          runId: input.runId,
          eventKey: key,
          eventType: input.eventType,
          actorSubject: input.actorSubject,
          payload: input.payload,
        })
        .catch((error: unknown) => {
          this.reportPersistenceError('appendAudit', error);
        });
    }
    this.trimMemoryCaches();
    return evt;
  }

  listAuditEvents(orgId: string, runId?: string): AuditEventRecord[] {
    return this.auditEvents.filter(
      (a) => a.orgId === orgId && (runId === undefined || a.runId === runId),
    );
  }

  async listAuditEventsDurable(orgId: string, runId?: string): Promise<AuditEventRecord[]> {
    if (!this.deps.pgRepo) return this.listAuditEvents(orgId, runId);
    return this.deps.pgRepo.listAuditEvents(orgId, runId);
  }

  getPullRequest(orgId: string, runId: string, generation: number): StoredPullRequest | null {
    return this.pullRequests.get(`${orgId}:${runId}:g${generation}`) ?? null;
  }

  async getPullRequestDurable(orgId: string, runId: string, generation: number): Promise<StoredPullRequest | null> {
    if (!this.deps.pgRepo) return this.getPullRequest(orgId, runId, generation);
    if (typeof this.deps.pgRepo.getPullRequest !== 'function') {
      return this.getPullRequest(orgId, runId, generation);
    }
    return this.deps.pgRepo.getPullRequest(orgId, runId, generation);
  }

  listPullRequestsForRun(orgId: string, runId: string): StoredPullRequest[] {
    return [...this.pullRequests.values()].filter((p) => p.orgId === orgId && p.runId === runId);
  }

  async markPullRequestState(orgId: string, runId: string, generation: number, state: PrState): Promise<void> {
    const prKey = `${orgId}:${runId}:g${generation}`;
    const pr = this.pullRequests.get(prKey);
    if (pr) {
      pr.state = state;
      this.cachePullRequest(prKey, pr);
    }
    if (this.deps.pgRepo) {
      await this.deps.pgRepo.markPullRequestState(orgId, runId, generation, state).catch((error: unknown) => {
        this.reportPersistenceError('markPullRequestState', error);
      });
    }
  }

  async signAndStoreAttestation(input: {
    taskId: string;
    leaseEpoch: number;
    payload: AttestationPayload;
  }): Promise<{ record: StoredEvidenceRecord; envelope: SignatureEnvelope }> {
    const envelope = await this.attestor.sign(input.payload);
    const record = await this.recordEvidenceDurable({
      orgId: input.payload.orgId,
      runId: input.payload.runId,
      taskId: input.taskId,
      generation: input.payload.generation,
      leaseEpoch: input.leaseEpoch,
      kind: 'attestation',
      slot: `attestation-g${input.payload.generation}`,
      headSha: input.payload.headSha,
      diffSha: input.payload.diffSha,
      envelope,
      payload: input.payload as unknown as Record<string, unknown>,
    });
    return { record, envelope };
  }

  async publishIdempotently(input: {
    orgId: string;
    projectId: string;
    runId: string;
    generation: number;
    repo: RepoRef;
    sourceRef: string;
    targetRef: string;
    baseSha: string;
    expectedHeadSha: string;
    expectedDiffSha: string;
    requiredGateNodeKeys: readonly string[];
    requireHumanApproval: boolean;
    title: string;
    specChangeKey: string;
    sourceSha: string;
    candidateBundleUri: string;
    candidateBundleDigest: string;
    attestationRecord: StoredEvidenceRecord;
    attestationPayload: AttestationPayload;
    adapter: GitForgeAdapter;
    actorSubject: string;
    draft?: boolean;
  }): Promise<StoredPullRequest> {
    if (!input.attestationRecord.envelope) {
      throw new Error('Missing attestation signature envelope; fail-closed publish abort.');
    }

    const eligibility = await verifyReleaseEligibility({
      attestation: input.attestationPayload,
      envelope: input.attestationRecord.envelope,
      expectedGeneration: input.generation,
      expectedHeadSha: input.expectedHeadSha,
      expectedDiffSha: input.expectedDiffSha,
      requiredGateNodeKeys: input.requiredGateNodeKeys,
      requireHumanApproval: input.requireHumanApproval,
      attestor: this.attestor,
    });
    if (!eligibility.eligible) {
      this.appendAudit({
        orgId: input.orgId,
        runId: input.runId,
        eventType: 'publish_blocked',
        actorSubject: input.actorSubject,
        payload: { reason: eligibility.reason, generation: input.generation },
      });
      throw Object.assign(new Error(`Release gate blocked publish: ${eligibility.reason}`), {
        statusCode: 412,
        code: eligibility.reason,
      });
    }

    const prKey = `${input.orgId}:${input.runId}:g${input.generation}`;
    const operationKey = buildPublishOperationKey(input.orgId, input.runId, input.generation);

    let pr = (await this.getPullRequestDurable(input.orgId, input.runId, input.generation)) ?? undefined;
    if (!pr) {
      pr = {
        orgId: input.orgId,
        runId: input.runId,
        generation: input.generation,
        projectId: input.projectId,
        attestationId: input.attestationRecord.id,
        operationKey,
        sourceRef: input.sourceRef,
        targetRef: input.targetRef,
        baseSha: input.baseSha,
        headSha: input.expectedHeadSha,
        externalId: null,
        url: null,
        state: 'intent',
        createdAt: new Date().toISOString(),
      };
      this.cachePullRequest(prKey, pr);
      if (this.deps.pgRepo) {
        try {
          await this.deps.pgRepo.upsertPullRequestIntent(pr);
        } catch (error) {
          this.pullRequests.delete(prKey);
          this.reportPersistenceError('upsertPullRequestIntent', error);
          throw Object.assign(new Error('Unable to persist publish intent; publication aborted.'), {
            statusCode: 503,
            code: 'PUBLISH_INTENT_PERSISTENCE_FAILED',
            cause: error,
          });
        }
      }
    }

    if (pr.state === 'open' && pr.externalId) {
      return pr;
    }

    const credential = await input.adapter.grant(input.repo, 'push', 300);
    const currentRemoteSha = await input.adapter.readRef(input.repo, input.sourceRef);
    // Reject unexpected candidate ref drift (candidate ref is immutable per generation!)
    if (currentRemoteSha !== null && currentRemoteSha !== input.expectedHeadSha) {
      throw Object.assign(
        new Error(
          `Candidate ref ${input.sourceRef} drifted remotely (${currentRemoteSha} !== ${input.expectedHeadSha}); fail-closed abort.`,
        ),
        { statusCode: 409, code: 'CANDIDATE_REF_DRIFT' },
      );
    }
    if (currentRemoteSha !== input.expectedHeadSha) {
      await input.adapter.pushExact({
        repo: input.repo,
        ref: input.sourceRef,
        expected: currentRemoteSha,
        head: input.expectedHeadSha,
        candidate: {
          digest: input.candidateBundleDigest,
          uri: input.candidateBundleUri,
        },
        credential,
      });
    }

    pr.state = 'reconciling';
    this.cachePullRequest(prKey, pr);
    if (this.deps.pgRepo) {
      try {
        await this.deps.pgRepo.upsertPullRequestIntent(pr);
      } catch (error) {
        this.reportPersistenceError('upsertPullRequestIntent', error);
        throw Object.assign(new Error('Unable to persist publish reconciliation state.'), {
          statusCode: 503,
          code: 'PUBLISH_RECONCILIATION_PERSISTENCE_FAILED',
          cause: error,
        });
      }
    }

    const proofBody = [
      `## Proof of Verifiable Delivery (\`aidevos-open\`)`,
      `- **OpenSpec Change**: \`openspec/changes/${input.specChangeKey}/\` @ \`${input.sourceSha.slice(0, 12)}\``,
      `- **Verified Commit SHA**: \`${input.expectedHeadSha}\``,
      `- **Canonical Diff SHA-256**: \`${input.expectedDiffSha}\``,
      `- **Generation**: \`g${input.generation}\` · **Attestation Key**: \`${input.attestationRecord.envelope.keyId}\``,
      `- **Deterministic Gates**: ${input.attestationPayload.gateReports.map((g) => `\`${g.nodeKey}\` (exit=${g.exitCode})`).join(', ')}`,
    ].join('\n');

    const review = await input.adapter.upsertReview({
      operationKey,
      repo: input.repo,
      sourceRef: input.sourceRef,
      targetRef: input.targetRef,
      expectedHeadSha: input.expectedHeadSha,
      title: input.title,
      body: proofBody,
      draft: input.draft,
    });

    if (review.headSha !== input.expectedHeadSha) {
      throw new Error(
        `Remote review head SHA mismatch after upsert: expected ${input.expectedHeadSha}, got ${review.headSha}`,
      );
    }

    await input.adapter.writeCheck({
      repo: input.repo,
      headSha: input.expectedHeadSha,
      name: 'aidevos-open / attested-delivery',
      status: 'completed',
      conclusion: 'success',
      summary: `Attested diff_sha=${input.expectedDiffSha.slice(0, 16)} (g${input.generation})`,
    });

    pr.externalId = review.id;
    pr.url = review.url;
    pr.state = 'open';
    this.cachePullRequest(prKey, pr);
    if (this.deps.pgRepo) {
      try {
        await this.deps.pgRepo.upsertPullRequestIntent(pr);
      } catch (error) {
        pr.state = 'reconciling';
        this.cachePullRequest(prKey, pr);
        this.reportPersistenceError('upsertPullRequestIntent', error);
        throw Object.assign(new Error('Unable to persist published pull request; reconciliation required.'), {
          statusCode: 503,
          code: 'PUBLISH_FINALIZE_PERSISTENCE_FAILED',
          cause: error,
        });
      }
    }

    this.appendAudit({
      orgId: input.orgId,
      runId: input.runId,
      eventKey: `published:${operationKey}`,
      eventType: 'pull_request_published',
      actorSubject: input.actorSubject,
      payload: {
        externalId: pr.externalId,
        url: pr.url,
        headSha: pr.headSha,
        diffSha: input.expectedDiffSha,
        generation: pr.generation,
      },
    });

    return pr;
  }

  buildEvidenceView(orgId: string, runId: string, generation: number): {
    evidence: StoredEvidenceRecord[];
    parsedDiff: ParsedDiffFile[];
    pullRequest: StoredPullRequest | null;
  } {
    const records = this.listEvidence(orgId, runId, generation);
    const candidate = records.find((r) => r.kind === 'candidate');
    const unified =
      typeof candidate?.payload?.unifiedDiff === 'string' ? candidate.payload.unifiedDiff : '';
    return {
      evidence: records,
      parsedDiff: unified ? parseUnifiedDiff(unified) : [],
      pullRequest: this.getPullRequest(orgId, runId, generation),
    };
  }

  async buildEvidenceViewDurable(orgId: string, runId: string, generation: number): Promise<{
    evidence: StoredEvidenceRecord[];
    parsedDiff: ParsedDiffFile[];
    pullRequest: StoredPullRequest | null;
  }> {
    const records = await this.listEvidenceDurable(orgId, runId, generation);
    const candidate = records.find((r) => r.kind === 'candidate');
    const unified =
      typeof candidate?.payload?.unifiedDiff === 'string' ? candidate.payload.unifiedDiff : '';
    return {
      evidence: records,
      parsedDiff: unified ? parseUnifiedDiff(unified) : [],
      pullRequest: await this.getPullRequestDurable(orgId, runId, generation),
    };
  }
}
