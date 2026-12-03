import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  type Requirement,
  type RequirementAttachment,
  type RequirementComment,
  type RequirementDefect,
  type RequirementSnapshot,
  type RequirementSnapshotFile,
  type RequirementSource,
  type RequirementStatus,
} from '@aidevos-open/contracts';
import {
  RequirementConflictError,
  type ProductRepository,
  type RequirementRepository,
} from '@aidevos-open/db';
import type { ObjectStore } from '@aidevos-open/evidence';
import {
  MAX_DEFECT_ATTACHMENT_BYTES,
  MAX_DELIVERY_PACKAGE_BYTES,
  buildRequirementReviewContext,
  detectImageContentType,
  injectPrototypeStorageShim,
  mintCapabilityToken,
  parseMarkdownSections,
  validateDeliveryPackage,
  verifyCapabilityToken,
  type DeliveryPackageFileInput,
} from './product-delivery-lint.js';

export type RequirementAccessRole = 'viewer' | 'reviewer' | 'maintainer' | 'owner';
export type RequirementAccessResolution = RequirementAccessRole | null;

export interface RequirementRouteDeps {
  requirementRepository: RequirementRepository;
  productRepository: ProductRepository;
  objectStore: ObjectStore;
  resolveOrgId: (request: FastifyRequest) => string;
  resolveRole: (request: FastifyRequest) => RequirementAccessResolution;
  resolveUserId: (request: FastifyRequest) => string | null;
  capabilitySecret: string;
  authMode: 'dev' | 'oidc';
  consoleOrigin: string;
  previewOrigin?: string;
}

const ROLE_RANK: Record<RequirementAccessRole, number> = {
  viewer: 0,
  reviewer: 1,
  maintainer: 2,
  owner: 3,
};

const SYSTEM_FALLBACK_USER_ID = '00000000-0000-0000-0000-000000000001';

class RequirementRouteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RequirementRouteError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function unwrapBody(value: unknown): Record<string, unknown> {
  const raw = isRecord(value) && '__parsed' in value ? value.__parsed : value;
  if (!isRecord(raw)) {
    throw new RequirementRouteError(400, 'INVALID_BODY', 'Request body must be a JSON object');
  }
  return raw;
}

function requireRole(
  request: FastifyRequest,
  deps: RequirementRouteDeps,
  minimum: RequirementAccessRole,
): void {
  const role = deps.resolveRole(request);
  if (!role) {
    throw new RequirementRouteError(401, 'UNAUTHORIZED', 'Authentication is required');
  }
  if (ROLE_RANK[role] < ROLE_RANK[minimum]) {
    throw new RequirementRouteError(403, 'FORBIDDEN', `Role ${minimum} or higher is required`);
  }
}

function sanitizeAttachment(att: RequirementAttachment): Omit<RequirementAttachment, 'objectUri'> {
  return {
    id: att.id,
    sha256: att.sha256,
    filename: att.filename,
    contentType: att.contentType,
    sizeBytes: att.sizeBytes,
  };
}

function sanitizeDefect(defect: RequirementDefect): Omit<RequirementDefect, 'attachments'> & {
  attachments: Array<Omit<RequirementAttachment, 'objectUri'>>;
} {
  return {
    ...defect,
    attachments: defect.attachments.map(sanitizeAttachment),
  };
}

function sanitizeComment(comment: RequirementComment): Omit<RequirementComment, 'attachments'> & {
  attachments: Array<Omit<RequirementAttachment, 'objectUri'>>;
} {
  return {
    ...comment,
    attachments: comment.attachments.map(sanitizeAttachment),
  };
}

function originsShareSite(originA: string, originB: string): boolean {
  try {
    const a = new URL(originA);
    const b = new URL(originB);
    return a.origin === b.origin;
  } catch {
    return true;
  }
}

function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof RequirementRouteError) {
    return reply.code(error.status).send({ error: error.message, code: error.code });
  }
  if (error instanceof RequirementConflictError) {
    return reply.code(409).send({ error: error.message, code: error.reason });
  }
  const message = error instanceof Error ? error.message : 'Internal server error';
  return reply.code(400).send({ error: message, code: 'REQUIREMENT_BAD_REQUEST' });
}

async function findRequirementBySlug(
  repo: RequirementRepository,
  orgId: string,
  slug: string,
): Promise<Requirement | null> {
  const all = await repo.listRequirements(orgId, { includeArchived: true });
  return all.find((r) => r.slug === slug) ?? null;
}

export function registerRequirementRoutes(
  app: FastifyInstance,
  deps: RequirementRouteDeps,
): void {
  const deliverySpecHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      requireRole(request, deps, 'viewer');
      return reply.send({
        specVersion: '1.0',
        limits: {
          maxPackageBytes: MAX_DELIVERY_PACKAGE_BYTES,
          maxDefectAttachmentBytes: MAX_DEFECT_ATTACHMENT_BYTES,
          maxDefectAttachments: 8,
        },
        requiredFields: ['productId', 'slug', 'title', 'versionLabel', 'requestId', 'entryPrdPath', 'files'],
        supportedSources: ['cli', 'web', 'api', 'import'],
      });
    } catch (error) {
      return sendError(reply, error);
    }
  };

  app.get('/api/v1/delivery-spec', deliverySpecHandler);
  app.get('/api/spec', deliverySpecHandler);

  app.post('/api/v1/packages/validate', async (request, reply) => {
    try {
      requireRole(request, deps, 'maintainer');
      const orgId = deps.resolveOrgId(request);
      const body = unwrapBody(request.body);
      const productId = typeof body.productId === 'string' ? body.productId : undefined;
      const productTopology = productId ? await deps.productRepository.getProduct(orgId, productId) : null;

      const result = validateDeliveryPackage(
        {
          versionLabel: String(body.versionLabel ?? ''),
          entryPrdPath: String(body.entryPrdPath ?? ''),
          entryDemoPath: typeof body.entryDemoPath === 'string' ? body.entryDemoPath : null,
          aiContextPath: typeof body.aiContextPath === 'string' ? body.aiContextPath : null,
          files: Array.isArray(body.files) ? (body.files as DeliveryPackageFileInput[]) : [],
        },
        { versionPolicy: productTopology?.product.versionPolicy },
      );

      return reply.send({
        ok: result.ok,
        versionLabel: result.versionLabel,
        snapshotSha: result.snapshotSha,
        totalBytes: result.totalBytes,
        errors: result.errors,
        fixes: result.fixes,
        warnings: result.warnings,
        changedSections: result.changedSections,
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post('/api/v1/packages/upload', async (request, reply) => {
    try {
      requireRole(request, deps, 'maintainer');
      const orgId = deps.resolveOrgId(request);
      const actorUserId = deps.resolveUserId(request) ?? SYSTEM_FALLBACK_USER_ID;
      const body = unwrapBody(request.body);

      const productId = String(body.productId ?? '').trim();
      const slug = String(body.slug ?? '').trim();
      const title = String(body.title ?? '').trim();
      const requestId = String(body.requestId ?? '').trim();
      if (!productId || !slug || !title || !requestId) {
        throw new RequirementRouteError(
          400,
          'MISSING_FIELDS',
          'productId, slug, title, and requestId are required',
        );
      }

      const productTopology = await deps.productRepository.getProduct(orgId, productId);
      if (!productTopology) {
        throw new RequirementRouteError(404, 'PRODUCT_NOT_FOUND', `Product ${productId} not found`);
      }

      const existing = await findRequirementBySlug(deps.requirementRepository, orgId, slug);
      let previousPrdMarkdown: string | undefined;
      if (existing?.latestSnapshotId) {
        const prevSnap = await deps.requirementRepository.getSnapshot(
          orgId,
          existing.latestSnapshotId,
        );
        const prevPrd = prevSnap?.filesManifest.find((f) => f.path === prevSnap.entryPrdPath);
        if (prevPrd) {
          previousPrdMarkdown = (
            await deps.objectStore.getBytes(prevPrd.objectUri, prevPrd.sha256)
          ).toString('utf8');
        }
      }

      const validation = validateDeliveryPackage(
        {
          versionLabel: String(body.versionLabel ?? ''),
          entryPrdPath: String(body.entryPrdPath ?? ''),
          entryDemoPath: typeof body.entryDemoPath === 'string' ? body.entryDemoPath : null,
          aiContextPath: typeof body.aiContextPath === 'string' ? body.aiContextPath : null,
          files: Array.isArray(body.files) ? (body.files as DeliveryPackageFileInput[]) : [],
        },
        {
          versionPolicy: productTopology.product.versionPolicy,
          previousPrdMarkdown,
        },
      );
      if (!validation.ok) {
        return reply.code(400).send({
          ok: false,
          code: 'PACKAGE_VALIDATION_FAILED',
          errors: validation.errors,
          fixes: validation.fixes,
          warnings: validation.warnings,
        });
      }

      // Check idempotent replay before writing objects
      if (existing) {
        const existingSnapshots = await deps.requirementRepository.listSnapshots(orgId, existing.id);
        const replay = existingSnapshots.find((s) => s.requestId === requestId);
        if (replay) {
          if (replay.snapshotSha === validation.snapshotSha) {
            return reply.code(200).send({
              ok: true,
              replayed: true,
              requirement: existing,
              snapshot: replay,
              fixes: validation.fixes,
              warnings: validation.warnings,
            });
          }
          throw new RequirementConflictError(
            `requestId ${requestId} already used with a different snapshotSha`,
            'REQUEST_ID_SNAPSHOT_SHA_MISMATCH',
          );
        }
      }

      const filesManifest: RequirementSnapshotFile[] = [];
      for (const file of validation.files) {
        const stored = await deps.objectStore.putBytes(
          `requirements/${orgId}/${slug}/${validation.snapshotSha}/${file.path}`,
          file.bytes,
        );
        filesManifest.push({
          path: file.path,
          objectUri: stored.uri,
          sha256: stored.sha256,
          contentType: file.contentType,
          sizeBytes: stored.sizeBytes,
        });
      }

      const manifestRef = await deps.objectStore.putJson(
        `requirements/${orgId}/${slug}/${validation.snapshotSha}/manifest.json`,
        {
          slug,
          versionLabel: validation.versionLabel,
          snapshotSha: validation.snapshotSha,
          files: filesManifest,
        },
      );

      const aiContextPath =
        typeof body.aiContextPath === 'string' && body.aiContextPath.trim()
          ? body.aiContextPath.trim()
          : null;
      const aiContextFile = aiContextPath
        ? filesManifest.find((f) => f.path === aiContextPath)
        : null;
      const aiContextUri = aiContextFile?.objectUri ?? manifestRef.uri;

      const requirement =
        existing ??
        (await deps.requirementRepository.createRequirement({
          orgId,
          productId,
          slug,
          module: typeof body.module === 'string' ? body.module : '',
          businessTags: Array.isArray(body.businessTags)
            ? body.businessTags.map(String)
            : [],
          status: (typeof body.status === 'string' ? body.status : 'in_review') as RequirementStatus,
          notes: typeof body.notes === 'string' && body.notes.trim() ? body.notes : title,
        }));

      const published = await deps.requirementRepository.publishRequirementSnapshot({
        orgId,
        requirementId: requirement.id,
        versionLabel: validation.versionLabel,
        baseSnapshotId:
          typeof body.baseSnapshotId === 'string' && body.baseSnapshotId.trim()
            ? body.baseSnapshotId.trim()
            : existing?.latestSnapshotId ?? null,
        requestId,
        snapshotSha: validation.snapshotSha,
        manifestUri: manifestRef.uri,
        aiContextUri,
        entryPrdPath: String(body.entryPrdPath).trim(),
        entryDemoPath:
          typeof body.entryDemoPath === 'string' && body.entryDemoPath.trim()
            ? body.entryDemoPath.trim()
            : undefined,
        filesManifest,
        changeSummary: String(body.changeSummary ?? 'Initial package upload'),
        changeReason: String(body.changeReason ?? 'Product iteration delivery'),
        source: (typeof body.source === 'string' ? body.source : 'api') as RequirementSource,
        warnings: validation.warnings,
        changedSections: validation.changedSections.map((sectionTitle) => ({ title: sectionTitle })),
        submittedByUserId: actorUserId,
      });

      return reply.code(201).send({
        ok: true,
        replayed: false,
        requirement: published.requirement,
        snapshot: published.snapshot,
        fixes: validation.fixes,
        warnings: validation.warnings,
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get('/api/v1/requirements', async (request, reply) => {
    try {
      requireRole(request, deps, 'viewer');
      const orgId = deps.resolveOrgId(request);
      const query = (request.query ?? {}) as Record<string, string | undefined>;
      const includeArchived = query.archived === 'true' || query.includeArchived === 'true';
      let items = await deps.requirementRepository.listRequirements(orgId, {
        includeArchived,
        productId: query.productId || undefined,
        status: (query.status as RequirementStatus | undefined) || undefined,
      });

      if (query.reviewStatus === 'confirmed') {
        items = items.filter(
          (r) => r.confirmedSnapshotId !== null && r.confirmedSnapshotId === r.latestSnapshotId,
        );
      } else if (query.reviewStatus === 'pending') {
        items = items.filter(
          (r) => r.confirmedSnapshotId === null || r.confirmedSnapshotId !== r.latestSnapshotId,
        );
      }

      if (query.q?.trim()) {
        const needle = query.q.trim().toLowerCase();
        items = items.filter(
          (r) =>
            r.slug.toLowerCase().includes(needle) ||
            r.notes.toLowerCase().includes(needle) ||
            r.module.toLowerCase().includes(needle),
        );
      }

      return reply.send({ requirements: items });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get<{ Params: { slug: string } }>('/api/v1/requirements/:slug', async (request, reply) => {
    try {
      requireRole(request, deps, 'viewer');
      const orgId = deps.resolveOrgId(request);
      const requirement = await findRequirementBySlug(
        deps.requirementRepository,
        orgId,
        request.params.slug,
      );
      if (!requirement) {
        throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
      }
      const snapshots = await deps.requirementRepository.listSnapshots(orgId, requirement.id);
      const latestSnapshot =
        snapshots.find((s) => s.id === requirement.latestSnapshotId) ?? snapshots[0] ?? null;
      const confirmations = latestSnapshot
        ? await deps.requirementRepository.listConfirmations(orgId, latestSnapshot.id)
        : [];
      const comments = latestSnapshot
        ? (
            await deps.requirementRepository.listComments(orgId, {
              snapshotId: latestSnapshot.id,
            })
          ).map(sanitizeComment)
        : [];
      const defects = (await deps.requirementRepository.listDefects(orgId, requirement.id)).map(
        sanitizeDefect,
      );

      let latestPrdMarkdown = '';
      if (latestSnapshot) {
        const prdFile = latestSnapshot.filesManifest.find(
          (f) => f.path === latestSnapshot.entryPrdPath,
        );
        if (prdFile) {
          latestPrdMarkdown = (
            await deps.objectStore.getBytes(prdFile.objectUri, prdFile.sha256)
          ).toString('utf8');
        }
      }

      return reply.send({
        requirement,
        snapshots,
        confirmations,
        comments,
        defects,
        latestPrdMarkdown,
        latestSections: latestPrdMarkdown ? parseMarkdownSections(latestPrdMarkdown) : [],
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post<{ Params: { slug: string; snapshotId: string } }>(
    '/api/v1/requirements/:slug/snapshots/:snapshotId/confirm',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'reviewer');
        const orgId = deps.resolveOrgId(request);
        const actorUserId = deps.resolveUserId(request) ?? SYSTEM_FALLBACK_USER_ID;
        const requirement = await findRequirementBySlug(
          deps.requirementRepository,
          orgId,
          request.params.slug,
        );
        if (!requirement) {
          throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
        }
        const snapshot = await deps.requirementRepository.getSnapshot(
          orgId,
          request.params.snapshotId,
        );
        if (!snapshot || snapshot.requirementId !== requirement.id) {
          throw new RequirementRouteError(404, 'SNAPSHOT_NOT_FOUND', 'Snapshot not found');
        }
        const confirmation = await deps.requirementRepository.confirmSnapshot({
          orgId,
          snapshotId: snapshot.id,
          snapshotSha: snapshot.snapshotSha,
          actorUserId,
        });
        return reply.code(201).send({ ok: true, confirmation });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { slug: string; snapshotId: string } }>(
    '/api/v1/requirements/:slug/snapshots/:snapshotId/context-token',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'viewer');
        const orgId = deps.resolveOrgId(request);
        const requirement = await findRequirementBySlug(
          deps.requirementRepository,
          orgId,
          request.params.slug,
        );
        if (!requirement) {
          throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
        }
        const snapshot = await deps.requirementRepository.getSnapshot(
          orgId,
          request.params.snapshotId,
        );
        if (!snapshot || snapshot.requirementId !== requirement.id) {
          throw new RequirementRouteError(404, 'SNAPSHOT_NOT_FOUND', 'Snapshot not found');
        }
        const body = request.body ? unwrapBody(request.body) : {};
        const ttlSeconds =
          typeof body.ttlSeconds === 'number' ? body.ttlSeconds : undefined;
        const minted = mintCapabilityToken({
          secret: deps.capabilitySecret,
          orgId,
          snapshotId: snapshot.id,
          snapshotSha: snapshot.snapshotSha,
          aud: 'requirement-context',
          ttlSeconds,
        });
        return reply.send({
          token: minted.token,
          expiresAt: new Date(minted.exp * 1000).toISOString(),
          contextUrl: `/api/v1/requirements/${encodeURIComponent(requirement.slug)}/snapshots/${snapshot.id}/context?token=${encodeURIComponent(minted.token)}`,
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.get<{ Params: { slug: string; snapshotId: string } }>(
    '/api/v1/requirements/:slug/snapshots/:snapshotId/context',
    async (request, reply) => {
      try {
        const query = (request.query ?? {}) as Record<string, string | undefined>;
        const tokenParam = query.token?.trim();
        let orgId: string;
        if (tokenParam) {
          const verified = verifyCapabilityToken({
            secret: deps.capabilitySecret,
            token: tokenParam,
            expectedAud: 'requirement-context',
            expectedSnapshotId: request.params.snapshotId,
          });
          if (!verified) {
            throw new RequirementRouteError(
              401,
              'INVALID_CONTEXT_TOKEN',
              'Invalid or expired context capability token',
            );
          }
          orgId = verified.orgId;
        } else {
          requireRole(request, deps, 'viewer');
          orgId = deps.resolveOrgId(request);
        }

        const requirement = await findRequirementBySlug(
          deps.requirementRepository,
          orgId,
          request.params.slug,
        );
        if (!requirement) {
          throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
        }
        const snapshot = await deps.requirementRepository.getSnapshot(
          orgId,
          request.params.snapshotId,
        );
        if (!snapshot || snapshot.requirementId !== requirement.id) {
          throw new RequirementRouteError(404, 'SNAPSHOT_NOT_FOUND', 'Snapshot not found');
        }

        const prdFile = snapshot.filesManifest.find((f) => f.path === snapshot.entryPrdPath);
        const prdMarkdown = prdFile
          ? (await deps.objectStore.getBytes(prdFile.objectUri, prdFile.sha256)).toString('utf8')
          : '';
        const comments = await deps.requirementRepository.listComments(orgId, {
          snapshotId: snapshot.id,
        });
        const demoPaths = snapshot.filesManifest
          .filter((f) => f.contentType.startsWith('text/html'))
          .map((f) => f.path);

        const markdown = buildRequirementReviewContext({
          requirementSlug: requirement.slug,
          requirementTitle: requirement.notes || requirement.slug,
          versionLabel: snapshot.versionLabel,
          snapshotId: snapshot.id,
          snapshotSha: snapshot.snapshotSha,
          prdMarkdown,
          demoPaths,
          comments,
        });

        return reply
          .header('Cache-Control', 'private, no-store')
          .header('Content-Type', 'text/markdown; charset=utf-8')
          .send(markdown);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  // Isolated HTML Demo Preview capability token minting (fail-closed in OIDC/production)
  app.post<{ Params: { slug: string; snapshotId: string } }>(
    '/api/v1/requirements/:slug/snapshots/:snapshotId/preview-token',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'viewer');
        const orgId = deps.resolveOrgId(request);
        const isProdOrOidc = deps.authMode === 'oidc' || process.env.NODE_ENV === 'production';
        if (
          isProdOrOidc &&
          (!deps.previewOrigin || originsShareSite(deps.previewOrigin, deps.consoleOrigin))
        ) {
          return reply.code(503).send({
            code: 'PREVIEW_ISOLATION_NOT_CONFIGURED',
            error:
              'Isolated PREVIEW_ORIGIN distinct from CONSOLE_ORIGIN is required in OIDC/production mode',
          });
        }

        const requirement = await findRequirementBySlug(
          deps.requirementRepository,
          orgId,
          request.params.slug,
        );
        if (!requirement) {
          throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
        }
        const snapshot = await deps.requirementRepository.getSnapshot(
          orgId,
          request.params.snapshotId,
        );
        if (!snapshot || snapshot.requirementId !== requirement.id || !snapshot.entryDemoPath) {
          throw new RequirementRouteError(404, 'DEMO_NOT_FOUND', 'Snapshot HTML demo not found');
        }

        const minted = mintCapabilityToken({
          secret: deps.capabilitySecret,
          orgId,
          snapshotId: snapshot.id,
          snapshotSha: snapshot.snapshotSha,
          aud: 'demo-preview',
        });
        const base = (deps.previewOrigin ?? deps.consoleOrigin).replace(/\/+$/, '');
        return reply.send({
          token: minted.token,
          expiresAt: new Date(minted.exp * 1000).toISOString(),
          previewUrl: `${base}/preview/${encodeURIComponent(minted.token)}/files/${snapshot.entryDemoPath}`,
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  // Isolated preview file route (also mounted by standalone apps/preview-gateway)
  app.get<{ Params: { access: string; '*': string } }>(
    '/preview/:access/files/*',
    async (request, reply) => {
      try {
        const verified = verifyCapabilityToken({
          secret: deps.capabilitySecret,
          token: request.params.access,
          expectedAud: 'demo-preview',
        });
        if (!verified) {
          return reply.code(401).send({ code: 'INVALID_PREVIEW_TOKEN', error: 'Invalid or expired preview token' });
        }
        const requestedPath = request.params['*'].replace(/^\/+/, '');
        const snapshot = await deps.requirementRepository.getSnapshot(
          verified.orgId,
          verified.snapshotId,
        );
        if (!snapshot || snapshot.snapshotSha !== verified.snapshotSha) {
          return reply.code(404).send({ code: 'SNAPSHOT_NOT_FOUND', error: 'Snapshot not found' });
        }
        const fileEntry = snapshot.filesManifest.find(
          (f) =>
            f.path === requestedPath &&
            f.path !== snapshot.entryPrdPath &&
            !f.path.toLowerCase().endsWith('.md'),
        );
        if (!fileEntry) {
          return reply.code(404).send({ code: 'PREVIEW_FILE_NOT_FOUND', error: 'Preview asset not found' });
        }

        const rawBytes = await deps.objectStore.getBytes(fileEntry.objectUri, fileEntry.sha256);
        const isHtml = fileEntry.contentType.startsWith('text/html');
        const payload = isHtml
          ? Buffer.from(
              injectPrototypeStorageShim(rawBytes.toString('utf8'), {
                snapshotId: snapshot.id,
                consoleOrigin: deps.consoleOrigin,
              }),
              'utf8',
            )
          : rawBytes;

        return reply
          .header(
            'Content-Security-Policy',
            `sandbox allow-scripts allow-forms; default-src 'self' data: blob:; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors ${deps.consoleOrigin}`,
          )
          .header('X-Content-Type-Options', 'nosniff')
          .header('Referrer-Policy', 'no-referrer')
          .header('Cache-Control', 'private, no-store')
          .header('Content-Type', fileEntry.contentType)
          .send(payload);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.get<{ Params: { slug: string } }>(
    '/api/v1/requirements/:slug/comments',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'viewer');
        const orgId = deps.resolveOrgId(request);
        const requirement = await findRequirementBySlug(
          deps.requirementRepository,
          orgId,
          request.params.slug,
        );
        if (!requirement) {
          throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
        }
        const query = (request.query ?? {}) as Record<string, string | undefined>;
        const comments = await deps.requirementRepository.listComments(orgId, {
          snapshotId: query.snapshotId || requirement.latestSnapshotId || undefined,
          defectId: query.defectId || undefined,
        });
        return reply.send({ comments: comments.map(sanitizeComment) });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { slug: string } }>(
    '/api/v1/requirements/:slug/comments',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'reviewer');
        const orgId = deps.resolveOrgId(request);
        const actorUserId = deps.resolveUserId(request) ?? SYSTEM_FALLBACK_USER_ID;
        const requirement = await findRequirementBySlug(
          deps.requirementRepository,
          orgId,
          request.params.slug,
        );
        if (!requirement) {
          throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
        }
        const body = unwrapBody(request.body);
        const targetKind =
          body.targetKind === 'defect' ? 'defect' : 'snapshot_section';
        const comment = await deps.requirementRepository.createComment({
          orgId,
          requirementId: requirement.id,
          targetKind,
          snapshotId:
            targetKind === 'snapshot_section'
              ? String(body.snapshotId ?? requirement.latestSnapshotId ?? '')
              : null,
          defectId: targetKind === 'defect' ? String(body.defectId ?? '') : null,
          parentId: typeof body.parentId === 'string' && body.parentId ? body.parentId : null,
          documentPath: typeof body.documentPath === 'string' ? body.documentPath : undefined,
          sectionAnchor: typeof body.sectionAnchor === 'string' ? body.sectionAnchor : undefined,
          sectionTitle: typeof body.sectionTitle === 'string' ? body.sectionTitle : undefined,
          quote: typeof body.quote === 'string' ? body.quote : '',
          body: String(body.body ?? ''),
          authorUserId: actorUserId,
        });
        return reply.code(201).send({ comment: sanitizeComment(comment) });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.patch<{ Params: { slug: string; commentId: string } }>(
    '/api/v1/requirements/:slug/comments/:commentId',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'reviewer');
        const orgId = deps.resolveOrgId(request);
        const actorUserId = deps.resolveUserId(request) ?? SYSTEM_FALLBACK_USER_ID;
        const body = unwrapBody(request.body);
        const updated = await deps.requirementRepository.updateComment({
          orgId,
          commentId: request.params.commentId,
          body: typeof body.body === 'string' ? body.body : undefined,
          resolved: typeof body.resolved === 'boolean' ? body.resolved : undefined,
          resolvedByUserId: body.resolved === true ? actorUserId : null,
        });
        if (!updated) {
          throw new RequirementRouteError(404, 'COMMENT_NOT_FOUND', 'Comment not found');
        }
        return reply.send({ comment: sanitizeComment(updated) });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.get<{ Params: { slug: string } }>(
    '/api/v1/requirements/:slug/defects',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'viewer');
        const orgId = deps.resolveOrgId(request);
        const requirement = await findRequirementBySlug(
          deps.requirementRepository,
          orgId,
          request.params.slug,
        );
        if (!requirement) {
          throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
        }
        const defects = await deps.requirementRepository.listDefects(orgId, requirement.id);
        return reply.send({ defects: defects.map(sanitizeDefect) });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { slug: string } }>(
    '/api/v1/requirements/:slug/defects',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'reviewer');
        const orgId = deps.resolveOrgId(request);
        const actorUserId = deps.resolveUserId(request) ?? SYSTEM_FALLBACK_USER_ID;
        const requirement = await findRequirementBySlug(
          deps.requirementRepository,
          orgId,
          request.params.slug,
        );
        if (!requirement) {
          throw new RequirementRouteError(404, 'REQUIREMENT_NOT_FOUND', 'Requirement not found');
        }
        const body = unwrapBody(request.body);
        const defect = await deps.requirementRepository.createDefect({
          orgId,
          requirementId: requirement.id,
          snapshotId: requirement.latestSnapshotId,
          title: String(body.title ?? ''),
          description: String(body.description ?? body.body ?? ''),
          priority: (typeof body.priority === 'string' ? body.priority : 'P2') as RequirementDefect['priority'],
          status: 'open',
          createdByUserId: actorUserId,
        });
        return reply.code(201).send({ defect: sanitizeDefect(defect) });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { slug: string; defectId: string } }>(
    '/api/v1/requirements/:slug/defects/:defectId/attachments',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'reviewer');
        const orgId = deps.resolveOrgId(request);
        const body = unwrapBody(request.body);
        const filename = String(body.filename ?? 'attachment.png').trim();
        const bytes = Buffer.from(String(body.contentBase64 ?? ''), 'base64');
        const detected = detectImageContentType(bytes);
        if (!detected) {
          throw new RequirementRouteError(
            400,
            'INVALID_ATTACHMENT',
            'Attachment must be a valid PNG/JPEG/WebP/GIF image <= 8MB',
          );
        }
        const attachmentId = crypto.randomUUID();
        const stored = await deps.objectStore.putBytes(
          `defects/${orgId}/${request.params.defectId}/${attachmentId}`,
          bytes,
        );
        const updated = await deps.requirementRepository.appendDefectAttachments({
          orgId,
          defectId: request.params.defectId,
          attachments: [
            {
              id: attachmentId,
              objectUri: stored.uri,
              sha256: stored.sha256,
              filename,
              contentType: detected,
              sizeBytes: stored.sizeBytes,
            },
          ],
        });
        return reply.code(201).send({ defect: sanitizeDefect(updated) });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.get<{ Params: { slug: string; defectId: string; attachmentId: string } }>(
    '/api/v1/requirements/:slug/defects/:defectId/attachments/:attachmentId',
    async (request, reply) => {
      try {
        requireRole(request, deps, 'viewer');
        const orgId = deps.resolveOrgId(request);
        const defect = await deps.requirementRepository.getDefect(orgId, request.params.defectId);
        if (!defect) {
          throw new RequirementRouteError(404, 'DEFECT_NOT_FOUND', 'Defect not found');
        }
        const att = defect.attachments.find((a) => a.id === request.params.attachmentId);
        if (!att) {
          throw new RequirementRouteError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found');
        }
        const bytes = await deps.objectStore.getBytes(att.objectUri, att.sha256);
        return reply
          .header('Content-Type', att.contentType)
          .header('X-Content-Type-Options', 'nosniff')
          .header('Cache-Control', 'private, max-age=300')
          .send(bytes);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );
}
