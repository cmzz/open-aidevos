import crypto from 'node:crypto';
import type {
  ForgeActor,
  ForgeActorAccess,
  ForgeEvent,
  ForgeIssue,
  ForgeIssueComment,
  RepoRef,
} from '@aidevos-open/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MAX_ISSUE_COMMENTS,
  DEFAULT_MAX_ISSUE_SNAPSHOT_BYTES,
  buildUntrustedIssueSnapshot,
  evaluateIssueIntakeAdmission,
} from './index.js';

const repo: RepoRef = {
  forgeKind: 'github',
  instance: 'github.example',
  id: 'acme/api',
};

function createActor(overrides: Partial<ForgeActor> = {}): ForgeActor {
  return {
    login: 'maintainer',
    id: 101,
    actorType: 'human',
    ...overrides,
  };
}

function createAccess(overrides: Partial<ForgeActorAccess> = {}): ForgeActorAccess {
  return {
    ...createActor(),
    permission: 'maintain',
    ...overrides,
  };
}

function createEvent(overrides: Partial<ForgeEvent> = {}): ForgeEvent {
  return {
    deliveryId: 'delivery-1',
    forgeKind: 'github',
    instance: 'github.example',
    repoId: 'acme/api',
    type: 'issue_labeled',
    actor: createActor(),
    issueNumber: '42',
    labelName: 'aidevos/triage',
    ...overrides,
  };
}

function createIssue(overrides: Partial<ForgeIssue> = {}): ForgeIssue {
  return {
    number: '42',
    title: 'API health check',
    body: 'The health response omits uptime.',
    state: 'open',
    author: createActor({ login: 'reporter', actorType: 'human' }),
    labels: ['bug'],
    url: 'https://forge.example/acme/api/issues/42',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function createComment(index: number, body = `comment ${index}`): ForgeIssueComment {
  return {
    id: `comment-${index}`,
    body,
    author: createActor({ login: `author-${index}` }),
    url: `https://forge.example/acme/api/issues/42#comment-${index}`,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
    authorAssociation: 'CONTRIBUTOR',
  };
}

describe('030a1 issue intake admission', () => {
  it.each([
    ['aidevos/triage', 'triage' as const],
    ['aidevos/spec', 'author_spec' as const],
    ['aidevos/auto-impl', 'request_auto_impl' as const],
  ])('classifies the %s label as %s for verified maintainers', async (labelName, action) => {
    const actorAccess = createAccess();
    const readActorAccess = vi.fn(async () => actorAccess);
    const result = await evaluateIssueIntakeAdmission({
      event: createEvent({ labelName }),
      repo,
      adapter: { readActorAccess },
    });

    expect(result).toEqual({
      allowed: true,
      action,
      reason: 'admitted',
      actorAccess,
    });
    expect(readActorAccess).toHaveBeenCalledWith(repo, createEvent().actor);
  });

  it.each([
    ['  /AiDeVoS tRiAgE  ', 'triage' as const],
    ['details\n/AIDEVOS SPEC\nmore details', 'author_spec' as const],
  ])('recognizes only trimmed, case-insensitive command lines', async (commentBody, action) => {
    const actorAccess = createAccess();
    const result = await evaluateIssueIntakeAdmission({
      event: createEvent({
        type: 'issue_comment_created',
        labelName: undefined,
        commentBody,
      }),
      repo,
      adapter: { readActorAccess: async () => actorAccess },
    });

    expect(result).toMatchObject({
      allowed: true,
      action,
      reason: 'admitted',
      actorAccess,
    });
  });

  it('rejects unknown labels, embedded commands, ambiguous commands, and unrelated events', async () => {
    const readActorAccess = vi.fn(async () => createAccess());
    const adapter = { readActorAccess };

    await expect(
      evaluateIssueIntakeAdmission({
        event: createEvent({ labelName: 'triage' }),
        repo,
        adapter,
      }),
    ).resolves.toEqual({ allowed: false, reason: 'unsupported_label' });

    await expect(
      evaluateIssueIntakeAdmission({
        event: createEvent({ labelName: 'toString' }),
        repo,
        adapter,
      }),
    ).resolves.toEqual({ allowed: false, reason: 'unsupported_label' });

    await expect(
      evaluateIssueIntakeAdmission({
        event: createEvent({
          type: 'issue_comment_created',
          labelName: undefined,
          commentBody: 'please /aidevos triage now',
        }),
        repo,
        adapter,
      }),
    ).resolves.toEqual({ allowed: false, reason: 'unsupported_comment_command' });

    await expect(
      evaluateIssueIntakeAdmission({
        event: createEvent({
          type: 'issue_comment_created',
          labelName: undefined,
          commentBody: '/aidevos triage\n/aidevos spec',
        }),
        repo,
        adapter,
      }),
    ).resolves.toEqual({ allowed: false, reason: 'ambiguous_comment_command' });

    await expect(
      evaluateIssueIntakeAdmission({
        event: createEvent({ type: 'push', labelName: undefined }),
        repo,
        adapter,
      }),
    ).resolves.toEqual({ allowed: false, reason: 'unsupported_event' });

    expect(readActorAccess).not.toHaveBeenCalled();
  });

  it('rejects unsolicited issue_opened events unless automatic triage is explicitly enabled', async () => {
    const actorAccess = createAccess();
    const readActorAccess = vi.fn(async () => actorAccess);
    const adapter = { readActorAccess };
    const event = createEvent({ type: 'issue_opened', labelName: undefined });

    await expect(
      evaluateIssueIntakeAdmission({ event, repo, adapter }),
    ).resolves.toEqual({
      allowed: false,
      reason: 'unsolicited_issue_opened',
    });
    expect(readActorAccess).not.toHaveBeenCalled();

    await expect(
      evaluateIssueIntakeAdmission({
        event,
        repo,
        adapter,
        allowAutoTriageOnOpen: true,
      }),
    ).resolves.toEqual({
      allowed: true,
      action: 'triage',
      reason: 'admitted',
      actorAccess,
    });
  });

  it('rejects duplicate active spec authoring before requesting actor access', async () => {
    const readActorAccess = vi.fn(async () => createAccess());
    const result = await evaluateIssueIntakeAdmission({
      event: createEvent(),
      repo,
      adapter: { readActorAccess },
      hasActiveSpecAuthoringRun: true,
    });

    expect(result).toEqual({
      allowed: false,
      reason: 'active_spec_authoring_run_exists',
    });
    expect(readActorAccess).not.toHaveBeenCalled();
  });

  it.each([
    ['bot', 'maintain'],
    ['app', 'admin'],
    ['unknown', 'write'],
  ] as const)('rejects %s actors even with %s permission', async (actorType, permission) => {
    const actorAccess = createAccess({ actorType, permission });
    const result = await evaluateIssueIntakeAdmission({
      event: createEvent(),
      repo,
      adapter: { readActorAccess: async () => actorAccess },
    });

    expect(result).toEqual({
      allowed: false,
      reason: 'untrusted_actor',
      actorAccess,
    });
  });

  it.each(['triage', 'read', 'none', 'unknown'] as const)(
    'rejects human actors with %s permission',
    async (permission) => {
      const actorAccess = createAccess({ permission });
      const result = await evaluateIssueIntakeAdmission({
        event: createEvent(),
        repo,
        adapter: { readActorAccess: async () => actorAccess },
      });

      expect(result).toEqual({
        allowed: false,
        reason: 'insufficient_permission',
        actorAccess,
      });
    },
  );

  it('fails closed for missing actors, missing access support, and failed access lookups', async () => {
    await expect(
      evaluateIssueIntakeAdmission({
        event: createEvent({ actor: undefined }),
        repo,
        adapter: {
          readActorAccess: vi.fn(async () => createAccess()),
        },
      }),
    ).resolves.toEqual({ allowed: false, reason: 'missing_actor' });

    await expect(
      evaluateIssueIntakeAdmission({
        event: createEvent(),
        repo,
        adapter: {},
      }),
    ).resolves.toEqual({ allowed: false, reason: 'actor_access_unavailable' });

    await expect(
      evaluateIssueIntakeAdmission({
        event: createEvent(),
        repo,
        adapter: {
          readActorAccess: async () => {
            throw new Error('forge unavailable');
          },
        },
      }),
    ).resolves.toEqual({ allowed: false, reason: 'actor_access_lookup_failed' });
  });
});

describe('030a1 untrusted issue snapshot', () => {
  it('strips hidden comments and redacts every supported secret pattern', () => {
    const snapshot = buildUntrustedIssueSnapshot({
      issue: createIssue({
        title: 'Title <!-- hidden title -->',
        body: [
          'ghp_abcdefghijk',
          'github_pat_abcdefghijk',
          'glpat-abcdefghijk',
          'sk-abcdefghijk',
          'Bearer abc.def-ghi',
          'before <!-- hidden\nbody --> after',
        ].join('\n'),
      }),
      comments: [
        createComment(1, 'comment <!-- hidden comment --> ghp_commentsecret'),
      ],
    });

    expect(snapshot.title).toBe('Title ');
    expect(snapshot.body).toBe(
      [
        '[REDACTED]',
        '[REDACTED]',
        '[REDACTED]',
        '[REDACTED]',
        '[REDACTED]',
        'before  after',
      ].join('\n'),
    );
    expect(snapshot.comments[0]?.body).toBe('comment  [REDACTED]');
    expect(snapshot.hiddenCommentsStripped).toBe(true);
    expect(snapshot.secretsRedacted).toBe(true);
  });

  it('keeps the 30 most recent comments in input order without mutating inputs', () => {
    const comments = Array.from({ length: 35 }, (_, index) => createComment(index));
    const originalComments = structuredClone(comments);

    const snapshot = buildUntrustedIssueSnapshot({
      issue: createIssue(),
      comments,
    });

    expect(snapshot.comments.map((comment) => comment.id)).toEqual(
      comments.slice(5).map((comment) => comment.id),
    );
    expect(snapshot.comments).toHaveLength(DEFAULT_MAX_ISSUE_COMMENTS);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.byteLength).toBeLessThanOrEqual(DEFAULT_MAX_ISSUE_SNAPSHOT_BYTES);
    expect(comments).toEqual(originalComments);
  });

  it('selects comments by timestamp while preserving input order', () => {
    const oldest = createComment(1);
    const newest = createComment(2);
    const middle = createComment(3);

    const snapshot = buildUntrustedIssueSnapshot({
      issue: createIssue(),
      comments: [oldest, newest, middle],
      maxComments: 2,
    });

    expect(snapshot.comments.map((comment) => comment.id)).toEqual([
      newest.id,
      middle.id,
    ]);
  });

  it('enforces custom comment and UTF-8 byte limits with safe truncation', () => {
    const comments = [createComment(1, 'first'), createComment(2, 'second')];
    const snapshot = buildUntrustedIssueSnapshot({
      issue: createIssue({
        title: 'é'.repeat(80),
        body: 'boundary'.repeat(80),
      }),
      comments,
      maxComments: 1,
      maxBytes: 420,
    });

    expect(snapshot.comments.map((comment) => comment.id)).toEqual(['comment-2']);
    expect(snapshot.byteLength).toBeLessThanOrEqual(420);
    expect(snapshot.truncated).toBe(true);
    expect(snapshot.title).not.toContain('\uFFFD');
  });

  it('computes deterministic SHA-256 over canonical sanitized snapshot content', () => {
    const input = {
      issue: createIssue({ body: 'stable body' }),
      comments: [createComment(1, 'stable comment')],
    };
    const first = buildUntrustedIssueSnapshot(input);
    const second = buildUntrustedIssueSnapshot(input);
    const changed = buildUntrustedIssueSnapshot({
      issue: createIssue({ body: 'changed body' }),
      comments: [createComment(1, 'stable comment')],
    });

    expect(first.snapshotSha).toBe(second.snapshotSha);
    expect(first.snapshotSha).toMatch(/^[a-f0-9]{64}$/);
    expect(first.snapshotSha).not.toBe(changed.snapshotSha);
    expect(first.snapshotSha).not.toBe(
      crypto.createHash('sha256').update('stable body').digest('hex'),
    );
  });

  it('validates optional limits and rejects an envelope that cannot fit', () => {
    expect(() =>
      buildUntrustedIssueSnapshot({
        issue: createIssue(),
        comments: [],
        maxComments: -1,
      }),
    ).toThrow(RangeError);
    expect(() =>
      buildUntrustedIssueSnapshot({
        issue: createIssue(),
        comments: [],
        maxBytes: 1.5,
      }),
    ).toThrow(RangeError);
    expect(() =>
      buildUntrustedIssueSnapshot({
        issue: createIssue(),
        comments: [],
        maxBytes: 1,
      }),
    ).toThrow('maxBytes is too small');
  });

  it('exposes both modules through the package entry point', () => {
    expect(typeof evaluateIssueIntakeAdmission).toBe('function');
    expect(typeof buildUntrustedIssueSnapshot).toBe('function');
    expect(DEFAULT_MAX_ISSUE_COMMENTS).toBe(30);
    expect(DEFAULT_MAX_ISSUE_SNAPSHOT_BYTES).toBe(65_536);
  });
});
