import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildProductRepoEdgePayload,
  parseContractPathsInput,
} from './features/products/ProductsPage';
import { createApiClient } from './lib/api';
import type {
  DeliveryPlanAdvanceResult,
  ProductRepoEdge,
} from './lib/types';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('product delivery topology helpers', () => {
  it('parses comma-separated contract path globs without duplicates', () => {
    expect(
      parseContractPathsInput(' packages/api/**, docs/*.yaml, ,packages/api/** '),
    ).toEqual(['packages/api/**', 'docs/*.yaml']);
  });

  it('constructs valid topology edge payloads and drops invalid rows', () => {
    expect(
      buildProductRepoEdgePayload([
        {
          upstreamProjectId: ' repo-a ',
          downstreamProjectId: 'repo-b',
          contractKind: 'openapi',
        },
        {
          upstreamProjectId: 'repo-b',
          downstreamProjectId: 'repo-b',
          contractKind: 'api',
        },
        {
          upstreamProjectId: 'repo-b',
          downstreamProjectId: 'repo-c',
          contractKind: 'ts-types',
        },
      ]),
    ).toEqual([
      {
        upstreamProjectId: 'repo-a',
        downstreamProjectId: 'repo-b',
        contractKind: 'openapi',
      },
      {
        upstreamProjectId: 'repo-b',
        downstreamProjectId: 'repo-c',
        contractKind: 'ts-types',
      },
    ]);
  });
});

describe('product delivery API client', () => {
  it('sends auth headers for topology and requirement operations', async () => {
    const edge: ProductRepoEdge = {
      orgId: 'org-1',
      productId: 'product-1',
      upstreamProjectId: 'repo-a',
      downstreamProjectId: 'repo-b',
      contractKind: 'openapi',
      createdAt: '2026-12-05T00:00:00.000Z',
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/products/product-1/edges') return jsonResponse([edge]);
      if (
        url === '/api/v1/products/product-1/projects/repo-b' &&
        init?.method === 'DELETE'
      ) {
        return new Response(null, { status: 204 });
      }
      if (url.startsWith('/api/v1/requirements?')) {
        return jsonResponse({ requirements: [] });
      }
      if (url.endsWith('/generate-ai-context')) {
        return jsonResponse({ ok: true, draft: '# Generated draft' });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const getHeaders = vi.fn((extra?: Record<string, string>) => ({
      authorization: 'Bearer test-token',
      ...extra,
    }));
    const api = createApiClient(getHeaders);

    await expect(
      api.replaceProductEdges('product-1', [
        {
          upstreamProjectId: 'repo-a',
          downstreamProjectId: 'repo-b',
          contractKind: 'openapi',
        },
      ]),
    ).resolves.toEqual([edge]);
    await api.detachProductProject('product-1', 'repo-b');
    await expect(
      api.listRequirements({ includeArchived: true }),
    ).resolves.toEqual([]);
    await expect(
      api.generateRequirementAiContext('checkout-v1', 'snapshot-1'),
    ).resolves.toBe('# Generated draft');

    expect(fetchMock).toHaveBeenCalledTimes(4);
    for (const [, init] of fetchMock.mock.calls) {
      const requestInit = init ?? {};
      expect(requestInit.credentials).toBe('same-origin');
      expect(requestInit.headers).toMatchObject({
        authorization: 'Bearer test-token',
      });
    }
    const edgeInit = fetchMock.mock.calls[0]?.[1] ?? {};
    expect(edgeInit.method).toBe('PUT');
    expect(JSON.parse(String(edgeInit.body))).toEqual({
      edges: [
        {
          upstreamProjectId: 'repo-a',
          downstreamProjectId: 'repo-b',
          contractKind: 'openapi',
        },
      ],
    });
    const requirementUrl = String(fetchMock.mock.calls[2]?.[0]);
    expect(requirementUrl).toContain('includeArchived=true');
  });

  it('creates, reads, and advances delivery plans through authenticated routes', async () => {
    const plan = {
      orgId: 'org-1',
      id: 'plan-1',
      productId: 'product-1',
      requirementId: 'requirement-1',
      snapshotId: 'snapshot-1',
      snapshotSha: 'a'.repeat(64),
      unlockMode: 'on_pr_merged',
      state: 'running',
      initiatedByUserId: 'user-1',
      createdAt: '2026-12-05T00:00:00.000Z',
      updatedAt: '2026-12-05T00:00:00.000Z',
    };
    const items: DeliveryPlanAdvanceResult['items'] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/delivery-plans' && init?.method === 'POST') {
        return jsonResponse(
          {
            plan,
            items,
            dispatchedItemIds: [],
            errors: [],
          },
          201,
        );
      }
      if (url === '/api/v1/delivery-plans/plan-1') {
        return jsonResponse({ plan, items });
      }
      if (url === '/api/v1/delivery-plans/plan-1/advance') {
        return jsonResponse({
          plan,
          items,
          dispatchedItemIds: ['item-1'],
          errors: [],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onUnauthorized = vi.fn();
    const api = createApiClient(
      (extra) => ({ authorization: 'Pat test-pat', ...extra }),
      onUnauthorized,
    );

    await expect(
      api.createDeliveryPlan({
        productId: 'product-1',
        requirementId: 'requirement-1',
        snapshotId: 'snapshot-1',
        projectIds: ['repo-a', 'repo-b'],
        unlockMode: 'on_pr_merged',
      }),
    ).resolves.toEqual({
      plan,
      items,
      dispatchedItemIds: [],
      errors: [],
    });
    await expect(api.getDeliveryPlan('plan-1')).resolves.toEqual({ plan, items });
    await expect(api.advanceDeliveryPlan('plan-1')).resolves.toEqual({
      plan,
      items,
      dispatchedItemIds: ['item-1'],
      errors: [],
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      headers: { authorization: 'Pat test-pat' },
      credentials: 'same-origin',
    });
    expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
      method: 'POST',
      headers: { authorization: 'Pat test-pat' },
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
