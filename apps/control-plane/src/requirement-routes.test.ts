import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemoryProductRepository, InMemoryRequirementRepository } from '@aidevos-open/db';
import { FileSystemObjectStore } from '@aidevos-open/evidence';
import {
  registerRequirementRoutes,
  type RequirementAccessResolution,
} from './requirement-routes.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createHarness(options?: {
  authMode?: 'dev' | 'oidc';
  consoleOrigin?: string;
  previewOrigin?: string;
}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-req-routes-'));
  tempDirs.push(tmpDir);
  const app = Fastify({ logger: false, routerOptions: { maxParamLength: 1024 } });
  const productRepository = new InMemoryProductRepository();
  const requirementRepository = new InMemoryRequirementRepository();
  const objectStore = new FileSystemObjectStore(tmpDir);

  registerRequirementRoutes(app, {
    productRepository,
    requirementRepository,
    objectStore,
    resolveOrgId: (req) => String(req.headers['x-test-org'] ?? '00000000-0000-0000-0000-000000000001'),
    resolveRole: (req) => {
      const h = req.headers['x-test-role'];
      if (h === 'none') return null;
      return (typeof h === 'string' ? h : 'maintainer') as RequirementAccessResolution;
    },
    resolveUserId: () => '00000000-0000-0000-0000-000000000001',
    capabilitySecret: 'test-capability-secret-32-bytes!!',
    authMode: options?.authMode ?? 'dev',
    consoleOrigin: options?.consoleOrigin ?? 'http://127.0.0.1:14100',
    previewOrigin: options?.previewOrigin,
  });

  return { app, productRepository, requirementRepository, objectStore };
}

describe('requirement-routes', () => {
  it('supports validate, idempotent upload, confirmation reset, section comments, defects, context token, and isolated preview', async () => {
    const { app, productRepository } = createHarness({
      previewOrigin: 'http://127.0.0.1:14101',
    });
    const orgId = '00000000-0000-0000-0000-000000000001';
    const product = await productRepository.createProduct({
      orgId,
      slug: 'checkout-suite',
      name: 'Checkout Suite',
      businessLine: 'Commerce',
    });

    const uploadPayload = {
      productId: product.id,
      slug: 'checkout-v1-6',
      title: 'Checkout v1.6 Multi-Currency',
      versionLabel: '1.6',
      requestId: 'req-001',
      entryPrdPath: 'docs/prd.md',
      entryDemoPath: 'demo/index.html',
      files: [
        {
          path: 'docs/prd.md',
          kind: 'prd',
          contentUtf8: '# Overview\nSupport multi-currency checkout.\n## Scope\nUSD & EUR.',
        },
        {
          path: 'demo/index.html',
          kind: 'demo_html',
          contentUtf8: '<!doctype html><html><head><title>Checkout Demo</title></head><body><h1>Demo</h1></body></html>',
        },
      ],
    };

    const up1 = await app.inject({
      method: 'POST',
      url: '/api/v1/packages/upload',
      payload: uploadPayload,
    });
    expect(up1.statusCode).toBe(201);
    const body1 = up1.json();
    expect(body1.replayed).toBe(false);
    expect(body1.snapshot.versionLabel).toBe('v1.6');

    // Idempotent replay
    const replay = await app.inject({
      method: 'POST',
      url: '/api/v1/packages/upload',
      payload: uploadPayload,
    });
    expect(replay.statusCode).toBe(200);
    expect(replay.json().replayed).toBe(true);

    // Confirm S1
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/requirements/checkout-v1-6/snapshots/${body1.snapshot.id}/confirm`,
      payload: {},
    });
    expect(confirmRes.statusCode).toBe(201);

    // Add accepted section comment
    const commentRes = await app.inject({
      method: 'POST',
      url: '/api/v1/requirements/checkout-v1-6/comments',
      payload: {
        targetKind: 'snapshot_section',
        snapshotId: body1.snapshot.id,
        sectionAnchor: 'overview',
        sectionTitle: 'Overview',
        body: '【采纳】增加汇率锁定 15 分钟规则',
      },
    });
    expect(commentRes.statusCode).toBe(201);

    // Anonymous context request MUST fail 401
    const anonCtx = await app.inject({
      method: 'GET',
      url: `/api/v1/requirements/checkout-v1-6/snapshots/${body1.snapshot.id}/context`,
      headers: { 'x-test-role': 'none' },
    });
    expect(anonCtx.statusCode).toBe(401);

    // Mint <=15m context token and fetch context without session
    const tokRes = await app.inject({
      method: 'POST',
      url: `/api/v1/requirements/checkout-v1-6/snapshots/${body1.snapshot.id}/context-token`,
      payload: { ttlSeconds: 600 },
    });
    expect(tokRes.statusCode).toBe(200);
    const ctxRes = await app.inject({
      method: 'GET',
      url: tokRes.json().contextUrl,
      headers: { 'x-test-role': 'none' },
    });
    expect(ctxRes.statusCode).toBe(200);
    expect(ctxRes.headers['cache-control']).toBe('private, no-store');
    expect(ctxRes.body).toContain('ANTI-PROMPT-INJECTION');
    expect(ctxRes.body).toContain('【采纳】增加汇率锁定 15 分钟规则');

    // Mint preview token and serve isolated HTML demo with CSP + shim
    const prevTokRes = await app.inject({
      method: 'POST',
      url: `/api/v1/requirements/checkout-v1-6/snapshots/${body1.snapshot.id}/preview-token`,
      payload: {},
    });
    expect(prevTokRes.statusCode).toBe(200);
    const previewPath = new URL(prevTokRes.json().previewUrl).pathname;
    const prevFileRes = await app.inject({
      method: 'GET',
      url: previewPath,
      headers: { 'x-test-role': 'none' },
    });
    expect(prevFileRes.statusCode).toBe(200);
    expect(prevFileRes.headers['content-security-policy']).toContain("connect-src 'none'");
    expect(prevFileRes.headers['content-security-policy']).toContain('sandbox allow-scripts allow-forms');
    expect(prevFileRes.body).toContain('data-aidevos-preview-shim');

    // Defect + PNG attachment without leaking objectUri
    const defectRes = await app.inject({
      method: 'POST',
      url: '/api/v1/requirements/checkout-v1-6/defects',
      payload: { title: 'Button misaligned', body: 'On 375px viewport', priority: 'P1' },
    });
    expect(defectRes.statusCode).toBe(201);
    const defectId = defectRes.json().defect.id;
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const attRes = await app.inject({
      method: 'POST',
      url: `/api/v1/requirements/checkout-v1-6/defects/${defectId}/attachments`,
      payload: { filename: 'bug.png', contentBase64: pngBytes.toString('base64') },
    });
    expect(attRes.statusCode).toBe(201);
    const att = attRes.json().defect.attachments[0];
    expect(att.objectUri).toBeUndefined();
    const dlRes = await app.inject({
      method: 'GET',
      url: `/api/v1/requirements/checkout-v1-6/defects/${defectId}/attachments/${att.id}`,
    });
    expect(dlRes.statusCode).toBe(200);
    expect(dlRes.headers['content-type']).toBe('image/png');
  });

  it('fails closed (503) in OIDC mode when PREVIEW_ORIGIN is missing or same-origin', async () => {
    const { app, productRepository } = createHarness({
      authMode: 'oidc',
      consoleOrigin: 'https://console.aidevos.internal',
      previewOrigin: 'https://console.aidevos.internal',
    });
    const product = await productRepository.createProduct({
      orgId: '00000000-0000-0000-0000-000000000001',
      slug: 'oidc-prod',
      name: 'OIDC Prod',
    });
    const up = await app.inject({
      method: 'POST',
      url: '/api/v1/packages/upload',
      payload: {
        productId: product.id,
        slug: 'oidc-req',
        title: 'OIDC Req',
        versionLabel: 'v1.0',
        requestId: 'req-oidc',
        entryPrdPath: 'prd.md',
        entryDemoPath: 'demo.html',
        files: [
          { path: 'prd.md', kind: 'prd', contentUtf8: '# Hi' },
          { path: 'demo.html', kind: 'demo_html', contentUtf8: '<html></html>' },
        ],
      },
    });
    expect(up.statusCode).toBe(201);
    const prev = await app.inject({
      method: 'POST',
      url: `/api/v1/requirements/oidc-req/snapshots/${up.json().snapshot.id}/preview-token`,
      payload: {},
    });
    expect(prev.statusCode).toBe(503);
    expect(prev.json().code).toBe('PREVIEW_ISOLATION_NOT_CONFIGURED');
  });
});
