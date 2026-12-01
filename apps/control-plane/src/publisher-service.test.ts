import { describe, expect, it } from 'vitest';
import type { AttestationPayload, GitForgeAdapter, ReviewIntent, ReviewResult } from '@aidevos-open/contracts';
import { computeCanonicalDiffSha, HmacKeyringAttestor } from '@aidevos-open/evidence';
import { TrustedEvidenceAndPublisher } from './publisher-service.js';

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
});
