import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY,
  JiraIssueTrackerAdapter,
  LinearIssueTrackerAdapter,
  evaluateTriageCapacityGuard,
  parseWorkflowIssueIntakePolicy,
  planEpicSpecDecomposition,
} from './index.js';
import type {
  TrackerHttpClient,
  TrackerHttpRequest,
  TrackerHttpResponse,
} from './index.js';

function recordingClient(
  ...responses: readonly TrackerHttpResponse[]
): TrackerHttpClient & {
  requests: TrackerHttpRequest[];
} {
  const requests: TrackerHttpRequest[] = [];
  const queue = [...responses];
  return {
    requests,
    async request(input) {
      requests.push(input);
      const response = queue.shift();
      if (response === undefined) {
        throw new Error('Unexpected tracker request');
      }
      return response;
    },
  };
}

function hmacHex(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

describe('032a WORKFLOW.md issue intake policy', () => {
  it('uses safe defaults and never permits automatic Spec PR publication', () => {
    expect(parseWorkflowIssueIntakePolicy('# Workflow')).toEqual(
      DEFAULT_WORKFLOW_ISSUE_INTAKE_POLICY,
    );
    expect(
      parseWorkflowIssueIntakePolicy(
        [
          '## issue_intake',
          'autoTriageOnOpen: true',
          'autoOpenSpecPrOnIssueOpen: true',
        ].join('\n'),
      ),
    ).toMatchObject({
      autoTriageOnOpen: true,
      autoOpenSpecPrOnIssueOpen: false,
    });
  });

  it('parses a fenced YAML policy with camelCase and snake_case fields', () => {
    const policy = parseWorkflowIssueIntakePolicy(
      [
        '# Repository Workflow',
        '',
        '```yaml issue_intake',
        'auto_triage_on_open: true',
        'autoOpenSpecPrOnIssueOpen: true',
        'allowedTriggerLabels:',
        '  - team/triage',
        '  - team/spec',
        '  - team/triage',
        'command_prefix: /delivery',
        'trusted_verification_command_prefixes: [pnpm, "corepack pnpm"]',
        'tier1TriageTokenCap: 4000',
        'tier2_spec_token_cap: 9000',
        'dailyTriageRunCap: 4',
        'max_requests_per_minute: 7',
        '```',
      ].join('\n'),
    );

    expect(policy).toEqual({
      autoTriageOnOpen: true,
      autoOpenSpecPrOnIssueOpen: false,
      allowedTriggerLabels: ['team/triage', 'team/spec'],
      commandPrefix: '/delivery',
      trustedVerificationCommandPrefixes: ['pnpm', 'corepack pnpm'],
      tier1TriageTokenCap: 4_000,
      tier2SpecTokenCap: 9_000,
      dailyTriageRunCap: 4,
      maxRequestsPerMinute: 7,
    });
  });

  it('parses a Markdown section and JSON fence', () => {
    const sectionPolicy = parseWorkflowIssueIntakePolicy(
      [
        '# WORKFLOW.md',
        '## Issue Intake Policy',
        '- `autoTriageOnOpen`: true',
        '- allowed_trigger_labels: [triage-only]',
        '- trustedVerificationCommands:',
        '  - pnpm',
        '  - npm test',
        '### Notes',
        '- ignored: true',
      ].join('\n'),
    );
    expect(sectionPolicy).toMatchObject({
      autoTriageOnOpen: true,
      allowedTriggerLabels: ['triage-only'],
      trustedVerificationCommandPrefixes: ['pnpm', 'npm test'],
    });

    const jsonPolicy = parseWorkflowIssueIntakePolicy(
      [
        '```json issue_intake',
        JSON.stringify({
          issue_intake: {
            autoTriageOnOpen: true,
            autoOpenSpecPrOnIssueOpen: true,
            dailyTriageRunCap: 2,
          },
        }),
        '```',
      ].join('\n'),
    );
    expect(jsonPolicy).toMatchObject({
      autoTriageOnOpen: true,
      autoOpenSpecPrOnIssueOpen: false,
      dailyTriageRunCap: 2,
    });
  });

  it('falls back safely on malformed scalar values and empty lists', () => {
    const policy = parseWorkflowIssueIntakePolicy(
      [
        '```yaml issue_intake',
        'autoTriageOnOpen: yes',
        'allowedTriggerLabels: []',
        'commandPrefix: not-a-command',
        'tier1TriageTokenCap: 0',
        'tier2SpecTokenCap: nope',
        'dailyTriageRunCap: -1',
        'maxRequestsPerMinute: 1.5',
        '```',
      ].join('\n'),
    );

    expect(policy).toMatchObject({
      autoTriageOnOpen: false,
      allowedTriggerLabels: [],
      commandPrefix: '/aidevos',
      tier1TriageTokenCap: 12_000,
      tier2SpecTokenCap: 60_000,
      dailyTriageRunCap: 25,
      maxRequestsPerMinute: 30,
    });
  });
});

describe('032a two-tier engineering capacity guard', () => {
  const now = 10_000_000;
  const limits = {
    dailyTriageRunCap: 3,
    tier1TriageTokenCap: 1_000,
    tier2SpecTokenCap: 5_000,
    maxRequestsPerMinute: 2,
  };

  it('admits work while all engineering capacity remains', () => {
    expect(
      evaluateTriageCapacityGuard({
        ...limits,
        dailyTriageRuns: 1,
        tier1TriageTokens: 200,
        tier2SpecTokens: 400,
        requestTimestamps: [now - 61_000, now - 30_000],
        now,
      }),
    ).toEqual({
      allowed: true,
      reason: 'allowed',
    });
  });

  it.each([
    {
      name: 'daily run cap',
      usage: {
        dailyTriageRuns: 3,
        tier1TriageTokens: 10,
        tier2SpecTokens: 10,
      },
      reason: 'daily_triage_run_cap_exhausted',
    },
    {
      name: 'Tier-1 token cap',
      usage: {
        dailyTriageRuns: 1,
        tier1TriageTokens: 1_000,
        tier2SpecTokens: 10,
      },
      reason: 'tier1_triage_token_cap_exhausted',
    },
    {
      name: 'Tier-2 token cap',
      usage: {
        dailyTriageRuns: 1,
        tier1TriageTokens: 10,
        tier2SpecTokens: 5_000,
      },
      reason: 'tier2_spec_token_cap_exhausted',
    },
  ])('fails closed on $name exhaustion', ({ usage, reason }) => {
    expect(
      evaluateTriageCapacityGuard({
        ...limits,
        ...usage,
        requestTimestamps: [],
        now,
      }),
    ).toEqual({
      allowed: false,
      reason,
    });
  });

  it('rejects a pre-fanout sliding-window burst and computes retry time', () => {
    expect(
      evaluateTriageCapacityGuard({
        ...limits,
        dailyTriageRuns: 0,
        tier1TriageTokens: 0,
        tier2SpecTokens: 0,
        requestTimestamps: [now - 45_000, now - 20_000],
        now,
      }),
    ).toEqual({
      allowed: false,
      reason: 'pre_fanout_rate_limit_exceeded',
      retryAfterSeconds: 15,
    });
  });

  it('fails closed on invalid usage and timestamps', () => {
    expect(
      evaluateTriageCapacityGuard({
        ...limits,
        dailyTriageRuns: -1,
        tier1TriageTokens: 0,
        tier2SpecTokens: 0,
        requestTimestamps: [],
        now,
      }),
    ).toEqual({
      allowed: false,
      reason: 'invalid_capacity_input',
    });
    expect(
      evaluateTriageCapacityGuard({
        ...limits,
        dailyTriageRuns: 0,
        tier1TriageTokens: 0,
        tier2SpecTokens: 0,
        requestTimestamps: [now + 1],
        now,
      }),
    ).toEqual({
      allowed: false,
      reason: 'invalid_capacity_input',
    });
  });
});

describe('032a read-only Jira and Linear tracker adapters', () => {
  const secret = 'tracker-webhook-secret';
  const rawBody = JSON.stringify({ event: 'issue_updated' });
  const signature = hmacHex(rawBody, secret);

  it('verifies Jira and Linear HMAC webhooks fail closed', () => {
    const jira = new JiraIssueTrackerAdapter({
      baseUrl: 'https://jira.example',
      email: 'automation@example.test',
      apiToken: 'jira-api-token',
      webhookSecret: secret,
    });
    const linear = new LinearIssueTrackerAdapter({
      apiKey: 'linear-api-key',
      webhookSecret: secret,
    });

    expect(
      jira.verifyWebhook({
        rawBody,
        headers: {
          'x-jira-signature': `sha256=${signature}`,
        },
      }),
    ).toBe(true);
    expect(
      jira.verifyWebhook({
        rawBody,
        headers: {
          'x-jira-signature': `sha256=${hmacHex(`${rawBody}!`, secret)}`,
        },
      }),
    ).toBe(false);
    expect(jira.verifyWebhook({ rawBody, headers: {} })).toBe(false);

    expect(
      linear.verifyWebhook({
        rawBody,
        headers: {
          'linear-signature': signature,
        },
      }),
    ).toBe(true);
    expect(
      linear.verifyWebhook({
        rawBody: `${rawBody}!`,
        headers: {
          'linear-signature': signature,
        },
      }),
    ).toBe(false);
    expect(linear.verifyWebhook({ rawBody, signature: 'not-hmac' })).toBe(false);
  });

  it('reads normalized Jira issues and posts a status marker', async () => {
    const client = recordingClient(
      {
        status: 200,
        json: {
          id: '10001',
          key: 'ENG-1',
          self: 'https://jira.example/rest/api/3/issue/10001',
          fields: {
            summary: 'Parser regression',
            description: {
              type: 'doc',
              version: 1,
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'text',
                      text: 'Quoted values are dropped.',
                    },
                  ],
                },
              ],
            },
            status: {
              name: 'Open',
            },
            labels: ['bug', 'parser', 'bug'],
            created: '2026-01-01T00:00:00.000Z',
            updated: '2026-01-02T00:00:00.000Z',
          },
        },
      },
      {
        status: 201,
        json: {
          id: '20001',
        },
      },
    );
    const jira = new JiraIssueTrackerAdapter({
      baseUrl: 'https://jira.example/',
      email: 'automation@example.test',
      apiToken: 'jira-api-token',
      webhookSecret: secret,
      client,
    });

    await expect(jira.readIssue('ENG-1')).resolves.toEqual({
      kind: 'jira',
      id: '10001',
      key: 'ENG-1',
      title: 'Parser regression',
      description: 'Quoted values are dropped.',
      url: 'https://jira.example/browse/ENG-1',
      status: 'Open',
      labels: ['bug', 'parser'],
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
    await jira.postStatusLink('ENG-1', 'status-eng-1', 'OpenSpec status updated');

    expect(client.requests[0]).toMatchObject({
      method: 'GET',
      url: 'https://jira.example/rest/api/3/issue/ENG-1',
    });
    const commentRequest = client.requests[1];
    expect(commentRequest).toMatchObject({
      method: 'POST',
      url: 'https://jira.example/rest/api/3/issue/ENG-1/comment',
    });
    const commentPayload = JSON.parse(commentRequest?.body ?? '{}') as {
      body: {
        content: Array<{
          content: Array<{ text: string }>;
        }>;
      };
    };
    expect(commentPayload.body.content[0]?.content[0]?.text).toContain(
      'OpenSpec status updated',
    );
    expect(commentPayload.body.content[0]?.content[0]?.text).toContain(
      '<!-- aidevos:marker:status-eng-1 -->',
    );
  });

  it('reads normalized Linear issues and creates a status-link comment', async () => {
    const client = recordingClient(
      {
        status: 200,
        json: {
          data: {
            issue: {
              id: 'linear-issue-id',
              identifier: 'ENG-2',
              title: 'Webhook retries',
              description: 'Retries can duplicate comments.',
              url: 'https://linear.example/acme/issue/ENG-2',
              state: {
                name: 'In Progress',
              },
              labels: {
                nodes: [
                  { name: 'reliability' },
                  { name: 'reliability' },
                ],
              },
              createdAt: '2026-02-01T00:00:00.000Z',
              updatedAt: '2026-02-02T00:00:00.000Z',
            },
          },
        },
      },
      {
        status: 200,
        json: {
          data: {
            commentCreate: {
              success: true,
            },
          },
        },
      },
    );
    const linear = new LinearIssueTrackerAdapter({
      apiUrl: 'https://linear.example/graphql',
      apiKey: 'linear-api-key',
      webhookSecret: secret,
      client,
    });

    await expect(linear.readIssue('ENG-2')).resolves.toEqual({
      kind: 'linear',
      id: 'linear-issue-id',
      key: 'ENG-2',
      title: 'Webhook retries',
      description: 'Retries can duplicate comments.',
      url: 'https://linear.example/acme/issue/ENG-2',
      status: 'In Progress',
      labels: ['reliability'],
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-02T00:00:00.000Z',
    });
    await linear.postStatusLink(
      { id: 'linear-issue-id' },
      'status-eng-2',
      'Spec verification is green',
    );

    expect(client.requests[0]?.url).toBe('https://linear.example/graphql');
    expect(client.requests[0]?.body).toContain('query ReadIssue');
    const mutation = JSON.parse(client.requests[1]?.body ?? '{}') as {
      query: string;
      variables: {
        issueId: string;
        body: string;
      };
    };
    expect(mutation.query).toContain('mutation CreateStatusLink');
    expect(mutation.variables.issueId).toBe('linear-issue-id');
    expect(mutation.variables.body).toContain('Spec verification is green');
    expect(mutation.variables.body).toContain(
      '<!-- aidevos:marker:status-eng-2 -->',
    );
  });

  it('rejects failed tracker HTTP and GraphQL responses', async () => {
    const jira = new JiraIssueTrackerAdapter({
      baseUrl: 'https://jira.example',
      apiToken: 'jira-api-token',
      webhookSecret: secret,
      client: recordingClient({
        status: 503,
        json: null,
      }),
    });
    await expect(jira.readIssue('ENG-3')).rejects.toThrow('HTTP 503');

    const linear = new LinearIssueTrackerAdapter({
      apiKey: 'linear-api-key',
      webhookSecret: secret,
      client: recordingClient({
        status: 200,
        json: {
          errors: [
            {
              message: 'issue unavailable',
            },
          ],
        },
      }),
    });
    await expect(linear.readIssue('ENG-3')).rejects.toThrow('GraphQL errors');
  });
});

describe('032a one-to-many OpenSpec decomposition', () => {
  it('deduplicates canonical keys and caps plans at ten child specs', () => {
    const plan = planEpicSpecDecomposition({
      issueKey: 'EPIC-7',
      epicTitle: 'Enterprise Intake',
      children: [
        'Parser Policy',
        'parser policy!',
        'Capacity Guard',
        'Jira Connector',
        'Linear Connector',
        'Issue Lineage',
        'Fleet Grouping',
        'Audit Events',
        'Retry Semantics',
        'Documentation',
        'Rollout Plan',
        'Future Work',
      ],
    });

    expect(plan.issueNumber).toBe('EPIC-7');
    expect(plan.title).toBe('Enterprise Intake');
    expect(plan.children).toHaveLength(10);
    expect(plan.children.map((child) => child.title)).toEqual([
      'Parser Policy',
      'Capacity Guard',
      'Jira Connector',
      'Linear Connector',
      'Issue Lineage',
      'Fleet Grouping',
      'Audit Events',
      'Retry Semantics',
      'Documentation',
      'Rollout Plan',
    ]);
    expect(new Set(plan.children.map((child) => child.reservedChangeKey)).size).toBe(10);
    for (const child of plan.children) {
      expect(child.reservedChangeKey.length).toBeLessThanOrEqual(63);
      expect(child.reservedChangeKey).toMatch(/^issue-epic-7-[a-z0-9-]+$/);
      expect(child.reservedChangeKey.endsWith('-')).toBe(false);
    }
  });

  it('supports a smaller deterministic cap and rejects larger limits', () => {
    expect(
      planEpicSpecDecomposition({
        issueNumber: 7,
        title: 'Epic',
        childTitles: ['One', 'Two', 'Three'],
        maxChildSpecs: 2,
      }).children,
    ).toEqual([
      {
        title: 'One',
        reservedChangeKey: 'issue-7-one',
      },
      {
        title: 'Two',
        reservedChangeKey: 'issue-7-two',
      },
    ]);
    expect(() =>
      planEpicSpecDecomposition({
        issueNumber: 7,
        title: 'Epic',
        childTitles: ['One'],
        maxChildSpecs: 11,
      }),
    ).toThrow(RangeError);
  });
});
