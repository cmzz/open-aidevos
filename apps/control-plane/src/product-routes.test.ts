import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAccountRepository,
  generateSessionToken,
  hashSessionToken,
  serializeSessionCookie,
  type AccountRepository,
} from './auth/accounts.js';
import { buildControlPlaneApp } from './app.js';
import { InMemoryProductRepository } from '@aidevos-open/db';
import { afterEach, describe, expect, it } from 'vitest';

const ORG_A = 'product-org-a';
const ORG_B = 'product-org-b';

interface ProductHarness {
  app: ReturnType<typeof buildControlPlaneApp>;
  productRepository: InMemoryProductRepository;
  objectStoreRoot: string;
  ownerCookie: string;
  maintainerCookie: string;
  viewerCookie: string;
  reviewerCookie: string;
  otherOrgCookie: string;
}

const harnesses: ProductHarness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.app.close();
    fs.rmSync(harness.objectStoreRoot, { recursive: true, force: true });
  }
});

async function createSession(
  accountRepository: AccountRepository,
  userId: string,
  orgId: string,
): Promise<string> {
  const sessionToken = generateSessionToken();
  await accountRepository.createSession({
    userId,
    activeOrgId: orgId,
    tokenHash: hashSessionToken(sessionToken),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  return serializeSessionCookie(sessionToken);
}

async function createHarness(): Promise<ProductHarness> {
  const objectStoreRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'aidevos-product-routes-'),
  );
  const accountRepository = createAccountRepository();
  const productRepository = new InMemoryProductRepository();
  const owner = await accountRepository.setup({
    orgId: ORG_A,
    email: 'product-owner@example.test',
    displayName: 'Product Owner',
    password: 'correct horse battery staple',
  });
  const maintainer = await accountRepository.createMember({
    orgId: ORG_A,
    email: 'product-maintainer@example.test',
    displayName: 'Product Maintainer',
    role: 'maintainer',
    passwordHash: null,
  });
  const viewer = await accountRepository.createMember({
    orgId: ORG_A,
    email: 'product-viewer@example.test',
    displayName: 'Product Viewer',
    role: 'viewer',
    passwordHash: null,
  });
  const reviewer = await accountRepository.createMember({
    orgId: ORG_A,
    email: 'product-reviewer@example.test',
    displayName: 'Product Reviewer',
    role: 'reviewer',
    passwordHash: null,
  });
  await accountRepository.createMember({
    orgId: ORG_B,
    userId: owner.user.id,
    displayName: 'Product Owner',
    role: 'owner',
    passwordHash: null,
  });

  const [ownerCookie, maintainerCookie, viewerCookie, reviewerCookie, otherOrgCookie] =
    await Promise.all([
      createSession(accountRepository, owner.user.id, ORG_A),
      createSession(accountRepository, maintainer.user.id, ORG_A),
      createSession(accountRepository, viewer.user.id, ORG_A),
      createSession(accountRepository, reviewer.user.id, ORG_A),
      createSession(accountRepository, owner.user.id, ORG_B),
    ]);
  const app = buildControlPlaneApp({
    authMode: 'local',
    accountRepository,
    productRepository,
    objectStoreRoot,
  });
  const harness: ProductHarness = {
    app,
    productRepository,
    objectStoreRoot,
    ownerCookie,
    maintainerCookie,
    viewerCookie,
    reviewerCookie,
    otherOrgCookie,
  };
  harnesses.push(harness);
  return harness;
}

describe('063b product topology Control Plane routes', () => {
  it('creates, updates, lists, and filters org products with member counts', async () => {
    const harness = await createHarness();
    const created = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: { cookie: harness.maintainerCookie },
      payload: {
        slug: 'payments-platform',
        name: 'Payments Platform',
        businessLine: 'Commerce',
        versionPolicy: { strategy: 'semver' },
        settings: { tier: 'critical' },
      },
    });

    expect(created.statusCode).toBe(201);
    const product = created.json();
    expect(product).toMatchObject({
      orgId: ORG_A,
      slug: 'payments-platform',
      name: 'Payments Platform',
      businessLine: 'Commerce',
      versionPolicy: { strategy: 'semver' },
      settings: { tier: 'critical' },
      archived: false,
    });

    const duplicate = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: { cookie: harness.ownerCookie },
      payload: {
        slug: 'payments-platform',
        name: 'Duplicate Payments',
      },
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error).toBe('PRODUCT_SLUG_CONFLICT');

    const archived = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: { cookie: harness.ownerCookie },
      payload: {
        slug: 'archive-console',
        name: 'Archive Console',
        businessLine: 'Internal',
      },
    });
    expect(archived.statusCode).toBe(201);
    const archivedProduct = archived.json();

    const patched = await harness.app.inject({
      method: 'PATCH',
      url: `/api/v1/products/${archivedProduct.id}`,
      headers: { cookie: harness.maintainerCookie },
      payload: {
        name: 'Archived Console',
        versionPolicy: { strategy: 'calendar' },
        settings: { retentionDays: 30 },
        archived: true,
      },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({
      name: 'Archived Console',
      versionPolicy: { strategy: 'calendar' },
      settings: { retentionDays: 30 },
      archived: true,
    });

    const activeList = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/products',
      headers: { cookie: harness.viewerCookie },
    });
    expect(activeList.statusCode).toBe(200);
    expect(activeList.json().products).toMatchObject([
      {
        slug: 'payments-platform',
        memberCount: 0,
      },
    ]);

    const filteredList = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/products?includeArchived=true&businessLine=Internal&q=Archive',
      headers: { cookie: harness.viewerCookie },
    });
    expect(filteredList.statusCode).toBe(200);
    expect(filteredList.json().products).toMatchObject([
      {
        slug: 'archive-console',
        name: 'Archived Console',
        memberCount: 0,
      },
    ]);
  });

  it('attaches members, computes deterministic waves, and cascades detached edges', async () => {
    const harness = await createHarness();
    const created = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: { cookie: harness.ownerCookie },
      payload: {
        slug: 'identity-product',
        name: 'Identity Product',
      },
    });
    const productId = created.json().id;
    for (const projectId of ['repo-a', 'repo-b', 'repo-c']) {
      const attached = await harness.app.inject({
        method: 'PUT',
        url: `/api/v1/products/${productId}/projects/${projectId}`,
        headers: { cookie: harness.maintainerCookie },
        payload: {
          repoRole: projectId === 'repo-a' ? 'api-contract' : 'backend',
          contractPaths: [`contracts/${projectId}/**`],
          defaultWorkflowSlug: 'product-delivery',
        },
      });
      expect(attached.statusCode).toBe(200);
      expect(attached.json()).toMatchObject({
        productId,
        projectId,
        contractPaths: [`contracts/${projectId}/**`],
        defaultWorkflowSlug: 'product-delivery',
      });
    }

    const updatedMember = await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/products/${productId}/projects/repo-b`,
      headers: { cookie: harness.maintainerCookie },
      payload: {
        repoRole: 'frontend',
        contractPaths: ['packages/shared-types/**'],
        defaultWorkflowSlug: null,
      },
    });
    expect(updatedMember.statusCode).toBe(200);
    expect(updatedMember.json()).toMatchObject({
      projectId: 'repo-b',
      repoRole: 'frontend',
      contractPaths: ['packages/shared-types/**'],
      defaultWorkflowSlug: null,
    });

    const replaced = await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/products/${productId}/edges`,
      headers: { cookie: harness.maintainerCookie },
      payload: {
        edges: [
          {
            upstreamProjectId: 'repo-a',
            downstreamProjectId: 'repo-b',
            contractKind: 'openapi',
          },
          {
            upstreamProjectId: 'repo-a',
            downstreamProjectId: 'repo-c',
            contractKind: 'ts-types',
          },
        ],
      },
    });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json()).toHaveLength(2);

    const topology = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/products/${productId}`,
      headers: { cookie: harness.viewerCookie },
    });
    expect(topology.statusCode).toBe(200);
    expect(topology.json()).toMatchObject({
      waves: [['repo-a'], ['repo-b', 'repo-c']],
    });

    const detached = await harness.app.inject({
      method: 'DELETE',
      url: `/api/v1/products/${productId}/projects/repo-b`,
      headers: { cookie: harness.maintainerCookie },
    });
    expect(detached.statusCode).toBe(204);

    const afterDetach = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/products/${productId}`,
      headers: { cookie: harness.viewerCookie },
    });
    expect(afterDetach.json()).toMatchObject({
      members: [
        { projectId: 'repo-a' },
        { projectId: 'repo-c' },
      ],
      edges: [
        {
          upstreamProjectId: 'repo-a',
          downstreamProjectId: 'repo-c',
          contractKind: 'ts-types',
        },
      ],
      waves: [['repo-a'], ['repo-c']],
    });
  });

  it('rejects cycles and unknown members without replacing persisted edges', async () => {
    const harness = await createHarness();
    const created = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: { cookie: harness.ownerCookie },
      payload: {
        slug: 'contract-product',
        name: 'Contract Product',
      },
    });
    const productId = created.json().id;
    for (const projectId of ['repo-a', 'repo-b']) {
      await harness.app.inject({
        method: 'PUT',
        url: `/api/v1/products/${productId}/projects/${projectId}`,
        headers: { cookie: harness.maintainerCookie },
        payload: {
          repoRole: 'backend',
          contractPaths: ['contracts/**'],
        },
      });
    }

    const initialEdges = [
      {
        upstreamProjectId: 'repo-a',
        downstreamProjectId: 'repo-b',
        contractKind: 'schema',
      },
    ];
    const accepted = await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/products/${productId}/edges`,
      headers: { cookie: harness.maintainerCookie },
      payload: { edges: initialEdges },
    });
    expect(accepted.statusCode).toBe(200);

    const cyclic = await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/products/${productId}/edges`,
      headers: { cookie: harness.maintainerCookie },
      payload: {
        edges: [
          ...initialEdges,
          {
            upstreamProjectId: 'repo-b',
            downstreamProjectId: 'repo-a',
            contractKind: 'schema',
          },
        ],
      },
    });
    expect(cyclic.statusCode).toBe(400);
    expect(cyclic.json().error).toBe('PRODUCT_TOPOLOGY_CYCLE');

    const unknownMember = await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/products/${productId}/edges`,
      headers: { cookie: harness.maintainerCookie },
      payload: {
        edges: [
          {
            upstreamProjectId: 'repo-a',
            downstreamProjectId: 'repo-unknown',
            contractKind: 'schema',
          },
        ],
      },
    });
    expect(unknownMember.statusCode).toBe(400);
    expect(unknownMember.json().error).toBe('PRODUCT_TOPOLOGY_UNKNOWN_MEMBER');

    const unchanged = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/products/${productId}`,
      headers: { cookie: harness.viewerCookie },
    });
    expect(unchanged.json().edges).toMatchObject(initialEdges);
  });

  it('isolates products by authenticated org and enforces viewer RBAC', async () => {
    const harness = await createHarness();
    const created = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: {
        cookie: harness.ownerCookie,
        'x-org-id': ORG_B,
        'x-tenant-id': ORG_B,
      },
      payload: {
        slug: 'isolated-product',
        name: 'Isolated Product',
      },
    });
    expect(created.statusCode).toBe(201);
    const productId = created.json().id;
    expect(created.json().orgId).toBe(ORG_A);

    const crossOrgGet = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/products/${productId}`,
      headers: {
        cookie: harness.otherOrgCookie,
        'x-org-id': ORG_A,
        'x-tenant-id': ORG_A,
      },
    });
    expect(crossOrgGet.statusCode).toBe(404);
    expect(crossOrgGet.json().error).toBe('PRODUCT_NOT_FOUND');

    const crossOrgPatch = await harness.app.inject({
      method: 'PATCH',
      url: `/api/v1/products/${productId}`,
      headers: { cookie: harness.otherOrgCookie },
      payload: { name: 'Cross Org Rename' },
    });
    expect(crossOrgPatch.statusCode).toBe(404);

    const viewerList = await harness.app.inject({
      method: 'GET',
      url: '/api/v1/products',
      headers: { cookie: harness.viewerCookie },
    });
    const viewerGet = await harness.app.inject({
      method: 'GET',
      url: `/api/v1/products/${productId}`,
      headers: { cookie: harness.viewerCookie },
    });
    expect(viewerList.statusCode).toBe(200);
    expect(viewerGet.statusCode).toBe(200);

    const viewerCreate = await harness.app.inject({
      method: 'POST',
      url: '/api/v1/products',
      headers: { cookie: harness.viewerCookie },
      payload: {
        slug: 'viewer-denied',
        name: 'Viewer Denied',
      },
    });
    expect(viewerCreate.statusCode).toBe(403);

    const viewerEdges = await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/products/${productId}/edges`,
      headers: { cookie: harness.viewerCookie },
      payload: { edges: [] },
    });
    expect(viewerEdges.statusCode).toBe(403);

    const reviewerAttach = await harness.app.inject({
      method: 'PUT',
      url: `/api/v1/products/${productId}/projects/repo-reviewer`,
      headers: { cookie: harness.reviewerCookie },
      payload: {
        repoRole: 'backend',
        contractPaths: [],
      },
    });
    expect(reviewerAttach.statusCode).toBe(403);
  });
});
