import { describe, expect, it } from 'vitest';
import {
  MAX_DELIVERY_PACKAGE_BYTES,
  buildRequirementReviewContext,
  detectImageContentType,
  diffMarkdownSections,
  injectPrototypeStorageShim,
  mintCapabilityToken,
  parseMarkdownSections,
  validateDeliveryPackage,
  verifyCapabilityToken,
} from './product-delivery-lint.js';

describe('product-delivery-lint', () => {
  it('auto-fixes version prefix, rejects path traversal, and applies configurable version policy warnings', () => {
    const okResult = validateDeliveryPackage(
      {
        versionLabel: '1.6',
        entryPrdPath: 'docs/prd.md',
        entryDemoPath: 'demo/index.html',
        files: [
          { path: 'docs/prd.md', kind: 'prd', contentUtf8: '# Overview\nHello\n## Scope\nDetails' },
          { path: 'demo/index.html', kind: 'demo_html', contentUtf8: '<html><body>Hi</body></html>' },
        ],
      },
      {
        versionPolicy: {
          pattern: '^v\\d+\\.\\d+$',
          requiredPrdSections: ['Overview', 'Acceptance'],
        },
      },
    );
    expect(okResult.ok).toBe(true);
    expect(okResult.versionLabel).toBe('v1.6');
    expect(okResult.fixes.some((f) => f.code === 'VERSION_PREFIX_NORMALIZED')).toBe(true);
    expect(okResult.warnings.some((w) => w.code === 'PRD_SECTION_MISSING')).toBe(true);
    expect(okResult.snapshotSha).toMatch(/^[a-f0-9]{64}$/);

    const badResult = validateDeliveryPackage({
      versionLabel: 'v1.6',
      entryPrdPath: 'docs/prd.md',
      files: [
        { path: '../secret.txt', kind: 'attachment', contentUtf8: 'nope' },
        { path: 'manifest.json', kind: 'attachment', contentUtf8: '{}' },
      ],
    });
    expect(badResult.ok).toBe(false);
    expect(badResult.errors.map((e) => e.code)).toContain('INVALID_FILE_PATH');
    expect(badResult.errors.map((e) => e.code)).toContain('ENTRY_PRD_MISSING');
  });

  it('rejects packages larger than 20MB', () => {
    const oversize = Buffer.alloc(MAX_DELIVERY_PACKAGE_BYTES + 1, 0x61).toString('base64');
    const result = validateDeliveryPackage({
      versionLabel: 'v1.0',
      entryPrdPath: 'prd.md',
      files: [{ path: 'prd.md', kind: 'prd', contentBase64: oversize }],
    });
    expect(result.ok).toBe(false);
    expect(result.errors.some((e) => e.code === 'PACKAGE_TOO_LARGE')).toBe(true);
  });

  it('parses markdown sections and diffs changed chapters', () => {
    const prev = '# Background\nOld\n## Scope\nSame';
    const next = '# Background\nUpdated\n## Scope\nSame\n## Rollout\nNew';
    expect(parseMarkdownSections(next).map((s) => s.anchor)).toEqual([
      'background',
      'scope',
      'rollout',
    ]);
    expect(diffMarkdownSections(prev, next)).toEqual(['Background', 'Rollout']);
  });

  it('builds anti-injection review context highlighting accepted comments', () => {
    const context = buildRequirementReviewContext({
      requirementSlug: 'checkout-v2',
      requirementTitle: 'Checkout V2',
      versionLabel: 'v2.0',
      snapshotId: 'snap-1',
      snapshotSha: 'a'.repeat(64),
      prdMarkdown: '# Goal\nShip checkout v2',
      demoPaths: ['demo/index.html'],
      comments: [
        {
          orgId: 'org-1',
          id: 'c1',
          requirementId: 'r1',
          snapshotId: 'snap-1',
          defectId: null,
          parentId: null,
          targetKind: 'snapshot_section',
          documentPath: 'prd.md',
          sectionAnchor: 'goal',
          sectionTitle: 'Goal',
          quote: '',
          body: '【采纳】支持多币种结算',
          attachments: [],
          resolved: false,
          resolvedByUserId: null,
          resolvedAt: null,
          authorUserId: 'u1',
          editedAt: null,
          createdAt: new Date().toISOString(),
        },
      ],
    });
    expect(context).toContain('ANTI-PROMPT-INJECTION');
    expect(context).toContain('【采纳】支持多币种结算');
    expect(context).toContain('demo/index.html');
  });

  it('validates image magic bytes and enforces capability token TTL and binding', () => {
    expect(detectImageContentType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png');
    expect(detectImageContentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImageContentType(Buffer.from('not-an-image'))).toBeNull();

    expect(() =>
      mintCapabilityToken({
        secret: 'test-secret',
        orgId: 'org-1',
        snapshotId: 'snap-1',
        snapshotSha: 'b'.repeat(64),
        aud: 'requirement-context',
        ttlSeconds: 901,
      }),
    ).toThrow();

    const minted = mintCapabilityToken({
      secret: 'test-secret',
      orgId: 'org-1',
      snapshotId: 'snap-1',
      snapshotSha: 'b'.repeat(64),
      aud: 'requirement-context',
      ttlSeconds: 900,
      nowSeconds: 1000,
    });
    expect(
      verifyCapabilityToken({
        secret: 'test-secret',
        token: minted.token,
        expectedAud: 'requirement-context',
        expectedOrgId: 'org-1',
        expectedSnapshotId: 'snap-1',
        expectedSnapshotSha: 'b'.repeat(64),
        nowSeconds: 1899,
      }),
    ).not.toBeNull();
    expect(
      verifyCapabilityToken({
        secret: 'test-secret',
        token: minted.token,
        expectedAud: 'requirement-context',
        nowSeconds: 1900,
      }),
    ).toBeNull();
  });

  it('injects prototypeStorageShim deterministically into HTML demos', () => {
    const html = '<!doctype html><html><head><title>Demo</title></head><body>Hi</body></html>';
    const injected = injectPrototypeStorageShim(html, {
      snapshotId: 'snap-1',
      consoleOrigin: 'http://127.0.0.1:14100',
    });
    expect(injected).toContain('data-aidevos-preview-shim');
    expect(injected).toContain('aidevos-proto-storage');
    expect(injected).toContain('http://127.0.0.1:14100');
  });
});
