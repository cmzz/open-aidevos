import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatCollapsedLocaleBadge,
} from './components/shell/AppShell';
import {
  getDiffLineAnchors,
  groupReviewComments,
} from './components/domain/UnifiedDiffViewer';
import {
  normalizeAntiSlopGates,
} from './features/issues/IssuesPage';
import {
  partitionActionInbox,
  partitionInboxItems,
} from './features/reviews/ReviewQueuePage';
import { createApiClient } from './lib/api';
import { enUS } from './lib/locales/en-US';
import { zhCN } from './lib/locales/zh-CN';
import type {
  IssueIntake,
  ParsedDiffFile,
  ReviewComment,
  RunSummary,
} from './lib/types';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeIntake(id: string, phase: string): IssueIntake {
  return {
    id,
    issueNumber: id,
    issueUrl: null,
    title: `Issue ${id}`,
    reservedChangeKey: `issue-${id}`,
    profile: 'feature',
    phase,
    autoImplRequested: false,
  };
}

function makeRun(id: string, runKind: string, state = 'awaiting_review'): RunSummary {
  return {
    id,
    projectId: 'project-1',
    specChangeKey: `change-${id}`,
    runKind,
    state,
    generation: 1,
    sourceRef: 'refs/heads/main',
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
    diffSha: 'c'.repeat(64),
    createdAt: '2026-12-03T00:00:00.000Z',
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('collaboration API client', () => {
  it('uses the declared project, spec-file, and run-comment contracts', async () => {
    const intake = makeIntake('intake-1', 'spec_authoring');
    const comment: ReviewComment = {
      id: 'comment-1',
      runId: 'run-1',
      generation: 2,
      filePath: 'src/app.ts',
      lineNumber: 12,
      body: 'Please clarify this branch.',
      authorSubject: 'reviewer@example.test',
      createdAt: '2026-12-03T01:00:00.000Z',
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/issue-intakes')) return jsonResponse({ intake }, 201);
      if (url.endsWith('/issue-intakes/intake-1/clarify')) return jsonResponse({ intake });
      if (url.endsWith('/issue-intakes/intake-1/revise-spec')) return jsonResponse({ intake });
      if (url.endsWith('/specs/spec-1/files')) {
        return jsonResponse({
          specId: 'spec-1',
          changeKey: intake.reservedChangeKey,
          revision: 1,
          files: [{ path: 'proposal.md', content: '# Proposal' }],
        });
      }
      if (url.endsWith('/runs/run-1/comments') && init?.method === 'POST') {
        return jsonResponse({ comment }, 201);
      }
      if (url.includes('/runs/run-1/comments?generation=')) {
        return jsonResponse({ runId: 'run-1', comments: [comment] });
      }
      return jsonResponse({ ok: true, commentsAdded: 1 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    const topicInput = {
      title: 'Direct topic',
      body: 'Grounded requirements',
      profile: 'feature' as const,
      autoImplRequested: true,
    };
    await expect(api.createTopicIntake('project-1', topicInput)).resolves.toEqual(intake);
    await expect(
      api.clarifyIssueIntake('project-1', 'intake-1', {
        answers: [{ question: 'Expected behavior?', answer: 'Fail closed.' }],
      }),
    ).resolves.toEqual(intake);
    await expect(
      api.reviseSpecIntake('project-1', 'intake-1', { feedback: 'Tighten target paths.' }),
    ).resolves.toEqual(intake);
    await expect(api.getSpecFiles('project-1', 'spec-1')).resolves.toEqual({
      specId: 'spec-1',
      changeKey: intake.reservedChangeKey,
      revision: 1,
      files: [{ path: 'proposal.md', content: '# Proposal' }],
    });
    await expect(api.listRunComments('run-1', 2)).resolves.toEqual([comment]);
    await expect(
      api.addRunComment('run-1', {
        generation: 2,
        filePath: 'src/app.ts',
        lineNumber: 12,
        body: 'Please clarify this branch.',
      }),
    ).resolves.toEqual(comment);
    await expect(
      api.requestRunChanges('run-1', {
        expectedGeneration: 2,
        expectedHeadSha: 'b'.repeat(40),
        expectedDiffSha: 'c'.repeat(64),
        summary: 'Address the requested behavior.',
        comments: [{ filePath: 'src/app.ts', lineNumber: 12, body: 'Clarify this branch.' }],
      }),
    ).resolves.toEqual({ ok: true, commentsAdded: 1 });

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      ['/api/v1/projects/project-1/issue-intakes', 'POST'],
      ['/api/v1/projects/project-1/issue-intakes/intake-1/clarify', 'POST'],
      ['/api/v1/projects/project-1/issue-intakes/intake-1/revise-spec', 'POST'],
      ['/api/v1/projects/project-1/specs/spec-1/files', 'GET'],
      ['/api/v1/runs/run-1/comments?generation=2', undefined],
      ['/api/v1/runs/run-1/comments', 'POST'],
      ['/api/v1/runs/run-1/request-changes', 'POST'],
    ]);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(topicInput);
    expect(JSON.parse(String(fetchMock.mock.calls[5]?.[1]?.body))).toEqual({
      generation: 2,
      filePath: 'src/app.ts',
      lineNumber: 12,
      body: 'Please clarify this branch.',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[6]?.[1]?.body))).toMatchObject({
      expectedGeneration: 2,
      expectedHeadSha: 'b'.repeat(40),
      expectedDiffSha: 'c'.repeat(64),
    });
  });
});

describe('collaboration workbench helpers', () => {
  it('partitions clarifications, draft specs, and implementation reviews', () => {
    const partitions = partitionActionInbox({
      issueIntakes: [
        makeIntake('clarify', 'awaiting_clarification'),
        makeIntake('draft', 'spec_pr_open'),
        makeIntake('other', 'investigating'),
      ],
      runs: [
        makeRun('spec-run', 'spec_authoring'),
        makeRun('impl-run', 'implementation'),
        makeRun('done-run', 'implementation', 'published'),
      ],
    });

    expect(partitions.clarifications.map((intake) => intake.id)).toEqual(['clarify']);
    expect(partitions.draftSpecIntakes.map((intake) => intake.id)).toEqual(['draft']);
    expect(partitions.draftSpecRuns.map((run) => run.id)).toEqual(['spec-run']);
    expect(partitions.codeReviewRuns.map((run) => run.id)).toEqual(['impl-run']);
    expect(partitionInboxItems).toBe(partitionActionInbox);
  });

  it('normalizes seven anti-slop gates from object and array metadata', () => {
    const objectStates = normalizeAntiSlopGates({
      antiSlopGates: {
        scopeLock: true,
        grounding: 'pass',
        acceptanceCriteria: false,
        noRawSecrets: 'blocked',
        specCrossReview: 'pending',
      },
    });
    expect(objectStates).toHaveLength(7);
    expect(objectStates.map((gate) => gate.status)).toEqual([
      'pass',
      'pass',
      'fail',
      'fail',
      'pending',
      'pending',
      'pending',
    ]);

    const arrayStates = normalizeAntiSlopGates({
      antiSlopChecks: [
        { id: 'spec-size-budget', status: 'ready' },
        { key: 'spec-cross-review', passed: true },
      ],
    });
    expect(arrayStates.find((gate) => gate.key === 'spec-size-budget')?.status).toBe('pass');
    expect(arrayStates.find((gate) => gate.key === 'spec-cross-review')?.status).toBe('pass');
  });

  it('groups comments and assigns stable diff line anchors', () => {
    const comments: ReviewComment[] = [
      {
        id: 'one',
        runId: 'run-1',
        generation: 1,
        filePath: 'src/app.ts',
        lineNumber: 8,
        body: 'First',
        authorSubject: 'a',
        createdAt: '2026-12-03T00:00:00.000Z',
      },
      {
        id: 'two',
        runId: 'run-1',
        generation: 1,
        filePath: 'src/app.ts',
        lineNumber: 8,
        body: 'Second',
        authorSubject: 'b',
        createdAt: '2026-12-03T00:01:00.000Z',
      },
    ];
    expect(groupReviewComments(comments)).toEqual({
      'src/app.ts:8': comments,
    });

    const file: ParsedDiffFile = {
      oldPath: 'src/app.ts',
      newPath: 'src/app.ts',
      additions: 1,
      deletions: 1,
      hunks: [
        {
          header: '@@ -7,3 +7,3 @@',
          lines: [
            { kind: 'context', content: 'old context' },
            { kind: 'del', content: 'removed' },
            { kind: 'add', content: 'added' },
          ],
        },
      ],
    };
    expect(getDiffLineAnchors(file).map((anchor) => anchor.lineNumber)).toEqual([7, 8, 8]);
  });

  it('formats a single-line collapsed locale badge', () => {
    expect(formatCollapsedLocaleBadge('zh-CN')).toBe('中');
    expect(formatCollapsedLocaleBadge('en-US')).toBe('EN');
  });
});

describe('bilingual and visual QA invariants', () => {
  it('keeps en-US and zh-CN message catalogs exactly paired', () => {
    expect(Object.keys(zhCN).sort()).toEqual(Object.keys(enUS).sort());
    expect(Object.values(zhCN).every((value) => value.trim().length > 0)).toBe(true);
  });

  it('accepts lowercase-s secret refs and constrains Wire API to supported values', () => {
    const currentFile = fileURLToPath(import.meta.url);
    const settingsPath = path.resolve(
      path.dirname(currentFile),
      'features/settings/SettingsLayout.tsx',
    );
    const source = readFileSync(settingsPath, 'utf8');
    const patternMatch = source.match(/pattern="([^"]+)"/);
    expect(patternMatch?.[1]).toBe('^(env|vault|kms)://[^\\s]+$');
    const secretRefPattern = new RegExp(patternMatch?.[1] ?? '$^');
    expect(secretRefPattern.test('vault://projects/settings')).toBe(true);
    expect(secretRefPattern.test('vault://projects/not valid')).toBe(false);
    expect(source).toContain('<Select');
    expect(source).toContain('<option value="responses">responses</option>');
    expect(source).toContain('<option value="chat">chat</option>');
    expect(source).toContain("variant={locale === 'zh-CN' ? 'primary' : 'secondary'}");
    expect(source).toContain("variant={locale === 'en-US' ? 'primary' : 'secondary'}");
  });
});
