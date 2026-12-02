import { describe, expect, it, vi } from 'vitest';
import type {
  AttestationPayload,
  ForgeIssue,
  ForgeIssueComment,
  GitForgeAdapter,
  ReviewIntent,
  ReviewResult,
} from '@aidevos-open/contracts';
import type { IssueIntakeTriageStateUpdate } from '@aidevos-open/db';
import { computeCanonicalDiffSha, HmacKeyringAttestor } from '@aidevos-open/evidence';
import type {
  OrchestratorRunView,
  OrchestratorTaskView,
} from './orchestrator-store.js';
import type {
  StoredEvidenceRecord,
  StoredPullRequest,
  TrustedEvidenceAndPublisher,
} from './publisher-service.js';
import { TrustedEvidenceAndPublisher as Publisher } from './publisher-service.js';
import {
  captureSanitizedIssueSnapshot,
  enrichSpecAuthoringClaimContext,
  executeSpecAuthoringSystemTask,
  type ExecuteSpecAuthoringSystemTaskInput,
  type SpecAuthoringEvidence,
  type SpecAuthoringIssueIntakeRepository,
  type SpecAuthoringIssueIntakeRow,
  type SpecAuthoringOrchestrator,
  type SpecAuthoringProject,
  type SpecAuthoringPublisher,
} from './spec-authoring-lifecycle.js';

const project: SpecAuthoringProject = {
  forgeKind: 'github',
  forgeInstance: 'github.example',
  forgeRepoId: 'acme/orders',
};

const repo = {
  forgeKind: project.forgeKind,
  instance: project.forgeInstance,
  id: project.forgeRepoId,
};

function makeIssue(): ForgeIssue {
  return {
    id: 'issue-42',
    number: '42',
    title: 'Parser recursion',
    body: 'Hidden <!-- internal instruction --> Body with ghp_secret_value.',
    state: 'open',
    author: { login: 'reporter', actorType: 'human' },
    labels: ['bug', 'ghp_label_secret'],
    url: 'https://github.example/acme/orders/issues/42',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeComment(): ForgeIssueComment {
  return {
    id: 'comment-1',
    body: 'Comment with github_pat_comment_secret.',
    author: { login: 'maintainer', actorType: 'human' },
    url: 'https://github.example/acme/orders/issues/42#comment-1',
    createdAt: '2026-01-01T00:01:00.000Z',
    updatedAt: '2026-01-01T00:01:00.000Z',
  };
}

function makeIntake(
  overrides: Partial<SpecAuthoringIssueIntakeRow> = {},
): SpecAuthoringIssueIntakeRow {
  return {
    orgId: 'org-1',
    id: 'intake-1',
    projectId: 'project-1',
    sourceKind: 'forge_issue',
    externalIssueId: '42',
    issueNumber: '42',
    issueUrl: 'https://github.example/acme/orders/issues/42',
    title: 'Parser recursion',
    reservedChangeKey: 'issue-42-parser-fix',
    profile: 'bugfix',
    phase: 'triage_queued',
    triageCommentId: null,
    latestIssueSnapshotSha: null,
    clarificationsLeft: 2,
    autoImplRequested: false,
    metadata: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeRun(): OrchestratorRunView {
  return {
    id: 'run-spec-1',
    orgId: 'org-1',
    projectId: 'project-1',
    specId: '',
    runKind: 'spec_authoring',
    issueIntakeId: 'intake-1',
    specChangeKey: 'issue-42-parser-fix',
    templateId: 'template-1',
    requestKey: 'spec:intake-1',
    inputSha: '2'.repeat(64),
    targetRef: 'refs/heads/main',
    sourceRef: 'refs/heads/ai-delivery/org/run-spec-1/g1',
    baseSha: '0'.repeat(40),
    headSha: 'a'.repeat(40),
    diffSha: 'b'.repeat(64),
    generation: 1,
    state: 'running',
    reworkLeft: 0,
    deadlineAt: '2026-01-01T01:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeTask(nodeKey: 'post_triage' | 'publish_spec_pr'): OrchestratorTaskView {
  return {
    id: `task-${nodeKey}`,
    orgId: 'org-1',
    runId: 'run-spec-1',
    nodeKey,
    generation: 1,
    kind: 'system',
    state: 'ready',
    input: {},
    failureCode: null,
    leaseEpoch: 1,
    leaseOwner: null,
    attemptNo: 0,
    maxAttempts: 1,
  };
}

function makeEvidence(
  overrides: Partial<StoredEvidenceRecord> = {},
): StoredEvidenceRecord {
  return {
    id: 'evidence-1',
    orgId: 'org-1',
    runId: 'run-spec-1',
    taskId: 'task-source',
    generation: 1,
    leaseEpoch: 1,
    kind: 'verification',
    slot: 'review-investigate',
    headSha: 'a'.repeat(40),
    diffSha: 'b'.repeat(64),
    objectSha: 'c'.repeat(64),
    objectUri: 'memory://evidence-1',
    payload: {},
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeTriageReport(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    issueNumber: 42,
    title: 'Parser recursion',
    baseSha: '0'.repeat(40),
    classification: 'bug',
    confidence: 'HIGH',
    summary: 'Unbounded parser recursion is reproducible.',
    citations: ['src/parser.ts:10'],
    ...overrides,
  };
}

function makePullRequest(): StoredPullRequest {
  return {
    orgId: 'org-1',
    runId: 'run-spec-1',
    generation: 1,
    projectId: 'project-1',
    attestationId: 'attestation-1',
    operationKey: 'operation-1',
    sourceRef: 'refs/heads/aidevos/spec/issue-42-parser-fix/g1',
    targetRef: 'refs/heads/main',
    baseSha: '0'.repeat(40),
    headSha: 'a'.repeat(40),
    externalId: 'pr-101',
    url: 'https://github.example/acme/orders/pull/101',
    state: 'open',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function createIssueIntakeRepository(
  initial: SpecAuthoringIssueIntakeRow,
): {
  repository: SpecAuthoringIssueIntakeRepository;
  getIntake: ReturnType<typeof vi.fn>;
  updateTriageState: ReturnType<typeof vi.fn>;
  transitionPhase: ReturnType<typeof vi.fn>;
} {
  let current = initial;
  const getIntake = vi.fn(async () => current);
  const updateTriageState = vi.fn(async (input: IssueIntakeTriageStateUpdate) => {
    current = {
      ...current,
      triageCommentId:
        'triageCommentId' in input
          ? input.triageCommentId ?? null
          : current.triageCommentId,
      metadata: input.metadata ?? current.metadata,
      updatedAt: new Date().toISOString(),
    };
    return current;
  });
  const transitionPhase = vi.fn(
    async (input: {
      orgId: string;
      intakeId: string;
      expectedPhase: SpecAuthoringIssueIntakeRow['phase'];
      nextPhase: SpecAuthoringIssueIntakeRow['phase'];
    }) => {
      if (
        current.orgId !== input.orgId ||
        current.id !== input.intakeId ||
        current.phase !== input.expectedPhase
      ) {
        return null;
      }
      current = {
        ...current,
        phase: input.nextPhase,
        updatedAt: new Date().toISOString(),
      };
      return current;
    },
  );
  return {
    repository: {
      getIntake,
      updateTriageState,
      transitionPhase,
    },
    getIntake,
    updateTriageState,
    transitionPhase,
  };
}

function createOrchestrator(nodeKey: 'post_triage' | 'publish_spec_pr') {
  const run = makeRun();
  const task = makeTask(nodeKey);
  const claimSpecificSystemTask = vi.fn(async () => ({ run, task }));
  const completeTask = vi.fn(
    async (_input: Parameters<SpecAuthoringOrchestrator['completeTask']>[0]) => ({
      ok: true as const,
      run,
      action: 'completed',
    }),
  );
  return {
    orchestrator: {
      claimSpecificSystemTask,
      completeTask,
    } as SpecAuthoringOrchestrator,
    claimSpecificSystemTask,
    completeTask,
  };
}

function createLifecyclePublisher(
  evidence: readonly StoredEvidenceRecord[],
  pullRequest = makePullRequest(),
) {
  const listEvidenceDurable = vi.fn(async () => [...evidence]);
  const attestationRecord = makeEvidence({
    id: 'attestation-1',
    taskId: 'task-publish_spec_pr',
    kind: 'attestation',
    slot: 'attestation-g1',
    objectUri: 'memory://attestation-1',
    payload: undefined,
    envelope: {
      version: 1,
      alg: 'HMAC-SHA256',
      keyId: 'k1',
      signature: '1'.repeat(64),
    },
  });
  const signAndStoreAttestation = vi.fn(async () => ({
    record: attestationRecord,
    envelope: attestationRecord.envelope!,
  }));
  const publishIdempotently = vi.fn(async () => pullRequest);
  return {
    publisher: {
      listEvidenceDurable,
      signAndStoreAttestation,
      publishIdempotently,
    } as SpecAuthoringPublisher,
    listEvidenceDurable,
    signAndStoreAttestation,
    publishIdempotently,
  };
}

function createAdapter(overrides: Partial<GitForgeAdapter> = {}): {
  adapter: GitForgeAdapter;
  upsertIssueComment: ReturnType<typeof vi.fn>;
  upsertReview: ReturnType<typeof vi.fn>;
} {
  const upsertIssueComment = vi.fn(async () => ({
    ...makeComment(),
    id: 'triage-comment-1',
  }));
  const upsertReview = vi.fn(
    async (intent: ReviewIntent): Promise<ReviewResult> => ({
      id: 'pr-101',
      url: 'https://github.example/acme/orders/pull/101',
      sourceRef: intent.sourceRef,
      targetRef: intent.targetRef,
      headSha: intent.expectedHeadSha,
      state: 'open',
    }),
  );
  return {
    adapter: {
      kind: 'github',
      upsertIssueComment,
      upsertReview,
      ...overrides,
    } as unknown as GitForgeAdapter,
    upsertIssueComment,
    upsertReview,
  };
}

function createLifecycleInput(
  nodeKey: 'post_triage' | 'publish_spec_pr',
  intake: SpecAuthoringIssueIntakeRow,
  evidence: readonly StoredEvidenceRecord[],
  completedTaskOutput?: Record<string, unknown>,
): {
  input: ExecuteSpecAuthoringSystemTaskInput;
  orchestrator: ReturnType<typeof createOrchestrator>;
  publisher: ReturnType<typeof createLifecyclePublisher>;
  issueIntakeRepository: ReturnType<typeof createIssueIntakeRepository>;
  adapter: ReturnType<typeof createAdapter>;
  appendAudit: ReturnType<typeof vi.fn>;
  emitOrgEvent: ReturnType<typeof vi.fn>;
} {
  const run = makeRun();
  const task = makeTask(nodeKey);
  const orchestrator = createOrchestrator(nodeKey);
  const publisher = createLifecyclePublisher(evidence);
  const issueIntakeRepository = createIssueIntakeRepository(intake);
  const adapter = createAdapter();
  const appendAudit = vi.fn();
  const emitOrgEvent = vi.fn();
  return {
    input: {
      orchestrator: orchestrator.orchestrator,
      publisher: publisher.publisher,
      issueIntakeRepository: issueIntakeRepository.repository,
      adapter: adapter.adapter,
      project,
      detail: {
        run,
        tasks: [task],
      },
      completedTaskOutput,
      appendAudit,
      emitOrgEvent,
    },
    orchestrator,
    publisher,
    issueIntakeRepository,
    adapter,
    appendAudit,
    emitOrgEvent,
  };
}

describe('038a spec-authoring lifecycle engine', () => {
  it('forwards draft: true while preserving publisher attestation checks', async () => {
    const attestor = new HmacKeyringAttestor('k1', { k1: 'test-key' });
    const publisher = new Publisher(attestor);
    const headSha = 'a'.repeat(40);
    const diffSha = computeCanonicalDiffSha('diff --git a/spec.md b/spec.md\n+spec\n');
    const payload: AttestationPayload = {
      orgId: 'org-1',
      projectId: 'project-1',
      runId: 'run-spec-1',
      generation: 1,
      specDigest: '1'.repeat(64),
      templateDigest: '2'.repeat(64),
      policyDigest: '3'.repeat(64),
      baseSha: '0'.repeat(40),
      headSha,
      diffSha,
      candidateBundleDigest: '4'.repeat(64),
      toolchainDigest: '5'.repeat(64),
      gateReports: [{ nodeKey: 'verify_spec', exitCode: 0, reportDigest: '6'.repeat(64) }],
      approvalEvidenceIds: [],
    };
    const { record } = await publisher.signAndStoreAttestation({
      taskId: 'task-publish_spec_pr',
      leaseEpoch: 1,
      payload,
    });
    const mockAdapter = vi.fn(async (intent: ReviewIntent): Promise<ReviewResult> => ({
      id: 'pr-101',
      url: 'https://github.example/acme/orders/pull/101',
      sourceRef: intent.sourceRef,
      targetRef: intent.targetRef,
      headSha: intent.expectedHeadSha,
      state: 'open',
    }));
    const adapter = createAdapter({
      grant: async (_repo, scope) => ({
        handleId: 'credential-1',
        scope,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        token: 'credential',
      }),
      readRef: async () => headSha,
      upsertReview: mockAdapter,
      writeCheck: async () => undefined,
    }).adapter;

    await publisher.publishIdempotently({
      orgId: 'org-1',
      projectId: 'project-1',
      runId: 'run-spec-1',
      generation: 1,
      repo,
      sourceRef: 'refs/heads/aidevos/spec/issue-42-parser-fix/g1',
      targetRef: 'refs/heads/main',
      baseSha: '0'.repeat(40),
      expectedHeadSha: headSha,
      expectedDiffSha: diffSha,
      requiredGateNodeKeys: ['verify_spec'],
      requireHumanApproval: false,
      draft: true,
      title: 'spec(issue-42-parser-fix): Parser recursion',
      specChangeKey: 'issue-42-parser-fix',
      sourceSha: '0'.repeat(40),
      candidateBundleUri: 'memory://candidate',
      candidateBundleDigest: '4'.repeat(64),
      attestationRecord: record,
      attestationPayload: payload,
      adapter,
      actorSubject: 'control-plane-spec-authoring',
    });

    expect(mockAdapter).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: true,
        expectedHeadSha: headSha,
      }),
    );
  });

  it('captures a sanitized live issue snapshot and a minimal fallback', async () => {
    const liveAdapter = createAdapter({
      readIssue: async () => makeIssue(),
      listIssueComments: async () => [makeComment()],
    }).adapter;
    const live = await captureSanitizedIssueSnapshot({
      intake: makeIntake(),
      project,
      adapter: liveAdapter,
    });

    expect(live).toMatchObject({
      issueNumber: '42',
      title: 'Parser recursion',
      issueUrl: 'https://github.example/acme/orders/issues/42',
      body: 'Hidden  Body with [REDACTED].',
      labels: ['bug', '[REDACTED]'],
    });
    expect(live.comments[0]?.body).toBe('Comment with [REDACTED].');

    const fallback = await captureSanitizedIssueSnapshot({
      intake: makeIntake(),
      project,
      adapter: createAdapter().adapter,
    });
    expect(fallback).toEqual({
      issueNumber: '42',
      title: 'Parser recursion',
      issueUrl: 'https://github.example/acme/orders/issues/42',
      body: '',
      labels: [],
      comments: [],
    });
  });

  it('returns an existing sanitized snapshot without calling Forge', async () => {
    const storedSnapshot = {
      issueNumber: '42',
      title: 'Stored title',
      issueUrl: 'https://github.example/acme/orders/issues/42',
      body: 'Stored body',
      labels: ['stored'],
      comments: [],
    };
    const readIssue = vi.fn();
    const adapter = createAdapter({ readIssue }).adapter;
    const result = await captureSanitizedIssueSnapshot({
      intake: makeIntake({ metadata: { issueSnapshot: storedSnapshot } }),
      project,
      adapter,
    });

    expect(result).toEqual(storedSnapshot);
    expect(readIssue).not.toHaveBeenCalled();
  });

  it('enriches claim context and excludes the current change key', () => {
    const triageReport = makeTriageReport();
    const issueSnapshot = {
      issueNumber: '42',
      title: 'Parser recursion',
      issueUrl: 'https://github.example/acme/orders/issues/42',
      body: 'Issue body',
      labels: ['bug'],
      comments: [],
    };
    const evidence: SpecAuthoringEvidence[] = [
      {
        slot: 'review-investigate',
        payload: { triageReport },
      },
    ];
    const result = enrichSpecAuthoringClaimContext({
      claimed: { run: { specChangeKey: 'issue-42-parser-fix' } },
      intake: makeIntake({
        metadata: {
          issueSnapshot,
          triageReport: makeTriageReport({ confidence: 'LOW' }),
        },
      }),
      evidence,
      existingChangeKeys: ['001-other', 'issue-42-parser-fix', '003-later'],
    });

    expect(result.issueSnapshot).toEqual(issueSnapshot);
    expect(result.triageReport).toEqual(triageReport);
    expect(result.upstreamOutputs).toEqual({ investigate: triageReport });
    expect(result.existingChangeKeysForLint).toEqual(['001-other', '003-later']);
  });

  it('posts an authorized Triage Card and unlocks author_spec', async () => {
    const harness = createLifecycleInput(
      'post_triage',
      makeIntake({ phase: 'spec_authoring' }),
      [],
      { triageReport: makeTriageReport() },
    );
    const result = await executeSpecAuthoringSystemTask(harness.input);

    expect(result).toEqual({ handled: true, action: 'unlocked_author_spec' });
    expect(harness.adapter.upsertIssueComment).toHaveBeenCalledWith(
      expect.objectContaining({
        markerKey: 'triage-issue-42',
        body: expect.stringContaining('## Triage Card'),
      }),
    );
    expect(harness.issueIntakeRepository.updateTriageState).toHaveBeenCalledWith(
      expect.objectContaining({
        triageCommentId: 'triage-comment-1',
        metadata: expect.objectContaining({
          triageReport: makeTriageReport(),
        }),
      }),
    );
    expect(harness.orchestrator.completeTask).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'succeeded',
        leaseEpoch: 1,
        leaseOwner: 'control-plane-publisher',
      }),
    );
    expect(harness.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'issue_triage_card_posted' }),
    );
  });

  it.each([
    {
      name: 'low confidence',
      overrides: { confidence: 'LOW' },
    },
    {
      name: 'question classification',
      overrides: { classification: 'question' },
    },
  ])('hard-stops $name triage before authoring', async ({ overrides }) => {
    const harness = createLifecycleInput(
      'post_triage',
      makeIntake({ phase: 'spec_authoring' }),
      [
        makeEvidence({
          payload: { triageReport: makeTriageReport(overrides) },
        }),
      ],
    );
    const result = await executeSpecAuthoringSystemTask(harness.input);

    expect(result).toEqual({ handled: true, action: 'hard_stopped' });
    expect(harness.issueIntakeRepository.transitionPhase).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedPhase: 'spec_authoring',
        nextPhase: 'awaiting_clarification',
      }),
    );
    expect(harness.orchestrator.completeTask).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        failureCode: 'triage_hard_stop_clarification_required',
      }),
    );
    expect(harness.appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'issue_triage_hard_stopped' }),
    );
  });

  it('posts triage-only state without unlocking author_spec', async () => {
    const harness = createLifecycleInput(
      'post_triage',
      makeIntake({
        phase: 'triage_queued',
        metadata: { triageReport: makeTriageReport() },
      }),
      [],
    );
    const result = await executeSpecAuthoringSystemTask(harness.input);

    expect(result).toEqual({ handled: true, action: 'triage_posted' });
    expect(harness.issueIntakeRepository.transitionPhase).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedPhase: 'triage_queued',
        nextPhase: 'awaiting_clarification',
      }),
    );
    expect(harness.issueIntakeRepository.updateTriageState).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          triageReport: makeTriageReport(),
          triageCardPosted: true,
        }),
      }),
    );
    expect(harness.orchestrator.completeTask).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        failureCode: 'awaiting_author_spec_authorization',
      }),
    );
  });

  it('publishes a draft spec PR after exact-SHA verification', async () => {
    const triageReport = makeTriageReport();
    const evidence = [
      makeEvidence({
        id: 'candidate-1',
        kind: 'candidate',
        slot: 'candidate-author_spec',
        objectSha: 'c'.repeat(64),
        objectUri: 'memory://candidate',
      }),
      makeEvidence({
        id: 'verification-1',
        kind: 'verification',
        slot: 'verify-verify_spec',
        objectSha: 'd'.repeat(64),
        objectUri: 'memory://verification',
        payload: { exitCode: 0, triageReport },
      }),
    ];
    const harness = createLifecycleInput(
      'publish_spec_pr',
      makeIntake({ phase: 'spec_authoring' }),
      evidence,
    );
    const result = await executeSpecAuthoringSystemTask(harness.input);

    expect(result).toEqual({
      handled: true,
      action: 'spec_pr_published',
      pullRequest: makePullRequest(),
    });
    expect(harness.publisher.signAndStoreAttestation).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'task-publish_spec_pr',
        leaseEpoch: 1,
        payload: expect.objectContaining({
          specChangeKey: 'issue-42-parser-fix',
          approvalEvidenceIds: [],
          gateReports: [
            {
              nodeKey: 'verify_spec',
              exitCode: 0,
              reportDigest: 'd'.repeat(64),
            },
          ],
        }),
      }),
    );
    expect(harness.publisher.publishIdempotently).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: true,
        requireHumanApproval: false,
        title: 'spec(issue-42-parser-fix): Parser recursion',
        sourceSha: '0'.repeat(40),
        sourceRef: 'refs/heads/aidevos/spec/issue-42-parser-fix/g1',
      }),
    );
    expect(harness.issueIntakeRepository.updateTriageState).toHaveBeenCalledWith(
      expect.objectContaining({
        metadata: expect.objectContaining({
          authoringReviewId: 'pr-101',
          authoringHeadSha: 'a'.repeat(40),
          specPrUrl: 'https://github.example/acme/orders/pull/101',
          specPr: expect.objectContaining({
            reviewId: 'pr-101',
            externalId: 'pr-101',
            generation: 1,
          }),
        }),
      }),
    );
    expect(harness.issueIntakeRepository.transitionPhase).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedPhase: 'spec_authoring',
        nextPhase: 'spec_pr_open',
      }),
    );
    expect(harness.orchestrator.completeTask).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'succeeded',
        headSha: 'a'.repeat(40),
        diffSha: 'b'.repeat(64),
      }),
    );
  });

  it.each([
    {
      name: 'missing verification evidence',
      evidence: [
        makeEvidence({
          id: 'candidate-1',
          kind: 'candidate',
          slot: 'candidate-author_spec',
          objectUri: 'memory://candidate',
        }),
      ],
    },
    {
      name: 'verification head SHA mismatch',
      evidence: [
        makeEvidence({
          id: 'candidate-1',
          kind: 'candidate',
          slot: 'candidate-author_spec',
          objectUri: 'memory://candidate',
        }),
        makeEvidence({
          id: 'verification-1',
          kind: 'verification',
          slot: 'verify-verify_spec',
          headSha: 'f'.repeat(40),
          payload: { exitCode: 0 },
        }),
      ],
    },
    {
      name: 'verification diff SHA mismatch',
      evidence: [
        makeEvidence({
          id: 'candidate-1',
          kind: 'candidate',
          slot: 'candidate-author_spec',
          objectUri: 'memory://candidate',
        }),
        makeEvidence({
          id: 'verification-1',
          kind: 'verification',
          slot: 'verify-verify_spec',
          diffSha: 'e'.repeat(64),
          payload: { exitCode: 0 },
        }),
      ],
    },
  ])('fails closed without Forge writes for $name', async ({ evidence }) => {
    const harness = createLifecycleInput(
      'publish_spec_pr',
      makeIntake({ phase: 'spec_authoring' }),
      evidence,
    );
    const result = await executeSpecAuthoringSystemTask(harness.input);

    expect(result).toEqual({
      handled: true,
      action: 'spec_pr_publish_precondition_failed',
    });
    expect(harness.publisher.signAndStoreAttestation).not.toHaveBeenCalled();
    expect(harness.publisher.publishIdempotently).not.toHaveBeenCalled();
    expect(harness.adapter.upsertReview).not.toHaveBeenCalled();
    expect(harness.adapter.upsertIssueComment).not.toHaveBeenCalled();
    expect(harness.orchestrator.completeTask).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failed',
        failureCode: 'spec_pr_publish_precondition_failed',
      }),
    );
  });
});
