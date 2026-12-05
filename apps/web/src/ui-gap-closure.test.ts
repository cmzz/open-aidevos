import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractAntiLazinessChecks,
  extractAntiLazinessViolations,
  extractAuditorView,
  extractCriteriaVerdicts,
} from './auditor-view';
import {
  buildBatchDispatchPayload,
  supportsReviewerModelOverride,
} from './features/specs/dispatch-payload';
import { createApiClient } from './lib/api';
import { parseSseEventEnvelope } from './lib/workspace';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('issue and platform API gap closures', () => {
  it('enqueues spec authoring by default when triggering an issue action', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await api.triggerIssueAction('project-1', '42', 'triage');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/projects/project-1/issue-intakes/42/triage');
    const init = fetchMock.mock.calls[0]?.[1] ?? {};
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ enqueueSpecAuthoring: true });
  });

  it('honors explicit issue action options', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await api.triggerIssueAction('project-1', '42', 'author-spec', {
      enqueueSpecAuthoring: false,
      title: 'Scoped title',
    });

    const init = fetchMock.mock.calls[0]?.[1] ?? {};
    expect(JSON.parse(String(init.body))).toEqual({
      enqueueSpecAuthoring: false,
      title: 'Scoped title',
    });
  });

  it('posts child objects to the issue decompose endpoint using the intake UUID', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse({ intake: {}, plan: { children: [] }, linkedSpecs: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));
    const intakeId = '0190c7e8-7e8c-7c5b-a1f4-2f6d4f4a1001';

    await api.decomposeIssueIntake('project-1', intakeId, [
      { title: 'Child A' },
      { title: 'Child B', slug: 'child-b' },
    ]);

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `/api/v1/projects/project-1/issue-intakes/${intakeId}/decompose`,
    );
    const init = fetchMock.mock.calls[0]?.[1] ?? {};
    expect(JSON.parse(String(init.body))).toEqual({
      children: [
        { title: 'Child A' },
        { title: 'Child B', slug: 'child-b' },
      ],
    });
  });

  it('publishes approved runs immediately with exact-SHA bindings', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await api.decideRun('run-1', true, {
      expectedGeneration: 3,
      expectedHeadSha: 'a'.repeat(40),
      expectedDiffSha: 'b'.repeat(64),
      publishNow: true,
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/runs/run-1/approve');
    const init = fetchMock.mock.calls[0]?.[1] ?? {};
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      expectedGeneration: 3,
      expectedHeadSha: 'a'.repeat(40),
      expectedDiffSha: 'b'.repeat(64),
      publishNow: true,
    });
  });

  it('hydrates persisted run logs from the run logs endpoint', async () => {
    const entries = [
      { timestamp: '2026-12-03T10:00:00.000Z', stage: 'agent:start', chunk: 'Started agent' },
    ];
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ entries }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await expect(api.getRunLogs('run-1')).resolves.toEqual(entries);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/runs/run-1/logs');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBeUndefined();
  });

  it('posts lease reaping and template validation requests', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
      url.endsWith('/reap-leases')
        ? jsonResponse({ reapedTaskIds: ['task-1'], pgReaped: 2 })
        : jsonResponse({
            valid: true,
            slug: 'verified-flow',
            version: 1,
            definitionSha: 'a'.repeat(64),
            entryNodeKeys: ['start'],
            topologicalOrder: ['start', 'verify'],
          }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await api.reapExpiredLeases();
    await api.validateTemplate({ name: 'Verified Flow', nodes: [], edges: [] });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/admin/reap-leases');
    expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] ?? {}).body))).toEqual({});
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/templates/validate');
    expect(JSON.parse(String((fetchMock.mock.calls[1]?.[1] ?? {}).body))).toEqual({
      name: 'Verified Flow',
      nodes: [],
      edges: [],
    });
  });

  it('serializes batch model and backend overrides as canonical dispatch fields', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ runs: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await api.dispatchBatch({
      projectId: 'project-1',
      specIds: ['spec-1', 'spec-2'],
      templateSlug: 'cross-model-hardening',
      backendOverride: 'codex',
      modelOverride: '1zheai/mimo-v2.6-pro',
      reviewerModel: 'auto/gpt-5.6-sol',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/batches');
    const init = fetchMock.mock.calls[0]?.[1] ?? {};
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      projectId: 'project-1',
      specIds: ['spec-1', 'spec-2'],
      templateSlug: 'cross-model-hardening',
      agentBackend: 'codex',
      agentModel: '1zheai/mimo-v2.6-pro',
      reviewerModel: 'auto/gpt-5.6-sol',
    });
  });

  it('forwards gateway and wire API routing fields on batch dispatch', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse({ runs: [] }));
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({ ...extra }));

    await api.dispatchBatch({
      projectId: 'project-1',
      specIds: ['spec-1'],
      templateSlug: 'cross-model-hardening',
      backendOverride: 'codex',
      modelOverride: '1zheai/mimo-v2.6-pro',
      reviewerModel: 'auto/gpt-5.6-sol',
      gatewayRoute: '/routes/implement-primary',
      wireApi: 'responses',
      reviewerGatewayRoute: '/routes/reviewer-independent',
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/batches');
    const init = fetchMock.mock.calls[0]?.[1] ?? {};
    expect(JSON.parse(String(init.body))).toEqual({
      projectId: 'project-1',
      specIds: ['spec-1'],
      templateSlug: 'cross-model-hardening',
      agentBackend: 'codex',
      agentModel: '1zheai/mimo-v2.6-pro',
      reviewerModel: 'auto/gpt-5.6-sol',
      gatewayRoute: '/routes/implement-primary',
      wireApi: 'responses',
      reviewerGatewayRoute: '/routes/reviewer-independent',
    });
  });

  it('requests inbox triage through the authenticated API client', async () => {
    const response = {
      items: [],
      summary: { openDefects: 0, pendingConfirmations: 0, total: 0 },
    };
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => jsonResponse(response));
    vi.stubGlobal('fetch', fetchMock);
    const api = createApiClient((extra) => ({
      ...extra,
      Authorization: 'Bearer test-token',
    }));

    await expect(api.listInboxTriage()).resolves.toEqual(response);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/inbox/triage');
    const init = fetchMock.mock.calls[0]?.[1] ?? {};
    expect(init.method).toBe('GET');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer test-token' });
  });
});

describe('SSE event envelope parsing', () => {
  it('unwraps nested task log payloads', () => {
    expect(
      parseSseEventEnvelope(
        JSON.stringify({
          type: 'task_log',
          payload: {
            runId: 'run-1',
            stage: 'agent:start',
            chunk: 'Started agent',
          },
          timestamp: '2026-12-03T10:00:00.000Z',
        }),
      ),
    ).toEqual({
      runId: 'run-1',
      stage: 'agent:start',
      chunk: 'Started agent',
    });
  });
});

describe('batch dispatch payload construction', () => {
  it('supports reviewer model overrides only for cross-model hardening', () => {
    expect(supportsReviewerModelOverride('cross-model-hardening')).toBe(true);
    expect(supportsReviewerModelOverride('standard-feature')).toBe(false);
  });

  it('includes trimmed reviewer model overrides for cross-model hardening', () => {
    expect(
      buildBatchDispatchPayload({
        projectId: 'project-1',
        specIds: ['spec-1', 'spec-2'],
        templateSlug: 'cross-model-hardening',
        backendOverride: ' codex ',
        modelOverride: ' 1zheai/mimo-v2.6-pro ',
        reviewerModelOverride: ' auto/gpt-5.6-sol ',
      }),
    ).toStrictEqual({
      projectId: 'project-1',
      specIds: ['spec-1', 'spec-2'],
      templateSlug: 'cross-model-hardening',
      backendOverride: 'codex',
      modelOverride: '1zheai/mimo-v2.6-pro',
      reviewerModel: 'auto/gpt-5.6-sol',
    });
  });

  it('forwards gateway and wire API overrides in the dispatch payload', () => {
    expect(
      buildBatchDispatchPayload({
        projectId: 'project-1',
        specIds: ['spec-1'],
        templateSlug: 'cross-model-hardening',
        backendOverride: 'codex',
        modelOverride: 'model-a',
        reviewerModelOverride: 'review-model',
        gatewayRoute: ' /routes/implement-primary ',
        wireApi: ' responses ',
        reviewerGatewayRoute: ' /routes/reviewer-independent ',
      }),
    ).toStrictEqual({
      projectId: 'project-1',
      specIds: ['spec-1'],
      templateSlug: 'cross-model-hardening',
      backendOverride: 'codex',
      modelOverride: 'model-a',
      reviewerModel: 'review-model',
      gatewayRoute: '/routes/implement-primary',
      wireApi: 'responses',
      reviewerGatewayRoute: '/routes/reviewer-independent',
    });
  });

  it('omits blank overrides and strips unsupported reviewer models', () => {
    expect(
      buildBatchDispatchPayload({
        projectId: 'project-1',
        specIds: ['spec-1'],
        templateSlug: 'cross-model-hardening',
        backendOverride: '   ',
        modelOverride: '\t',
        reviewerModelOverride: ' ',
      }),
    ).toStrictEqual({
      projectId: 'project-1',
      specIds: ['spec-1'],
      templateSlug: 'cross-model-hardening',
    });

    expect(
      buildBatchDispatchPayload({
        projectId: 'project-1',
        specIds: ['spec-1'],
        templateSlug: 'standard-feature',
        backendOverride: 'codex',
        modelOverride: '1zheai/mimo-v2.6-pro',
        reviewerModelOverride: 'auto/gpt-5.6-sol',
      }),
    ).toStrictEqual({
      projectId: 'project-1',
      specIds: ['spec-1'],
      templateSlug: 'standard-feature',
      backendOverride: 'codex',
      modelOverride: '1zheai/mimo-v2.6-pro',
    });
  });
});

describe('auditor evidence extraction', () => {
  it('extracts criteria verdicts, checks, and deterministic violations', () => {
    const evidence = [
      {
        payload: {
          output: {
            crossModelReview: {
              criteriaVerdicts: [
                {
                  criterion: 'Exact-SHA evidence remains bound',
                  status: 'pass',
                  evidence: 'apps/web/src/lib/api.ts:91',
                },
                {
                  criterion: 'Validation remains fail closed',
                  status: 'fail',
                  evidence: 'apps/web/src/auditor-view.ts:18',
                },
              ],
              antiLazinessChecks: {
                testsAddedOrUpdated: true,
                failOpenRisksFound: false,
                invariantsPreserved: true,
              },
            },
          },
        },
      },
      {
        payload: {
          output: {
            antiLaziness: {
              allowed: false,
              violations: [
                {
                  code: 'MISSING_TARGET_PATH',
                  path: 'apps/web/src/features/issues/IssuesPage.tsx',
                  message: 'Declared target path was not changed.',
                },
                {
                  code: 'MISSING_TEST_DELTA',
                  message: 'Source changed without a test delta.',
                },
                {
                  code: 'EMPTY_CANDIDATE_DIFF',
                  message: 'Candidate diff is empty.',
                },
              ],
            },
          },
        },
      },
    ];

    expect(extractCriteriaVerdicts(evidence)).toEqual([
      {
        criterion: 'Exact-SHA evidence remains bound',
        status: 'pass',
        evidence: 'apps/web/src/lib/api.ts:91',
      },
      {
        criterion: 'Validation remains fail closed',
        status: 'fail',
        evidence: 'apps/web/src/auditor-view.ts:18',
      },
    ]);
    expect(extractAntiLazinessChecks(evidence)).toEqual({
      testsAddedOrUpdated: true,
      failOpenRisksFound: false,
      invariantsPreserved: true,
    });
    expect(extractAntiLazinessViolations(evidence).map((violation) => violation.code)).toEqual([
      'MISSING_TARGET_PATH',
      'MISSING_TEST_DELTA',
      'EMPTY_CANDIDATE_DIFF',
    ]);
    expect(extractAuditorView(evidence).antiLazinessViolations).toHaveLength(3);
  });

  it('merges multiple checks with fail-closed display precedence', () => {
    const evidence = [
      {
        payload: {
          crossModelReview: {
            antiLazinessChecks: {
              testsAddedOrUpdated: true,
              failOpenRisksFound: false,
              invariantsPreserved: true,
            },
          },
        },
      },
      {
        payload: {
          output: {
            report: {
              antiLazinessChecks: {
                testsAddedOrUpdated: false,
                failOpenRisksFound: true,
                invariantsPreserved: false,
              },
            },
          },
        },
      },
    ];

    expect(extractAntiLazinessChecks(evidence)).toEqual({
      testsAddedOrUpdated: false,
      failOpenRisksFound: true,
      invariantsPreserved: false,
    });
  });

  it('returns empty collections for absent and malformed evidence', () => {
    const emptyView = {
      criteriaVerdicts: [],
      antiLazinessChecks: null,
      antiLazinessViolations: [],
    };

    expect(extractAuditorView()).toEqual(emptyView);
    expect(extractAuditorView(null)).toEqual(emptyView);
    expect(extractCriteriaVerdicts([{ payload: '{not-json' }])).toEqual([]);
    expect(
      extractCriteriaVerdicts([
        {
          payload: {
            criteriaVerdicts: [
              { criterion: '', status: 'pass' },
              { criterion: 'Missing status' },
              { criterion: 'Unknown status', status: 'maybe' },
              { criterion: 'Valid', status: 'PASS', evidence: 'file.ts:1' },
            ],
          },
        },
      ]),
    ).toEqual([{ criterion: 'Valid', status: 'pass', evidence: 'file.ts:1' }]);
    expect(
      extractAntiLazinessChecks([{ payload: { antiLazinessChecks: { testsAddedOrUpdated: 'yes' } } }]),
    ).toBeNull();
    expect(
      extractAntiLazinessViolations([
        {
          payload: {
            antiLaziness: {
              violations: [
                { code: 'UNKNOWN', message: 'Ignored' },
                { code: 'EMPTY_CANDIDATE_DIFF', message: '' },
                { code: 'empty_candidate_diff', message: 'Accepted' },
              ],
            },
          },
        },
      ]),
    ).toEqual([{ code: 'EMPTY_CANDIDATE_DIFF', message: 'Accepted' }]);
  });
});
