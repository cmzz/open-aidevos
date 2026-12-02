import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  planEpicSpecDecomposition,
  reserveIssueChangeKey,
} from '@aidevos-open/issue-intake';
import { buildControlPlaneApp } from './app.js';
import { InMemoryIssueIntakeRepository } from './issue-intake-store.js';
import {
  InMemorySpecStore,
  type StoredSpecRevision,
} from './spec-sync-service.js';
import type { TriageCapacityPolicyOverrides } from './tracker-routes.js';

const ORG_ID = 'tracker-org';
const PROJECT_ID = 'tracker-project';
const JIRA_SECRET = crypto
  .createHash('sha256')
  .update('jira webhook integration test key')
  .digest('hex');
const LINEAR_SECRET = crypto
  .createHash('sha256')
  .update('linear webhook integration test key')
  .digest('hex');

interface TrackerHarness {
  app: ReturnType<typeof buildControlPlaneApp>;
  issueIntakeRepository: InMemoryIssueIntakeRepository;
  specStore: InMemorySpecStore;
  objectStoreRoot: string;
  projectId: string;
}

function webhookBody(
  input: {
    id: string;
    key: string;
    title: string;
  },
  projectId = PROJECT_ID,
): string {
  return JSON.stringify({
    orgId: ORG_ID,
    projectId,
    issue: {
      id: input.id,
      key: input.key,
      title: input.title,
      url: `https://tracker.example/browse/${input.key}`,
      labels: ['feature'],
    },
  });
}

function signatureFor(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

async function createHarness(
  triageCapacityPolicy?: TriageCapacityPolicyOverrides,
  trackerWebhookSecrets: { jira?: string; linear?: string } = {
    jira: JIRA_SECRET,
    linear: LINEAR_SECRET,
  },
): Promise<TrackerHarness> {
  const objectStoreRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'aidevos-tracker-routes-'),
  );
  const issueIntakeRepository = new InMemoryIssueIntakeRepository();
  const specStore = new InMemorySpecStore();
  const app = buildControlPlaneApp({
    authMode: 'dev',
    objectStoreRoot,
    issueIntakeRepository,
    specStore,
    trackerWebhookSecrets,
    triageCapacityPolicy,
  });
  await specStore.createProject({
    orgId: ORG_ID,
    id: PROJECT_ID,
    forgeKind: 'github',
    forgeInstance: 'github.com',
    forgeRepoId: 'acme/tracker-project',
    defaultBranch: 'main',
    forgeSecretRef: 'unused-test-secret-ref',
  });
  return {
    app,
    issueIntakeRepository,
    specStore,
    objectStoreRoot,
    projectId: PROJECT_ID,
  };
}

async function closeHarness(harness: TrackerHarness): Promise<void> {
  await harness.app.close();
  fs.rmSync(harness.objectStoreRoot, { recursive: true, force: true });
}

function specRevision(
  input: {
    changeKey: string;
    title: string;
    state?: StoredSpecRevision['state'];
  },
): StoredSpecRevision {
  return {
    orgId: ORG_ID,
    projectId: PROJECT_ID,
    id: crypto.randomUUID(),
    changeKey: input.changeKey,
    revision: 1,
    state: input.state ?? 'frozen',
    sourceSha: '1'.repeat(40),
    bundleSha: 'a'.repeat(64),
    bundleUri: `memory://${input.changeKey}`,
    title: input.title,
    targetPaths: [`src/${input.changeKey}.ts`],
    verificationCommands: ['pnpm test'],
    lint: {
      ready: true,
      sizeClass: 'S',
      bundleSha: 'a'.repeat(64),
      issues: [],
    },
    createdAt: new Date().toISOString(),
  };
}

describe('032b Control Plane tracker webhooks and Epic decomposition', () => {
  it('fails closed for missing secrets and invalid HMAC signatures without creating intakes', async () => {
    const harness = await createHarness(undefined, {
      linear: LINEAR_SECRET,
    });
    try {
      const jiraBody = webhookBody({
        id: 'jira-1',
        key: 'ENG-1',
        title: 'Jira webhook issue',
      });
      const linearBody = webhookBody({
        id: 'linear-1',
        key: 'ENG-2',
        title: 'Linear webhook issue',
      });

      const missingSecret = await harness.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/tracker/jira',
        headers: {
          'content-type': 'application/json',
          'x-jira-signature': `sha256=${signatureFor(jiraBody, JIRA_SECRET)}`,
        },
        payload: jiraBody,
      });
      const invalidSignature = await harness.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/tracker/linear',
        headers: {
          'content-type': 'application/json',
          'linear-signature': '0'.repeat(64),
        },
        payload: linearBody,
      });

      expect(missingSecret.statusCode).toBe(401);
      expect(missingSecret.json()).toMatchObject({
        error: 'tracker_webhook_signature_invalid',
      });
      expect(invalidSignature.statusCode).toBe(401);
      expect(invalidSignature.json()).toMatchObject({
        error: 'tracker_webhook_signature_invalid',
      });
      await expect(
        harness.issueIntakeRepository.listProjectIntakes(ORG_ID, PROJECT_ID),
      ).resolves.toEqual([]);
    } finally {
      await closeHarness(harness);
    }
  });

  it('ingests signed Jira and Linear webhooks idempotently', async () => {
    const harness = await createHarness();
    try {
      const jiraBody = webhookBody({
        id: 'jira-issue-id',
        key: 'ENG-10',
        title: 'Canonical Jira intake',
      });
      const linearBody = webhookBody({
        id: 'linear-issue-id',
        key: 'ENG-11',
        title: 'Canonical Linear intake',
      });
      const responses = [];
      for (let attempt = 0; attempt < 2; attempt += 1) {
        responses.push(
          await harness.app.inject({
            method: 'POST',
            url: '/api/v1/webhooks/tracker/jira',
            headers: {
              'content-type': 'application/json',
              'x-jira-signature': `sha256=${signatureFor(jiraBody, JIRA_SECRET)}`,
            },
            payload: jiraBody,
          }),
          await harness.app.inject({
            method: 'POST',
            url: '/api/v1/webhooks/tracker/linear',
            headers: {
              'content-type': 'application/json',
              'linear-signature': signatureFor(linearBody, LINEAR_SECRET),
            },
            payload: linearBody,
          }),
        );
      }

      expect(responses.map((response) => response.statusCode)).toEqual([
        201,
        201,
        200,
        200,
      ]);
      const intakes = await harness.issueIntakeRepository.listProjectIntakes(
        ORG_ID,
        PROJECT_ID,
      );
      expect(intakes).toHaveLength(2);
      expect(intakes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceKind: 'jira',
            externalIssueId: 'jira-issue-id',
            issueNumber: 'ENG-10',
            reservedChangeKey: reserveIssueChangeKey(
              'ENG-10',
              'Canonical Jira intake',
            ),
            phase: 'triage_queued',
          }),
          expect.objectContaining({
            sourceKind: 'linear',
            externalIssueId: 'linear-issue-id',
            issueNumber: 'ENG-11',
            reservedChangeKey: reserveIssueChangeKey(
              'ENG-11',
              'Canonical Linear intake',
            ),
            phase: 'triage_queued',
          }),
        ]),
      );
    } finally {
      await closeHarness(harness);
    }
  });

  it('rejects pre-fanout bursts and exhausted daily triage capacity before ingestion', async () => {
    const rateHarness = await createHarness({
      tier1TriageTokenCap: 1_000,
      tier2SpecTokenCap: 5_000,
      dailyTriageRunCap: 10,
      maxRequestsPerMinute: 2,
    });
    try {
      for (const key of ['ENG-20', 'ENG-21']) {
        const rawBody = webhookBody({
          id: `jira-${key}`,
          key,
          title: `Rate limited ${key}`,
        });
        const accepted = await rateHarness.app.inject({
          method: 'POST',
          url: '/api/v1/webhooks/tracker/jira',
          headers: {
            'content-type': 'application/json',
            'x-jira-signature': `sha256=${signatureFor(rawBody, JIRA_SECRET)}`,
          },
          payload: rawBody,
        });
        expect(accepted.statusCode).toBe(201);
      }
      const burstBody = webhookBody({
        id: 'jira-ENG-22',
        key: 'ENG-22',
        title: 'Rate limited ENG-22',
      });
      const burst = await rateHarness.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/tracker/jira',
        headers: {
          'content-type': 'application/json',
          'x-jira-signature': `sha256=${signatureFor(burstBody, JIRA_SECRET)}`,
        },
        payload: burstBody,
      });
      expect(burst.statusCode).toBe(429);
      expect(burst.headers['retry-after']).toBeDefined();
      expect(burst.json()).toMatchObject({
        error: 'triage_capacity_exhausted',
        reason: 'pre_fanout_rate_limit_exceeded',
      });
      await expect(
        rateHarness.issueIntakeRepository.listProjectIntakes(
          ORG_ID,
          PROJECT_ID,
        ),
      ).resolves.toHaveLength(2);
    } finally {
      await closeHarness(rateHarness);
    }

    const dailyHarness = await createHarness({
      tier1TriageTokenCap: 1_000,
      tier2SpecTokenCap: 5_000,
      dailyTriageRunCap: 1,
      maxRequestsPerMinute: 10,
    });
    try {
      const firstBody = webhookBody({
        id: 'jira-daily-1',
        key: 'ENG-30',
        title: 'First daily triage',
      });
      const secondBody = webhookBody({
        id: 'jira-daily-2',
        key: 'ENG-31',
        title: 'Second daily triage',
      });
      const first = await dailyHarness.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/tracker/jira',
        headers: {
          'content-type': 'application/json',
          'x-jira-signature': `sha256=${signatureFor(firstBody, JIRA_SECRET)}`,
        },
        payload: firstBody,
      });
      const second = await dailyHarness.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/tracker/jira',
        headers: {
          'content-type': 'application/json',
          'x-jira-signature': `sha256=${signatureFor(secondBody, JIRA_SECRET)}`,
        },
        payload: secondBody,
      });

      expect(first.statusCode).toBe(201);
      expect(second.statusCode).toBe(429);
      expect(second.headers['retry-after']).toBeDefined();
      expect(second.json()).toMatchObject({
        error: 'triage_capacity_exhausted',
        reason: 'daily_triage_run_cap_exhausted',
      });
      await expect(
        dailyHarness.issueIntakeRepository.listProjectIntakes(
          ORG_ID,
          PROJECT_ID,
        ),
      ).resolves.toHaveLength(1);
    } finally {
      await closeHarness(dailyHarness);
    }
  });

  it('persists canonical Epic child keys and links matching frozen specs', async () => {
    const harness = await createHarness();
    try {
      const intake = await harness.issueIntakeRepository.upsertIntake({
        orgId: ORG_ID,
        id: crypto.randomUUID(),
        projectId: PROJECT_ID,
        sourceKind: 'jira',
        externalIssueId: 'jira-epic-id',
        issueNumber: 'EPIC-7',
        title: 'Enterprise Intake',
        reservedChangeKey: reserveIssueChangeKey(
          'EPIC-7',
          'Enterprise Intake',
        ),
        phase: 'triage_queued',
      });
      const expectedPlan = planEpicSpecDecomposition({
        issueNumber: intake.issueNumber,
        title: intake.title,
        childTitles: ['Parser Policy', 'Capacity Guard'],
        maxChildSpecs: 10,
      });
      const linkedSpecs = [];
      for (const child of expectedPlan.children) {
        const revision = specRevision({
          changeKey: child.reservedChangeKey,
          title: child.title,
        });
        linkedSpecs.push(revision);
        await harness.specStore.insertSpecRevision(revision);
      }
      await harness.specStore.insertSpecRevision(
        specRevision({
          changeKey: expectedPlan.children[0]?.reservedChangeKey ?? 'issue-draft',
          title: 'Draft duplicate',
          state: 'draft',
        }),
      );
      await harness.specStore.insertSpecRevision(
        specRevision({
          changeKey: 'issue-epic-7-unlinked',
          title: 'Unlinked frozen spec',
        }),
      );

      const response = await harness.app.inject({
        method: 'POST',
        url: `/api/v1/projects/${PROJECT_ID}/issue-intakes/${intake.id}/decompose`,
        headers: { 'x-org-id': ORG_ID },
        payload: {
          childTitles: expectedPlan.children.map((child) => child.title),
        },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.plan.children).toEqual(expectedPlan.children);
      expect(body.intake.metadata.decomposedChangeKeys).toEqual(
        expectedPlan.children.map((child) => child.reservedChangeKey),
      );
      expect(body.linkedSpecs.map((spec: { id: string }) => spec.id)).toEqual(
        linkedSpecs.map((spec) => spec.id),
      );
      for (const child of body.plan.children as Array<{
        reservedChangeKey: string;
      }>) {
        expect(child.reservedChangeKey.length).toBeLessThanOrEqual(63);
      }
    } finally {
      await closeHarness(harness);
    }
  });

  it('requires OIDC authentication for decomposition outside webhook trust', async () => {
    const objectStoreRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'aidevos-tracker-oidc-'),
    );
    const app = buildControlPlaneApp({
      authMode: 'oidc',
      objectStoreRoot,
    });
    try {
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/${PROJECT_ID}/issue-intakes/intake/decompose`,
        payload: { childTitles: ['Child spec'] },
      });
      expect(response.statusCode).toBe(401);
    } finally {
      await app.close();
      fs.rmSync(objectStoreRoot, { recursive: true, force: true });
    }
  });
});
