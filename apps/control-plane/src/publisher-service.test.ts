import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AttestationPayload, GitForgeAdapter, ReviewIntent, ReviewResult } from '@aidevos-open/contracts';
import { computeCanonicalDiffSha, HmacKeyringAttestor } from '@aidevos-open/evidence';
import { buildControlPlaneApp } from './app.js';
import {
  TrustedEvidenceAndPublisher,
  type StoredEvidenceRecord,
  type TrustedEvidenceAndPublisherOptions,
} from './publisher-service.js';

type TestPgRepository = NonNullable<TrustedEvidenceAndPublisherOptions['pgRepo']>;

function createPgRepository(methods: Record<string, unknown>): TestPgRepository {
  return methods as unknown as TestPgRepository;
}

function createEvidenceRecord(generation: number): Omit<StoredEvidenceRecord, 'id' | 'createdAt'> {
  return {
    orgId: 'org-1',
    runId: 'run-cache',
    taskId: 'task-1',
    generation,
    leaseEpoch: 1,
    kind: 'approval',
    slot: `approval-g${generation}`,
    headSha: null,
    diffSha: null,
    objectSha: generation.toString(16).padStart(64, '0'),
    objectUri: `memory://approval/${generation}`,
    payload: { generation },
  };
}

describe('004 TrustedEvidenceAndPublisher fault-injection gates', () => {
  function createMockForge(options: { dropAfterCreateOnce?: boolean } = {}) {
    let remoteHead: string | null = null;
    let createCalls = 0;
    let droppedOnce = false;
    let createdReview: ReviewResult | null = null;

    const adapter: GitForgeAdapter = {
      kind: 'gitlab',
      async capabilities() {
        return {
          supportsMergeQueue: true,
          supportsExactShaCheck: true,
          supportsDraftReviews: true,
          reviewTerm: 'MR',
        };
      },
      async grant(_repo, scope) {
        return { handleId: 'h1', scope, expiresAt: new Date(Date.now() + 60_000).toISOString(), token: 't' };
      },
      async readRef() {
        return remoteHead;
      },
      async pushExact(input) {
        remoteHead = input.head;
      },
      async upsertReview(intent: ReviewIntent): Promise<ReviewResult> {
        if (createdReview) {
          return createdReview;
        }
        createCalls += 1;
        createdReview = {
          id: '101',
          url: 'https://gitlab.corp.internal/platform/orders/-/merge_requests/101',
          sourceRef: intent.sourceRef,
          targetRef: intent.targetRef,
          headSha: intent.expectedHeadSha,
          state: 'open',
        };
        if (options.dropAfterCreateOnce && !droppedOnce) {
          droppedOnce = true;
          throw new Error('ECONNRESET after remote MR creation');
        }
        return createdReview;
      },
      async writeCheck() {},
      async enqueueMerge() {},
      async verifyAndNormalizeWebhook() {
        throw new Error('unused');
      },
    };

    return { adapter, getCreateCalls: () => createCalls };
  }

  function createAttestationPayload(runId: string, generation: number): AttestationPayload {
    return {
      orgId: 'org-1',
      projectId: 'proj-1',
      runId,
      generation,
      specDigest: '1'.repeat(64),
      templateDigest: '2'.repeat(64),
      policyDigest: '3'.repeat(64),
      baseSha: '0'.repeat(40),
      headSha: generation.toString(16).padStart(40, '0'),
      diffSha: computeCanonicalDiffSha(`diff --git a/a-${generation}.ts b/a-${generation}.ts\n+const x = ${generation};\n`),
      candidateBundleDigest: '4'.repeat(64),
      toolchainDigest: '5'.repeat(64),
      gateReports: [{ nodeKey: 'verify', exitCode: 0, reportDigest: '6'.repeat(64) }],
      approvalEvidenceIds: ['app-1'],
    };
  }

  it('reconciles idempotently after a simulated timeout right after MR creation (exactly 1 MR)', async () => {
    const attestor = new HmacKeyringAttestor('k1', { k1: 'corp-secret' });
    const publisher = new TrustedEvidenceAndPublisher(attestor);
    const diffSha = computeCanonicalDiffSha('diff --git a/a.ts b/a.ts\n+const x = 1;\n');
    const headSha = 'a'.repeat(40);
    const payload: AttestationPayload = {
      orgId: 'org-1',
      projectId: 'proj-1',
      runId: 'run-1',
      generation: 1,
      specDigest: '1'.repeat(64),
      templateDigest: '2'.repeat(64),
      policyDigest: '3'.repeat(64),
      baseSha: '0'.repeat(40),
      headSha,
      diffSha,
      candidateBundleDigest: '4'.repeat(64),
      toolchainDigest: '5'.repeat(64),
      gateReports: [{ nodeKey: 'verify', exitCode: 0, reportDigest: '6'.repeat(64) }],
      approvalEvidenceIds: ['app-1'],
    };

    const { record } = await publisher.signAndStoreAttestation({
      taskId: 't-pub',
      leaseEpoch: 1,
      payload,
    });

    const mock = createMockForge({ dropAfterCreateOnce: true });
    const publishArgs = {
      orgId: 'org-1',
      projectId: 'proj-1',
      runId: 'run-1',
      generation: 1,
      repo: { forgeKind: 'gitlab' as const, instance: 'gitlab.corp.internal', id: 'platform/orders' },
      sourceRef: 'refs/heads/ai-delivery/org/run-1/g1',
      targetRef: 'refs/heads/main',
      baseSha: '0'.repeat(40),
      expectedHeadSha: headSha,
      expectedDiffSha: diffSha,
      requiredGateNodeKeys: ['verify'],
      requireHumanApproval: true,
      title: 'feat: add health meta',
      specChangeKey: '001-health',
      sourceSha: '9'.repeat(40),
      candidateBundleUri: 'file:///tmp/b.bundle',
      candidateBundleDigest: '4'.repeat(64),
      attestationRecord: record,
      attestationPayload: payload,
      adapter: mock.adapter,
      actorSubject: 'alice@corp.internal',
    };

    // First attempt drops network right after remote MR created
    await expect(publisher.publishIdempotently(publishArgs)).rejects.toThrow(/ECONNRESET/);
    expect(publisher.getPullRequest('org-1', 'run-1', 1)?.state).toBe('reconciling');

    // Second attempt reconciles to the exact same single MR with zero duplicate creation
    const pr = await publisher.publishIdempotently(publishArgs);
    expect(pr.state).toBe('open');
    expect(pr.externalId).toBe('101');
    expect(mock.getCreateCalls()).toBe(1);
  });

  it('blocks publication fail-closed when approval is stale or diff is tampered (0 Forge calls)', async () => {
    const attestor = new HmacKeyringAttestor('k1', { k1: 'corp-secret' });
    const publisher = new TrustedEvidenceAndPublisher(attestor);
    const diffSha = computeCanonicalDiffSha('diff --git a/a.ts b/a.ts\n+const x = 1;\n');
    const payload: AttestationPayload = {
      orgId: 'org-1',
      projectId: 'proj-1',
      runId: 'run-2',
      generation: 1,
      specDigest: '1'.repeat(64),
      templateDigest: '2'.repeat(64),
      policyDigest: '3'.repeat(64),
      baseSha: '0'.repeat(40),
      headSha: 'b'.repeat(40),
      diffSha,
      candidateBundleDigest: '4'.repeat(64),
      toolchainDigest: '5'.repeat(64),
      gateReports: [{ nodeKey: 'verify', exitCode: 0, reportDigest: '6'.repeat(64) }],
      approvalEvidenceIds: ['app-1'],
    };
    const { record } = await publisher.signAndStoreAttestation({
      taskId: 't-pub',
      leaseEpoch: 1,
      payload,
    });
    const mock = createMockForge();

    await expect(
      publisher.publishIdempotently({
        orgId: 'org-1',
        projectId: 'proj-1',
        runId: 'run-2',
        generation: 2, // stale attestation from generation 1!
        repo: { forgeKind: 'gitlab', instance: 'gitlab.corp.internal', id: 'platform/orders' },
        sourceRef: 'refs/heads/ai-delivery/org/run-2/g2',
        targetRef: 'refs/heads/main',
        baseSha: '0'.repeat(40),
        expectedHeadSha: 'b'.repeat(40),
        expectedDiffSha: diffSha,
        requiredGateNodeKeys: ['verify'],
        requireHumanApproval: true,
        title: 'stale attempt',
        specChangeKey: '002-stale',
        sourceSha: '9'.repeat(40),
        candidateBundleUri: 'file:///tmp/b.bundle',
        candidateBundleDigest: '4'.repeat(64),
        attestationRecord: record,
        attestationPayload: payload,
        adapter: mock.adapter,
        actorSubject: 'bob@corp.internal',
      }),
    ).rejects.toThrow(/generation_mismatch/);
    expect(mock.getCreateCalls()).toBe(0);
  });

  it('aborts before Forge side effects when the initial publish intent cannot be persisted', async () => {
    const payload = createAttestationPayload('run-intent-failure', 1);
    const { record } = await new TrustedEvidenceAndPublisher(new HmacKeyringAttestor('k1', { k1: 'corp-secret' })).signAndStoreAttestation({
      taskId: 'task-intent-failure', leaseEpoch: 1, payload,
    });
    const mock = createMockForge();
    let calls = 0;
    const publisher = new TrustedEvidenceAndPublisher(new HmacKeyringAttestor('k1', { k1: 'corp-secret' }), {
      pgRepo: createPgRepository({ upsertPullRequestIntent: async () => { calls += 1; throw new Error('pg unavailable'); } }),
    });
    await expect(publisher.publishIdempotently({
      orgId: payload.orgId, projectId: payload.projectId, runId: payload.runId, generation: 1,
      repo: { forgeKind: 'gitlab', instance: 'gitlab.corp.internal', id: 'platform/orders' },
      sourceRef: 'refs/heads/ai-delivery/org/run-intent-failure/g1', targetRef: 'refs/heads/main',
      baseSha: payload.baseSha, expectedHeadSha: payload.headSha, expectedDiffSha: payload.diffSha,
      requiredGateNodeKeys: ['verify'], requireHumanApproval: true, title: 'intent failure',
      specChangeKey: '075b2-intent', sourceSha: '9'.repeat(40), candidateBundleUri: 'file:///tmp/b.bundle',
      candidateBundleDigest: payload.candidateBundleDigest, attestationRecord: record, attestationPayload: payload,
      adapter: mock.adapter, actorSubject: 'alice@corp.internal',
    })).rejects.toMatchObject({ statusCode: 503, code: 'PUBLISH_INTENT_PERSISTENCE_FAILED' });
    expect(calls).toBe(1);
    expect(publisher.getPullRequest(payload.orgId, payload.runId, 1)).toBeNull();
  });

  it('retains reconciling state when final open persistence fails', async () => {
    const payload = createAttestationPayload('run-final-failure', 1);
    const attestor = new HmacKeyringAttestor('k1', { k1: 'corp-secret' });
    const { record } = await new TrustedEvidenceAndPublisher(attestor).signAndStoreAttestation({ taskId: 'task-final-failure', leaseEpoch: 1, payload });
    const mock = createMockForge();
    let calls = 0;
    const publisher = new TrustedEvidenceAndPublisher(attestor, {
      pgRepo: createPgRepository({ upsertPullRequestIntent: async () => { calls += 1; if (calls >= 3) throw new Error('final pg unavailable'); } }),
    });
    const args = {
      orgId: payload.orgId, projectId: payload.projectId, runId: payload.runId, generation: 1,
      repo: { forgeKind: 'gitlab' as const, instance: 'gitlab.corp.internal', id: 'platform/orders' },
      sourceRef: 'refs/heads/ai-delivery/org/run-final-failure/g1', targetRef: 'refs/heads/main', baseSha: payload.baseSha,
      expectedHeadSha: payload.headSha, expectedDiffSha: payload.diffSha, requiredGateNodeKeys: ['verify'],
      requireHumanApproval: true, title: 'final failure', specChangeKey: '075b2-final', sourceSha: '9'.repeat(40),
      candidateBundleUri: 'file:///tmp/b.bundle', candidateBundleDigest: payload.candidateBundleDigest, attestationRecord: record,
      attestationPayload: payload, adapter: mock.adapter, actorSubject: 'alice@corp.internal',
    };
    await expect(publisher.publishIdempotently(args)).rejects.toMatchObject({ statusCode: 503, code: 'PUBLISH_FINALIZE_PERSISTENCE_FAILED' });
    expect(publisher.getPullRequest(payload.orgId, payload.runId, 1)).toMatchObject({ state: 'reconciling', externalId: '101' });
  });

  it('reports Postgres persistence failures instead of swallowing them', async () => {
    const persistenceErrors: Array<{ operation: string; error: unknown }> = [];
    const recordError = new Error('record failed');
    const auditError = new Error('audit failed');
    const stateError = new Error('state failed');
    const pgRepo = createPgRepository({
      recordEvidence: async () => {
        throw recordError;
      },
      appendAuditEvent: async () => {
        throw auditError;
      },
      markPullRequestState: async () => {
        throw stateError;
      },
    });
    const publisher = new TrustedEvidenceAndPublisher(new HmacKeyringAttestor('k1', { k1: 'corp-secret' }), {
      pgRepo,
      onPersistenceError: (operation, error) => {
        persistenceErrors.push({ operation, error });
      },
      maxMemoryEntries: 2,
    });

    publisher.recordEvidence(createEvidenceRecord(1));
    publisher.appendAudit({
      orgId: 'org-1',
      runId: 'run-cache',
      eventKey: 'audit-1',
      eventType: 'test_event',
      actorSubject: 'alice@corp.internal',
    });
    await publisher.markPullRequestState('org-1', 'run-cache', 1, 'stale');

    await vi.waitFor(() => {
      expect(persistenceErrors.map((entry) => entry.operation).sort()).toEqual([
        'appendAudit',
        'markPullRequestState',
        'recordEvidence',
      ]);
    });
    expect(persistenceErrors.find((entry) => entry.operation === 'recordEvidence')?.error).toBe(recordError);
    expect(persistenceErrors.find((entry) => entry.operation === 'appendAudit')?.error).toBe(auditError);
    expect(persistenceErrors.find((entry) => entry.operation === 'markPullRequestState')?.error).toBe(stateError);
  });

  it('bounds Postgres-backed evidence, audit, and pull-request caches to the newest entries', async () => {
    const persistenceErrors: string[] = [];
    const pgRepo = createPgRepository({
      recordEvidence: async () => undefined,
      appendAuditEvent: async () => undefined,
      getPullRequest: async () => null,
      upsertPullRequestIntent: async () => undefined,
    });
    const publisher = new TrustedEvidenceAndPublisher(new HmacKeyringAttestor('k1', { k1: 'corp-secret' }), {
      pgRepo,
      onPersistenceError: (operation) => {
        persistenceErrors.push(operation);
      },
      maxMemoryEntries: 2,
    });

    for (let generation = 1; generation <= 3; generation += 1) {
      const payload = createAttestationPayload('run-cache', generation);
      const { record } = await publisher.signAndStoreAttestation({
        taskId: `task-${generation}`,
        leaseEpoch: 1,
        payload,
      });
      const mock = createMockForge();
      await publisher.publishIdempotently({
        orgId: payload.orgId,
        projectId: payload.projectId,
        runId: payload.runId,
        generation,
        repo: {
          forgeKind: 'gitlab',
          instance: 'gitlab.corp.internal',
          id: 'platform/orders',
        },
        sourceRef: `refs/heads/ai-delivery/org/run-cache/g${generation}`,
        targetRef: 'refs/heads/main',
        baseSha: payload.baseSha,
        expectedHeadSha: payload.headSha,
        expectedDiffSha: payload.diffSha,
        requiredGateNodeKeys: ['verify'],
        requireHumanApproval: true,
        title: `feat: generation ${generation}`,
        specChangeKey: `069-${generation}`,
        sourceSha: '9'.repeat(40),
        candidateBundleUri: 'file:///tmp/b.bundle',
        candidateBundleDigest: payload.candidateBundleDigest,
        attestationRecord: record,
        attestationPayload: payload,
        adapter: mock.adapter,
        actorSubject: 'alice@corp.internal',
      });
    }

    expect(publisher.listEvidence('org-1', 'run-cache').map((record) => record.generation)).toEqual([2, 3]);
    expect(publisher.listAuditEvents('org-1', 'run-cache').map((event) => event.payload.generation)).toEqual([2, 3]);
    expect(publisher.listPullRequestsForRun('org-1', 'run-cache').map((pr) => pr.generation)).toEqual([2, 3]);
    expect(persistenceErrors).toEqual([]);
  });
});

describe('069a auth-independent lease reaper', () => {
  it.each(['local', 'oidc'] as const)(
    'runs internally in AUTH_MODE=%s while unauthenticated HTTP remains 401',
    async (authMode) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-reaper-'));
      const app = buildControlPlaneApp({
        authMode,
        oidcConfig:
          authMode === 'oidc'
            ? {
                issuer: 'https://issuer.test',
                audience: 'control-plane',
                verificationKey: 'test-verification-key',
                  algorithm: 'RS256',
              }
            : undefined,
        objectStoreRoot: path.join(tmp, 'objects'),
      });
      try {
        await expect(app.reapExpiredLeasesInternal()).resolves.toEqual({
          reapedTaskIds: [],
          pgReaped: 0,
        });
        const response = await app.inject({
          method: 'POST',
          url: '/api/v1/admin/reap-leases',
        });
        expect(response.statusCode).toBe(401);
      } finally {
        await app.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  );
});
