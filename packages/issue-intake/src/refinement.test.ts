import type { ForgeActorAccess, ForgeReviewThread } from '@aidevos-open/contracts';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_REVIEW_THREADS,
  evaluateClarificationResume,
  evaluateRevisionRequest,
  planSpecPrSupersession,
  verifySpecLandingProof,
} from './index.js';

const maintainer: ForgeActorAccess = {
  login: 'maintainer',
  id: 101,
  actorType: 'human',
  permission: 'maintain',
};

const reporter: ForgeActorAccess = {
  login: 'reporter',
  id: 202,
  actorType: 'human',
  permission: 'read',
};

function createReviewThread(index: number, body = `feedback ${index}`): ForgeReviewThread {
  return {
    id: `thread-${index}`,
    body,
    author: maintainer,
    path: `openspec/changes/031a/specs/spec-${index}.md`,
    line: index,
    side: 'RIGHT',
    resolved: false,
    url: `https://forge.example/acme/api/pull/7#thread-${index}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
  };
}

describe('031a clarification gate', () => {
  it('resumes from maintainer confirmation and consumes one clarification turn', () => {
    expect(
      evaluateClarificationResume({
        phase: 'awaiting_clarification',
        clarificationsLeft: 2,
        commentBody: 'answers received\n/AIDEVOS CLARIFY-OK',
        actorAccess: maintainer,
      }),
    ).toEqual({
      allowed: true,
      reason: 'clarification_resumed',
      clarificationsLeft: 1,
      command: 'clarify-ok',
      nextPhase: 'investigating',
    });
  });

  it('supports explicit authoring resume after clarification', () => {
    expect(
      evaluateClarificationResume({
        phase: 'awaiting_clarification',
        clarificationsLeft: 1,
        commentBody: '/aidevos spec',
        actorAccess: { ...maintainer, permission: 'write' },
      }),
    ).toMatchObject({
      allowed: true,
      clarificationsLeft: 0,
      command: 'spec',
      nextPhase: 'spec_authoring',
    });
  });

  it('fails closed when the clarification cap is exhausted', () => {
    expect(
      evaluateClarificationResume({
        phase: 'awaiting_clarification',
        clarificationsLeft: 0,
        commentBody: '/aidevos clarify-ok',
        actorAccess: maintainer,
      }),
    ).toEqual({
      allowed: false,
      reason: 'clarification_cap_exhausted',
      clarificationsLeft: 0,
    });
  });

  it('requires verified human maintainer confirmation for external replies', () => {
    expect(
      evaluateClarificationResume({
        phase: 'awaiting_clarification',
        clarificationsLeft: 2,
        commentBody: 'Here are the missing details.',
        actorAccess: reporter,
      }),
    ).toEqual({
      allowed: false,
      reason: 'maintainer_confirmation_required',
      clarificationsLeft: 2,
    });

    expect(
      evaluateClarificationResume({
        phase: 'awaiting_clarification',
        clarificationsLeft: 2,
        commentBody: '/aidevos clarify-ok',
        actorAccess: { ...maintainer, actorType: 'bot', permission: 'admin' },
      }),
    ).toMatchObject({
      allowed: false,
      reason: 'maintainer_confirmation_required',
    });
  });

  it('rejects inactive phases, unsupported commands, and ambiguous confirmations', () => {
    expect(
      evaluateClarificationResume({
        phase: 'spec_pr_open',
        clarificationsLeft: 2,
        commentBody: '/aidevos clarify-ok',
        actorAccess: maintainer,
      }),
    ).toMatchObject({ allowed: false, reason: 'clarification_not_active' });
    expect(
      evaluateClarificationResume({
        phase: 'awaiting_clarification',
        clarificationsLeft: 2,
        commentBody: '/aidevos revise',
        actorAccess: maintainer,
      }),
    ).toMatchObject({ allowed: false, reason: 'unsupported_clarification_command' });
    expect(
      evaluateClarificationResume({
        phase: 'awaiting_clarification',
        clarificationsLeft: 2,
        commentBody: '/aidevos clarify-ok\n/aidevos spec',
        actorAccess: maintainer,
      }),
    ).toMatchObject({ allowed: false, reason: 'ambiguous_clarification_command' });
  });
});

describe('031a revision request gate', () => {
  it.each([
    ['/aidevos revise', undefined, 'comment' as const],
    [undefined, 'CHANGES_REQUESTED', 'review' as const],
    ['/aidevos revise', 'changes_requested', 'comment_and_review' as const],
  ])(
    'accepts maintainer revision triggers and decrements rework',
    (commentBody, reviewState, trigger) => {
      expect(
        evaluateRevisionRequest({
          phase: 'spec_pr_open',
          reworkLeft: 2,
          maxRework: 2,
          actorAccess: maintainer,
          commentBody,
          reviewState,
        }),
      ).toEqual({
        allowed: true,
        reason: 'revision_requested',
        reworkLeft: 1,
        trigger,
      });
    },
  );

  it('fails closed at the revision cap and rejects unsupported rework budgets', () => {
    expect(
      evaluateRevisionRequest({
        phase: 'spec_pr_open',
        reworkLeft: 0,
        maxRework: 2,
        actorAccess: maintainer,
        commentBody: '/aidevos revise',
      }),
    ).toEqual({
      allowed: false,
      reason: 'revision_cap_exhausted',
      reworkLeft: 0,
    });
    expect(
      evaluateRevisionRequest({
        phase: 'spec_pr_open',
        reworkLeft: 3,
        maxRework: 3,
        actorAccess: maintainer,
        reviewState: 'changes_requested',
      }),
    ).toMatchObject({ allowed: false, reason: 'invalid_rework_state' });
  });

  it('requires an active Spec PR and a verified maintainer trigger', () => {
    expect(
      evaluateRevisionRequest({
        phase: 'superseding',
        reworkLeft: 2,
        maxRework: 2,
        actorAccess: maintainer,
        commentBody: '/aidevos revise',
      }),
    ).toMatchObject({ allowed: false, reason: 'spec_pr_not_active' });
    expect(
      evaluateRevisionRequest({
        phase: 'spec_pr_open',
        reworkLeft: 2,
        maxRework: 2,
        actorAccess: reporter,
        reviewState: 'changes_requested',
      }),
    ).toMatchObject({ allowed: false, reason: 'maintainer_confirmation_required' });
    expect(
      evaluateRevisionRequest({
        phase: 'spec_pr_open',
        reworkLeft: 2,
        maxRework: 2,
        actorAccess: maintainer,
        commentBody: 'please revise this',
      }),
    ).toMatchObject({ allowed: false, reason: 'unsupported_revision_trigger' });
  });
});

describe('031a Spec PR supersession', () => {
  it('plans g1 to g2 and returns a capped, secret-redacted review summary', () => {
    const reviewThreads = [
      createReviewThread(1, 'fix the invariant ghp_publicfeedbacktoken'),
      createReviewThread(2, '<!-- private note --> clarify the failure mode'),
    ];
    const originalThreads = structuredClone(reviewThreads);

    const result = planSpecPrSupersession({
      currentReviewState: 'open',
      generation: 1,
      reworkLeft: 2,
      reviewThreads,
    });

    expect(result).toMatchObject({
      allowed: true,
      reason: 'supersession_planned',
      generation: 1,
      nextGeneration: 2,
      reworkLeft: 1,
    });
    expect(result.allowed && result.feedbackSummary).toContain('[REDACTED]');
    expect(result.allowed && result.feedbackSummary).not.toContain('ghp_publicfeedbacktoken');
    expect(result.allowed && result.feedbackSummary).not.toContain('private note');
    expect(result.allowed && result.reviewThreads[0]?.body).toBe(
      'fix the invariant [REDACTED]',
    );
    expect(reviewThreads).toEqual(originalThreads);
  });

  it('keeps only the configured maximum number of recent review threads', () => {
    const reviewThreads = Array.from({ length: 40 }, (_, index) =>
      createReviewThread(index),
    );
    const result = planSpecPrSupersession({
      currentReviewState: 'open',
      generation: 1,
      reworkLeft: 1,
      reviewThreads,
    });

    expect(result.allowed && result.reviewThreads).toHaveLength(
      DEFAULT_MAX_REVIEW_THREADS,
    );
    expect(result.allowed && result.reviewThreads[0]?.id).toBe('thread-10');
    expect(result.allowed && result.feedbackTruncated).toBe(true);
  });

  it('fails closed when g1 merges before the supersession close', () => {
    expect(
      planSpecPrSupersession({
        currentReviewState: 'merged',
        generation: 1,
        reworkLeft: 1,
        reviewThreads: [],
      }),
    ).toEqual({
      allowed: false,
      reason: 'close_merge_race_detected',
    });
  });

  it('rejects exhausted or invalid rework budgets before planning', () => {
    expect(
      planSpecPrSupersession({
        currentReviewState: 'open',
        generation: 1,
        reworkLeft: 0,
        reviewThreads: [],
      }),
    ).toEqual({ allowed: false, reason: 'revision_cap_exhausted' });
    expect(
      planSpecPrSupersession({
        currentReviewState: 'open',
        generation: 1,
        reworkLeft: 3,
        maxRework: 3,
        reviewThreads: [],
      }),
    ).toEqual({ allowed: false, reason: 'invalid_rework_state' });
  });
});

describe('031a cryptographic landing proof', () => {
  const reservedChangeKey = '031a-clarification-supersession-and-landing-proof';
  const proposalPath = `openspec/changes/${reservedChangeKey}/proposal.md`;
  const tasksPath = `openspec/changes/${reservedChangeKey}/tasks.md`;
  const proposalSha = 'a'.repeat(64);
  const tasksSha = 'b'.repeat(64);
  const attestedBundleSha = 'c'.repeat(64);

  function landingInput(
    overrides: Partial<Parameters<typeof verifySpecLandingProof>[0]> = {},
  ): Parameters<typeof verifySpecLandingProof>[0] {
    return {
      capabilities: { supportsProtectedLandingProof: true },
      targetRef: 'refs/heads/main',
      defaultBranch: 'main',
      reservedChangeKey,
      landingFiles: [
        { path: proposalPath, sha256: proposalSha },
        { path: tasksPath, sha256: tasksSha },
      ],
      attestedFiles: [
        { path: proposalPath, sha256: proposalSha },
        { path: tasksPath, sha256: tasksSha },
      ],
      landingBundleSha: attestedBundleSha,
      attestedBundleSha,
      ...overrides,
    };
  }

  it('accepts an exact protected landing tree and bundle', () => {
    expect(verifySpecLandingProof(landingInput())).toEqual({
      verified: true,
      reason: 'verified',
      violations: [],
    });
  });

  it.each([
    [
      'unsupported capability',
      landingInput({ capabilities: { supportsProtectedLandingProof: false } }),
      'protected_landing_proof_unsupported',
    ],
    [
      'wrong target ref',
      landingInput({ targetRef: 'refs/heads/release' }),
      'target_ref_mismatch',
    ],
    [
      'tampered file hash',
      landingInput({
        landingFiles: [
          { path: proposalPath, sha256: 'd'.repeat(64) },
          { path: tasksPath, sha256: tasksSha },
        ],
      }),
      'file_hash_mismatch',
    ],
    [
      'tampered squash bundle',
      landingInput({ landingBundleSha: 'e'.repeat(64) }),
      'bundle_sha_mismatch',
    ],
    [
      'extra landing file',
      landingInput({
        landingFiles: [
          { path: proposalPath, sha256: proposalSha },
          { path: tasksPath, sha256: tasksSha },
          {
            path: `openspec/changes/${reservedChangeKey}/extra.md`,
            sha256: 'f'.repeat(64),
          },
        ],
      }),
      'unexpected_landing_file',
    ],
    [
      'missing landing file',
      landingInput({
        landingFiles: [{ path: proposalPath, sha256: proposalSha }],
      }),
      'missing_landing_file',
    ],
    [
      'unsafe path',
      landingInput({
        landingFiles: [
          {
            path: `openspec/changes/${reservedChangeKey}/../escape.md`,
            sha256: proposalSha,
          },
        ],
      }),
      'invalid_file_path',
    ],
    [
      'malformed file hash',
      landingInput({
        landingFiles: [
          { path: proposalPath, sha256: 'not-a-sha' },
          { path: tasksPath, sha256: tasksSha },
        ],
      }),
      'invalid_file_hash',
    ],
  ])('rejects %s with structured violations', (_name, input, expectedCode) => {
    const result = verifySpecLandingProof(input);
    expect(result.verified).toBe(false);
    expect(result.reason).toBe(expectedCode);
    expect(result.violations.map((violation) => violation.code)).toContain(
      expectedCode,
    );
  });
});
