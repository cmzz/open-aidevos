import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import type {
  CoderBackendName,
  ForgeKind,
  GitForgeAdapter,
} from '@aidevos-open/contracts';
import { withOrgTransaction } from '@aidevos-open/db';
import { validateAndCompileWorkflow } from '@aidevos-open/openspec';
import type { SecretResolver } from '@aidevos-open/forge';
import type { ProjectRecord, SpecStore } from './spec-sync-service.js';

const SECRET_REF_PATTERN = /^(env|vault|kms):\/\/[^\s]+$/;
const TRACKER_KINDS = new Set(['jira', 'linear', 'github', 'gitlab', 'gitea']);
const FORGE_KINDS = new Set(['github', 'ghe', 'gitlab', 'gitea']);
const CODER_BACKEND_NAMES = [
  'codex',
  'claude-code',
  'opencode',
  'internal-cli',
  'acp',
  'demo',
] as const satisfies readonly CoderBackendName[];
const CODER_BACKEND_NAMES_SET = new Set<string>(CODER_BACKEND_NAMES);
const WIRE_APIS = ['responses', 'chat'] as const;
const DEFAULT_RUNTIME_BACKEND: CoderBackendName = 'codex';
const DEFAULT_RUNTIME_MODEL = 'gpt-5-codex';
const GATEWAY_HEALTH_TIMEOUT_MS = 2_000;

export interface BackendCapability {
  id: CoderBackendName;
  label: string;
  supportsWireApi: boolean;
  recommendedModels: string[];
}

export interface GatewayRouteOption {
  id: string;
  protocol: string;
}

export interface RuntimeCapabilities {
  backends: BackendCapability[];
  wireApis: Array<(typeof WIRE_APIS)[number]>;
  defaults: {
    backend: CoderBackendName;
    model: string;
  };
  gateway: {
    configured: boolean;
    reachable: boolean;
    mode: string;
    providers: {
      openai: boolean;
      anthropic: boolean;
    };
    routes: GatewayRouteOption[];
  };
}

export type GatewayHealthProbe = (healthUrl: string) => Promise<unknown>;

const BACKEND_CAPABILITY_DEFINITIONS: BackendCapability[] = [
  {
    id: 'codex',
    label: 'Codex',
    supportsWireApi: true,
    recommendedModels: ['gpt-5-codex', 'gpt-5', 'claude-sonnet-4-5'],
  },
  {
    id: 'claude-code',
    label: 'Claude Code',
    supportsWireApi: false,
    recommendedModels: ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5'],
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    supportsWireApi: false,
    recommendedModels: ['gpt-5-codex', 'gpt-5', 'claude-sonnet-4-5'],
  },
  {
    id: 'internal-cli',
    label: 'Internal CLI',
    supportsWireApi: false,
    recommendedModels: ['gpt-5', 'claude-sonnet-4-5', 'claude-haiku-4-5'],
  },
  {
    id: 'acp',
    label: 'ACP',
    supportsWireApi: false,
    recommendedModels: ['gpt-5', 'claude-sonnet-4-5'],
  },
  {
    id: 'demo',
    label: 'Demo',
    supportsWireApi: false,
    recommendedModels: ['demo-deterministic-v1'],
  },
];

export interface RoutingPreset {
  id: string;
  name: string;
  backend: CoderBackendName;
  model: string;
  reviewerBackend?: CoderBackendName;
  reviewerModel?: string;
  wireApi?: 'responses' | 'chat';
  gatewayRoute?: string;
}

export interface OrgSettingsDocument {
  defaultLocale?: string;
  defaultBackend?: CoderBackendName;
  defaultModel?: string;
  defaultReviewerModel?: string;
  routingPresets: RoutingPreset[];
}

export interface TrackerConnection {
  id: string;
  trackerKind: 'jira' | 'linear' | 'github' | 'gitlab' | 'gitea';
  name: string;
  baseUrl: string;
  secretRef: string;
  config: Record<string, unknown>;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CapacityPolicy {
  id: string;
  scope: 'org';
  maxConcurrentRuns: number;
  maxConcurrentTasks: number;
  maxReworkLoops: number;
  sandboxTimeoutSec: number;
  dailyTokenBudget: number;
}

export interface ProjectConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  defaultBranch: string;
  headSha?: string | null;
  message: string;
}

export interface ProjectRefsSnapshot {
  projectId: string;
  defaultBranch: string;
  headSha: string | null;
  refs: Array<{ name: string; sha: string }>;
}

interface TemplateView {
  id: string;
}

export interface SettingsRouteDeps {
  pool?: Pool;
  specStore: Pick<SpecStore, 'createProject' | 'getProject'>;
  secretResolver?: Pick<SecretResolver, 'resolve'>;
  forgeAdapter?: (kind: ForgeKind) => Pick<GitForgeAdapter, 'readRef'>;
  registerTemplate?: (orgId: string, definition: unknown) => Promise<TemplateView>;
  listTemplates?: (orgId: string) => Promise<TemplateView[]>;
  applyCapacityPolicy?: (orgId: string, policy: CapacityPolicy) => void;
  releaseMemoryResourceLock?: (orgId: string, lockKey: string) => MemoryResourceLock | null;
  gatewayHealthProbe?: GatewayHealthProbe;
  resolveOrgId: (request: FastifyRequest) => string;
  resolveActor: (request: FastifyRequest) => string;
  resolveUserId?: (request: FastifyRequest) => string | null;
}

export interface MemoryResourceLock {
  lockKey: string;
  runId: string;
  taskId: string;
  leaseEpoch: number;
  leaseUntil: string;
}

interface AuditEvent {
  id: string;
  orgId: string;
  runId: string | null;
  eventKey: string;
  eventType: string;
  actorSubject: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export class SettingsRouteState {
  private readonly templateAvailability = new Map<string, boolean>();
  private readonly auditEvents: AuditEvent[] = [];
  private readonly resourceLocks = new Map<string, MemoryResourceLock>();

  isTemplateEnabled(templateId: string): boolean {
    return this.templateAvailability.get(templateId) ?? true;
  }

  setTemplateEnabled(templateId: string, enabled: boolean): void {
    this.templateAvailability.set(templateId, enabled);
  }

  withTemplateAvailability<T extends { id: string }>(template: T): T & { enabled: boolean } {
    return { ...template, enabled: this.isTemplateEnabled(template.id) };
  }

  setResourceLock(orgId: string, lock: MemoryResourceLock): void {
    this.resourceLocks.set(`${orgId}:${lock.lockKey}`, lock);
  }

  deleteResourceLock(orgId: string, lockKey: string): MemoryResourceLock | null {
    const key = `${orgId}:${lockKey}`;
    const lock = this.resourceLocks.get(key) ?? null;
    this.resourceLocks.delete(key);
    return lock;
  }

  appendAudit(event: AuditEvent): void {
    this.auditEvents.push(event);
  }

  listAuditEvents(orgId: string): AuditEvent[] {
    return this.auditEvents.filter((event) => event.orgId === orgId);
  }
}

class RequestError extends Error {
  constructor(
    message: string,
    readonly statusCode = 400,
    readonly code = 'invalid_request',
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function unwrapBody<T>(value: unknown): T {
  const record = asRecord(value);
  return record && '__parsed' in record ? (record.__parsed as T) : (value as T);
}

function requiredString(value: unknown, field: string, maxLength = 500): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > maxLength) {
    throw new RequestError(`${field} must be a non-empty string of at most ${maxLength} characters`);
  }
  return value.trim();
}

function optionalString(value: unknown, field: string, maxLength = 500): string | undefined {
  if (value === undefined) return undefined;
  return requiredString(value, field, maxLength);
}

function normalizeCoderBackendName(value: unknown, field: string): CoderBackendName {
  const backend = requiredString(value, field, 120);
  if (!CODER_BACKEND_NAMES_SET.has(backend)) {
    throw new RequestError(
      `${field} must be one of ${CODER_BACKEND_NAMES.join(', ')}`,
    );
  }
  return backend as CoderBackendName;
}

function positiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new RequestError(`${field} must be a positive integer`);
  }
  return value as number;
}

export function rejectSuspiciousSecrets(value: unknown, path = 'body'): void {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => rejectSuspiciousSecrets(entry, `${path}[${index}]`));
    return;
  }
  const record = asRecord(value);
  if (!record) {
    if (
      typeof value === 'string' &&
      /^\s*(sk-[A-Za-z0-9]|ghp_|github_pat_|glpat-|xox[baprs]-)/.test(value)
    ) {
      throw new RequestError(`Raw secret values are forbidden at ${path}`, 400, 'raw_secret_forbidden');
    }
    return;
  }
  for (const [key, entry] of Object.entries(record)) {
    const normalizedKey = key.toLowerCase().replace(/[_-]/g, '');
    const allowedRefKey = key === 'secretRef' || key === 'forgeSecretRef';
    if (
      !allowedRefKey &&
      (normalizedKey === 'apikey' ||
        normalizedKey === 'secretkey' ||
        normalizedKey === 'accesstoken' ||
        normalizedKey === 'clientsecret' ||
        normalizedKey === 'privatekey' ||
        /^sk-.+/i.test(key))
    ) {
      throw new RequestError(
        `Suspicious secret field "${key}" is forbidden at ${path}`,
        400,
        'raw_secret_forbidden',
      );
    }
    rejectSuspiciousSecrets(entry, `${path}.${key}`);
  }
}

function normalizeRoutingPreset(value: unknown, index: number): RoutingPreset {
  const record = asRecord(value);
  if (!record) throw new RequestError(`routingPresets[${index}] must be an object`);
  rejectSuspiciousSecrets(record, `routingPresets[${index}]`);
  const preset: RoutingPreset = {
    id: requiredString(record.id, `routingPresets[${index}].id`, 120),
    name: requiredString(record.name, `routingPresets[${index}].name`, 200),
    backend: normalizeCoderBackendName(
      record.backend,
      `routingPresets[${index}].backend`,
    ),
    model: requiredString(record.model, `routingPresets[${index}].model`, 200),
  };
  const reviewerBackend =
    record.reviewerBackend === undefined
      ? undefined
      : normalizeCoderBackendName(
          record.reviewerBackend,
          `routingPresets[${index}].reviewerBackend`,
        );
  const reviewerModel = optionalString(
    record.reviewerModel,
    `routingPresets[${index}].reviewerModel`,
    200,
  );
  const gatewayRoute = optionalString(
    record.gatewayRoute,
    `routingPresets[${index}].gatewayRoute`,
    500,
  );
  if (reviewerBackend !== undefined) preset.reviewerBackend = reviewerBackend;
  if (reviewerModel !== undefined) preset.reviewerModel = reviewerModel;
  if (record.wireApi !== undefined) {
    if (record.wireApi !== 'responses' && record.wireApi !== 'chat') {
      throw new RequestError(`routingPresets[${index}].wireApi must be "responses" or "chat"`);
    }
    preset.wireApi = record.wireApi;
  }
  if (gatewayRoute !== undefined) preset.gatewayRoute = gatewayRoute;
  return preset;
}

function normalizeSettings(value: unknown): OrgSettingsDocument {
  const record = asRecord(value);
  if (!record) throw new RequestError('settings must be an object');
  rejectSuspiciousSecrets(record);
  const routingValue = record.routingPresets ?? [];
  if (!Array.isArray(routingValue)) throw new RequestError('routingPresets must be an array');
  const settings: OrgSettingsDocument = {
    routingPresets: routingValue.map(normalizeRoutingPreset),
  };
  const defaultLocale = optionalString(record.defaultLocale, 'defaultLocale', 40);
  const defaultBackend =
    record.defaultBackend === undefined
      ? undefined
      : normalizeCoderBackendName(record.defaultBackend, 'defaultBackend');
  const defaultModel = optionalString(record.defaultModel, 'defaultModel', 200);
  const defaultReviewerModel = optionalString(
    record.defaultReviewerModel,
    'defaultReviewerModel',
    200,
  );
  if (defaultLocale !== undefined) settings.defaultLocale = defaultLocale;
  if (defaultBackend !== undefined) settings.defaultBackend = defaultBackend;
  if (defaultModel !== undefined) settings.defaultModel = defaultModel;
  if (defaultReviewerModel !== undefined) settings.defaultReviewerModel = defaultReviewerModel;
  return settings;
}

function resolveRuntimeDefaults(): RuntimeCapabilities['defaults'] {
  const configuredBackend = process.env.DEFAULT_AGENT_BACKEND?.trim();
  const backend =
    configuredBackend && CODER_BACKEND_NAMES_SET.has(configuredBackend)
      ? (configuredBackend as CoderBackendName)
      : DEFAULT_RUNTIME_BACKEND;
  const model = process.env.DEFAULT_AGENT_MODEL?.trim() || DEFAULT_RUNTIME_MODEL;
  return { backend, model };
}

function buildBackendCapabilities(defaults: RuntimeCapabilities['defaults']): BackendCapability[] {
  const configuredModel = process.env.DEFAULT_AGENT_MODEL?.trim();
  return BACKEND_CAPABILITY_DEFINITIONS.map((backend) => {
    const recommendedModels =
      configuredModel && backend.id === defaults.backend
        ? [configuredModel, ...backend.recommendedModels]
        : backend.recommendedModels;
    return {
      ...backend,
      recommendedModels: [...new Set(recommendedModels)],
    };
  });
}

function resolveGatewayHealthUrl(rawEndpoint: string | undefined): string | null {
  const endpoint = rawEndpoint?.trim();
  if (!endpoint) return null;
  try {
    const healthUrl = new URL(endpoint);
    healthUrl.pathname = '/healthz';
    healthUrl.search = '';
    healthUrl.hash = '';
    return healthUrl.toString();
  } catch {
    return null;
  }
}

async function fetchGatewayHealth(healthUrl: string): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), GATEWAY_HEALTH_TIMEOUT_MS);
  try {
    const response = await fetch(healthUrl, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Gateway health returned HTTP ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeGatewayHealth(value: unknown): RuntimeCapabilities['gateway'] {
  const record = asRecord(value);
  if (!record) {
    return {
      configured: true,
      reachable: false,
      mode: 'unknown',
      providers: { openai: false, anthropic: false },
      routes: [],
    };
  }
  const providers = asRecord(record.providers) ?? {};
  const rawRoutes = Array.isArray(record.routes) ? record.routes : [];
  const routes: GatewayRouteOption[] = [];
  const routeIds = new Set<string>();
  for (const rawRoute of rawRoutes) {
    const route = asRecord(rawRoute);
    const id = typeof route?.id === 'string' ? route.id.trim() : '';
    const protocol = typeof route?.protocol === 'string' ? route.protocol.trim() : '';
    if (!id || !protocol || routeIds.has(id)) continue;
    routeIds.add(id);
    routes.push({ id, protocol });
  }
  return {
    configured: true,
    reachable: true,
    mode:
      typeof record.mode === 'string' && record.mode.trim()
        ? record.mode.trim()
        : 'unknown',
    providers: {
      openai: providers.openai === true,
      anthropic: providers.anthropic === true,
    },
    routes,
  };
}

async function discoverGatewayCapabilities(
  gatewayHealthProbe: GatewayHealthProbe | undefined,
): Promise<RuntimeCapabilities['gateway']> {
  const configured = Boolean(process.env.LLM_GATEWAY_ENDPOINT?.trim());
  const healthUrl = resolveGatewayHealthUrl(process.env.LLM_GATEWAY_ENDPOINT);
  if (!configured || !healthUrl) {
    return {
      configured,
      reachable: false,
      mode: 'unknown',
      providers: { openai: false, anthropic: false },
      routes: [],
    };
  }
  try {
    const health = await (gatewayHealthProbe ?? fetchGatewayHealth)(healthUrl);
    return normalizeGatewayHealth(health);
  } catch {
    return {
      configured: true,
      reachable: false,
      mode: 'unknown',
      providers: { openai: false, anthropic: false },
      routes: [],
    };
  }
}

function normalizeSecretRef(value: unknown, field: string): string {
  const secretRef = requiredString(value, field, 500);
  if (!SECRET_REF_PATTERN.test(secretRef)) {
    throw new RequestError(
      `${field} must match /^(env|vault|kms):\\/\\/[^\\s]+$/ and contain no raw secret`,
      400,
      'invalid_secret_ref',
    );
  }
  return secretRef;
}

function normalizeTrackerKind(value: unknown): TrackerConnection['trackerKind'] {
  if (typeof value !== 'string' || !TRACKER_KINDS.has(value)) {
    throw new RequestError('trackerKind must be jira, linear, github, gitlab, or gitea');
  }
  return value as TrackerConnection['trackerKind'];
}

function normalizeBaseUrl(value: unknown): string {
  const baseUrl = requiredString(value, 'baseUrl', 1_000);
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new RequestError('baseUrl must be an absolute HTTP(S) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new RequestError('baseUrl must be an absolute HTTP(S) URL');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function normalizeTrackerConfig(value: unknown): Record<string, unknown> {
  const config = value === undefined ? {} : asRecord(value);
  if (!config) throw new RequestError('config must be an object');
  rejectSuspiciousSecrets(config, 'config');
  return config;
}

function normalizeCapacityPolicy(value: unknown, orgId: string): CapacityPolicy {
  const record = asRecord(value);
  if (!record) throw new RequestError('policy must be an object');
  rejectSuspiciousSecrets(record);
  return {
    id: orgId,
    scope: 'org',
    maxConcurrentRuns: positiveInteger(record.maxConcurrentRuns, 'maxConcurrentRuns'),
    maxConcurrentTasks: positiveInteger(record.maxConcurrentTasks, 'maxConcurrentTasks'),
    maxReworkLoops: positiveInteger(record.maxReworkLoops, 'maxReworkLoops'),
    sandboxTimeoutSec: positiveInteger(record.sandboxTimeoutSec, 'sandboxTimeoutSec'),
    dailyTokenBudget: positiveInteger(record.dailyTokenBudget, 'dailyTokenBudget'),
  };
}

function mapProject(row: Record<string, unknown>): ProjectRecord {
  const settings = asRecord(row.settings) ?? {};
  return {
    orgId: String(row.org_id),
    id: String(row.id),
    forgeKind: String(row.forge_kind) as ForgeKind,
    forgeInstance: String(row.forge_instance),
    forgeRepoId: String(row.forge_repo_id),
    defaultBranch: String(row.default_branch),
    forgeSecretRef: String(row.forge_secret_ref),
    localRepoPath:
      typeof settings.localRepoPath === 'string' && settings.localRepoPath !== ''
        ? settings.localRepoPath
        : undefined,
  };
}

function mapTracker(row: Record<string, unknown>): TrackerConnection {
  return {
    id: String(row.id),
    trackerKind: normalizeTrackerKind(row.tracker_kind),
    name: String(row.name),
    baseUrl: String(row.base_url),
    secretRef: String(row.secret_ref),
    config: normalizeTrackerConfig(row.config),
    enabled: row.enabled !== false,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

function sendError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof RequestError) {
    return reply.code(error.statusCode).send({ error: error.code, message: error.message });
  }
  const statusCode = (error as { statusCode?: number }).statusCode ?? 400;
  return reply.code(statusCode).send({
    error: 'settings_request_failed',
    message: error instanceof Error ? error.message : 'Settings request failed',
  });
}

function readLocalGitRefs(localRepoPath: string): ProjectRefsSnapshot['refs'] {
  const output = execFileSync(
    'git',
    ['-C', localRepoPath, 'for-each-ref', '--format=%(objectname)%09%(refname)'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separator = line.indexOf('\t');
      return {
        sha: line.slice(0, separator),
        name: line.slice(separator + 1),
      };
    })
    .filter((ref) => /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(ref.sha) && ref.name.startsWith('refs/'))
    .sort((left, right) => left.name.localeCompare(right.name));
}

function readLocalGitHead(localRepoPath: string): string | null {
  try {
    const sha = execFileSync('git', ['-C', localRepoPath, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sha) ? sha : null;
  } catch {
    return null;
  }
}

function deleteInMemoryProject(specStore: SettingsRouteDeps['specStore'], key: string): void {
  const projects = (specStore as { projects?: Map<string, ProjectRecord> }).projects;
  if (projects instanceof Map) projects.delete(key);
}

export function registerSettingsRoutes(
  app: FastifyInstance,
  deps: SettingsRouteDeps,
): SettingsRouteState {
  const state = new SettingsRouteState();
  const memorySettings = new Map<string, OrgSettingsDocument>();
  const memoryTrackers = new Map<string, TrackerConnection>();
  const memoryPolicies = new Map<string, CapacityPolicy>();

  async function getSettings(orgId: string): Promise<OrgSettingsDocument> {
    if (!deps.pool) {
      return memorySettings.get(orgId) ?? { routingPresets: [] };
    }
    return withOrgTransaction(deps.pool, orgId, async (client) => {
      const result = await client.query<{ settings: unknown }>(
        'SELECT settings FROM org_settings WHERE org_id = $1',
        [orgId],
      );
      return normalizeSettings(result.rows[0]?.settings ?? { routingPresets: [] });
    });
  }

  async function putSettings(
    orgId: string,
    userId: string | null,
    settings: OrgSettingsDocument,
  ): Promise<OrgSettingsDocument> {
    if (!deps.pool) {
      memorySettings.set(orgId, settings);
      return settings;
    }
    return withOrgTransaction(deps.pool, orgId, async (client) => {
      await client.query(
        `INSERT INTO org_settings (org_id, settings, updated_by, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (org_id) DO UPDATE
           SET settings = EXCLUDED.settings,
               updated_by = EXCLUDED.updated_by,
               updated_at = now()`,
        [orgId, JSON.stringify(settings), userId],
      );
      return settings;
    });
  }

  app.get('/api/v1/settings', async (request) => ({
    settings: await getSettings(deps.resolveOrgId(request)),
  }));

  app.put('/api/v1/settings', async (request, reply) => {
    try {
      const body = unwrapBody<Record<string, unknown>>(request.body);
      const rawSettings = body && 'settings' in body ? body.settings : body;
      const settings = normalizeSettings(rawSettings);
      return {
        settings: await putSettings(
          deps.resolveOrgId(request),
          deps.resolveUserId?.(request) ?? null,
          settings,
        ),
      };
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get('/api/v1/settings/runtime-capabilities', async (request) => {
    deps.resolveOrgId(request);
    const defaults = resolveRuntimeDefaults();
    return {
      capabilities: {
        backends: buildBackendCapabilities(defaults),
        wireApis: [...WIRE_APIS],
        defaults,
        gateway: await discoverGatewayCapabilities(deps.gatewayHealthProbe),
      } satisfies RuntimeCapabilities,
    };
  });

  async function getProject(orgId: string, projectId: string): Promise<ProjectRecord | null> {
    if (!deps.pool) return deps.specStore.getProject(orgId, projectId);
    return withOrgTransaction(deps.pool, orgId, async (client) => {
      const result = await client.query('SELECT * FROM projects WHERE org_id = $1 AND id = $2', [
        orgId,
        projectId,
      ]);
      return result.rows[0] ? mapProject(result.rows[0]) : null;
    });
  }

  app.patch<{ Params: { id: string } }>(
    '/api/v1/projects/:id',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const existing = await getProject(orgId, request.params.id);
        if (!existing) {
          return reply.code(404).send({ error: 'project_not_found', message: 'Project not found' });
        }
        const body = unwrapBody<Record<string, unknown>>(request.body);
        const secretValues = [body.forgeSecretRef, body.secretRef].filter(
          (value) => value !== undefined,
        );
        if (new Set(secretValues).size > 1) {
          throw new RequestError('forgeSecretRef and secretRef must match when both are provided');
        }
        const forgeSecretRef =
          secretValues.length > 0
            ? normalizeSecretRef(secretValues[0], 'forgeSecretRef')
            : existing.forgeSecretRef;
        rejectSuspiciousSecrets(body);
        const forgeKindValue = body.forgeKind ?? existing.forgeKind;
        if (typeof forgeKindValue !== 'string' || !FORGE_KINDS.has(forgeKindValue)) {
          throw new RequestError('forgeKind must be github, ghe, gitlab, or gitea');
        }
        const updated: ProjectRecord = {
          ...existing,
          forgeKind: forgeKindValue as ForgeKind,
          forgeInstance:
            body.instance !== undefined
              ? requiredString(body.instance, 'instance', 300)
              : body.forgeInstance !== undefined
                ? requiredString(body.forgeInstance, 'forgeInstance', 300)
                : existing.forgeInstance,
          forgeRepoId:
            body.repoId !== undefined
              ? requiredString(body.repoId, 'repoId', 500)
              : body.forgeRepoId !== undefined
                ? requiredString(body.forgeRepoId, 'forgeRepoId', 500)
                : existing.forgeRepoId,
          defaultBranch:
            body.branch !== undefined
              ? requiredString(body.branch, 'branch', 200)
              : body.defaultBranch !== undefined
                ? requiredString(body.defaultBranch, 'defaultBranch', 200)
                : existing.defaultBranch,
          forgeSecretRef,
          localRepoPath:
            body.localRepoPath === undefined
              ? existing.localRepoPath
              : body.localRepoPath === null
                ? undefined
                : requiredString(body.localRepoPath, 'localRepoPath', 2_000),
        };
        if (!deps.pool) {
          const saved = await deps.specStore.createProject(updated);
          return saved;
        }
        return withOrgTransaction(deps.pool, orgId, async (client) => {
          const result = await client.query(
            `UPDATE projects
             SET forge_kind = $3,
                 forge_instance = $4,
                 forge_repo_id = $5,
                 default_branch = $6,
                 forge_secret_ref = $7,
                 settings = jsonb_set(settings, '{localRepoPath}', to_jsonb($8::text), true)
             WHERE org_id = $1 AND id = $2
             RETURNING *`,
            [
              orgId,
              request.params.id,
              updated.forgeKind,
              updated.forgeInstance,
              updated.forgeRepoId,
              updated.defaultBranch,
              updated.forgeSecretRef,
              updated.localRepoPath ?? null,
            ],
          );
          return mapProject(result.rows[0]);
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/projects/:id',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        if (!deps.pool) {
          const existing = await deps.specStore.getProject(orgId, request.params.id);
          if (!existing) {
            return reply.code(404).send({ error: 'project_not_found', message: 'Project not found' });
          }
          deleteInMemoryProject(deps.specStore, `${orgId}:${request.params.id}`);
          return reply.code(204).send();
        }
        return withOrgTransaction(deps.pool, orgId, async (client) => {
          const result = await client.query(
            'DELETE FROM projects WHERE org_id = $1 AND id = $2 RETURNING id',
            [orgId, request.params.id],
          );
          if (result.rowCount === 0) {
            throw new RequestError('Project not found', 404, 'project_not_found');
          }
          return reply.code(204).send();
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  async function projectSnapshot(
    project: ProjectRecord,
  ): Promise<{ refs: ProjectRefsSnapshot['refs']; headSha: string | null; local: boolean }> {
    if (project.localRepoPath && fs.existsSync(project.localRepoPath)) {
      const refs = readLocalGitRefs(project.localRepoPath);
      return { refs, headSha: readLocalGitHead(project.localRepoPath), local: true };
    }
    const adapter = deps.forgeAdapter?.(project.forgeKind);
    const headSha = adapter
      ? await adapter.readRef(
          {
            forgeKind: project.forgeKind,
            instance: project.forgeInstance,
            id: project.forgeRepoId,
          },
          `refs/heads/${project.defaultBranch}`,
        )
      : null;
    return {
      refs: [{ name: `refs/heads/${project.defaultBranch}`, sha: headSha ?? '' }],
      headSha,
      local: false,
    };
  }

  app.post<{ Params: { id: string } }>(
    '/api/v1/projects/:id/test-connection',
    async (request, reply) => {
      const startedAt = Date.now();
      try {
        const orgId = deps.resolveOrgId(request);
        const project = await getProject(orgId, request.params.id);
        if (!project) {
          return reply.code(404).send({ error: 'project_not_found', message: 'Project not found' });
        }
        const snapshot = await projectSnapshot(project);
        return {
          ok: snapshot.headSha !== null,
          latencyMs: Math.max(0, Date.now() - startedAt),
          defaultBranch: project.defaultBranch,
          headSha: snapshot.headSha,
          message:
            snapshot.headSha !== null
              ? snapshot.local
                ? 'Local git repository is reachable'
                : 'Forge repository is reachable'
              : 'Repository connection could not be verified',
        } satisfies ProjectConnectionTestResult;
      } catch (error) {
        return reply.code(200).send({
          ok: false,
          latencyMs: Math.max(0, Date.now() - startedAt),
          defaultBranch: '',
          headSha: null,
          message: error instanceof Error ? error.message : 'Repository connection failed',
        } satisfies ProjectConnectionTestResult);
      }
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/projects/:id/refs',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const project = await getProject(orgId, request.params.id);
        if (!project) {
          return reply.code(404).send({ error: 'project_not_found', message: 'Project not found' });
        }
        const snapshot = await projectSnapshot(project);
        return {
          projectId: project.id,
          defaultBranch: project.defaultBranch,
          headSha: snapshot.headSha,
          refs: snapshot.refs,
        } satisfies ProjectRefsSnapshot;
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  async function listTrackers(orgId: string): Promise<TrackerConnection[]> {
    if (!deps.pool) {
      return [...memoryTrackers.values()]
        .filter((tracker) => tracker.id && memoryTrackers.get(`${orgId}:${tracker.id}`) === tracker)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    }
    return withOrgTransaction(deps.pool, orgId, async (client) => {
      const result = await client.query(
        'SELECT * FROM tracker_connections WHERE org_id = $1 ORDER BY created_at ASC',
        [orgId],
      );
      return result.rows.map(mapTracker);
    });
  }

  async function getTracker(orgId: string, id: string): Promise<TrackerConnection | null> {
    if (!deps.pool) return memoryTrackers.get(`${orgId}:${id}`) ?? null;
    return withOrgTransaction(deps.pool, orgId, async (client) => {
      const result = await client.query(
        'SELECT * FROM tracker_connections WHERE org_id = $1 AND id = $2',
        [orgId, id],
      );
      return result.rows[0] ? mapTracker(result.rows[0]) : null;
    });
  }

  app.get('/api/v1/settings/trackers', async (request) => ({
    trackers: await listTrackers(deps.resolveOrgId(request)),
  }));

  app.post('/api/v1/settings/trackers', async (request, reply) => {
    try {
      const orgId = deps.resolveOrgId(request);
      const body = unwrapBody<Record<string, unknown>>(request.body);
      rejectSuspiciousSecrets(body);
      const now = new Date().toISOString();
      const tracker: TrackerConnection = {
        id: crypto.randomUUID(),
        trackerKind: normalizeTrackerKind(body.trackerKind),
        name: requiredString(body.name, 'name', 200),
        baseUrl: normalizeBaseUrl(body.baseUrl),
        secretRef: normalizeSecretRef(body.secretRef, 'secretRef'),
        config: normalizeTrackerConfig(body.config),
        enabled: body.enabled === undefined ? true : body.enabled === true,
        createdAt: now,
        updatedAt: now,
      };
      if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
        throw new RequestError('enabled must be a boolean');
      }
      if (!deps.pool) {
        memoryTrackers.set(`${orgId}:${tracker.id}`, tracker);
        return reply.code(201).send(tracker);
      }
      return withOrgTransaction(deps.pool, orgId, async (client) => {
        const result = await client.query(
          `INSERT INTO tracker_connections
             (org_id, id, tracker_kind, name, base_url, secret_ref, config, enabled)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           RETURNING *`,
          [
            orgId,
            tracker.id,
            tracker.trackerKind,
            tracker.name,
            tracker.baseUrl,
            tracker.secretRef,
            JSON.stringify(tracker.config),
            tracker.enabled,
          ],
        );
        return reply.code(201).send(mapTracker(result.rows[0]));
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>(
    '/api/v1/settings/trackers/:id',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const existing = await getTracker(orgId, request.params.id);
        if (!existing) {
          return reply.code(404).send({ error: 'tracker_not_found', message: 'Tracker not found' });
        }
        const body = unwrapBody<Record<string, unknown>>(request.body);
        rejectSuspiciousSecrets(body);
        if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
          throw new RequestError('enabled must be a boolean');
        }
        const updated: TrackerConnection = {
          ...existing,
          trackerKind:
            body.trackerKind === undefined
              ? existing.trackerKind
              : normalizeTrackerKind(body.trackerKind),
          name: body.name === undefined ? existing.name : requiredString(body.name, 'name', 200),
          baseUrl: body.baseUrl === undefined ? existing.baseUrl : normalizeBaseUrl(body.baseUrl),
          secretRef:
            body.secretRef === undefined
              ? existing.secretRef
              : normalizeSecretRef(body.secretRef, 'secretRef'),
          config: body.config === undefined ? existing.config : normalizeTrackerConfig(body.config),
          enabled: body.enabled === undefined ? existing.enabled : body.enabled,
          updatedAt: new Date().toISOString(),
        };
        if (!deps.pool) {
          memoryTrackers.set(`${orgId}:${updated.id}`, updated);
          return updated;
        }
        return withOrgTransaction(deps.pool, orgId, async (client) => {
          const result = await client.query(
            `UPDATE tracker_connections
             SET tracker_kind = $3, name = $4, base_url = $5, secret_ref = $6,
                 config = $7, enabled = $8, updated_at = now()
             WHERE org_id = $1 AND id = $2
             RETURNING *`,
            [
              orgId,
              updated.id,
              updated.trackerKind,
              updated.name,
              updated.baseUrl,
              updated.secretRef,
              JSON.stringify(updated.config),
              updated.enabled,
            ],
          );
          return mapTracker(result.rows[0]);
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/settings/trackers/:id',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        if (!deps.pool) {
          if (!memoryTrackers.delete(`${orgId}:${request.params.id}`)) {
            return reply.code(404).send({ error: 'tracker_not_found', message: 'Tracker not found' });
          }
          return reply.code(204).send();
        }
        return withOrgTransaction(deps.pool, orgId, async (client) => {
          const result = await client.query(
            'DELETE FROM tracker_connections WHERE org_id = $1 AND id = $2 RETURNING id',
            [orgId, request.params.id],
          );
          if (result.rowCount === 0) {
            throw new RequestError('Tracker not found', 404, 'tracker_not_found');
          }
          return reply.code(204).send();
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/settings/trackers/:id/test',
    async (request, reply) => {
      const startedAt = Date.now();
      try {
        const orgId = deps.resolveOrgId(request);
        const tracker = await getTracker(orgId, request.params.id);
        if (!tracker) {
          return reply.code(404).send({ error: 'tracker_not_found', message: 'Tracker not found' });
        }
        let ok = true;
        let message = 'Tracker secret reference is configured';
        if (deps.secretResolver) {
          try {
            const secret = await deps.secretResolver.resolve(tracker.secretRef);
            ok = secret.length > 0;
            message = ok ? 'Tracker connection is configured' : 'Tracker secret reference resolved empty';
          } catch (error) {
            ok = false;
            message = error instanceof Error ? error.message : 'Tracker secret reference failed';
          }
        }
        return {
          ok,
          latencyMs: Math.max(0, Date.now() - startedAt),
          message,
        };
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.put('/api/v1/capacity/policy', async (request, reply) => {
    try {
      const orgId = deps.resolveOrgId(request);
      const body = unwrapBody<Record<string, unknown>>(request.body);
      const policy = normalizeCapacityPolicy(
        body && 'policy' in body ? body.policy : body,
        orgId,
      );
      if (!deps.pool) {
        memoryPolicies.set(orgId, policy);
        deps.applyCapacityPolicy?.(orgId, policy);
        return { policy };
      }
      return withOrgTransaction(deps.pool, orgId, async (client) => {
        await client.query(
          `INSERT INTO quota_policies
             (org_id, max_active_tasks, max_queued_runs, max_run_seconds, max_cpu_millis, max_memory_mib)
           VALUES ($1,$2,$3,$4,3200,4096)
           ON CONFLICT (org_id) DO UPDATE
             SET max_active_tasks = EXCLUDED.max_active_tasks,
                 max_queued_runs = EXCLUDED.max_queued_runs,
                 max_run_seconds = EXCLUDED.max_run_seconds`,
          [
            orgId,
            policy.maxConcurrentTasks,
            policy.maxConcurrentRuns,
            policy.sandboxTimeoutSec,
          ],
        );
        await client.query(
          `INSERT INTO org_settings (org_id, settings, updated_at)
           VALUES ($1, $2, now())
           ON CONFLICT (org_id) DO UPDATE
             SET settings = jsonb_set(org_settings.settings, '{engineeringCapacityPolicy}', $3::jsonb, true),
                 updated_at = now()`,
          [
            orgId,
            JSON.stringify({ engineeringCapacityPolicy: policy }),
            JSON.stringify(policy),
          ],
        );
        return { policy };
      });
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.delete<{ Params: { lockKey: string } }>(
    '/api/v1/capacity/locks/:lockKey',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const lockKey = decodeURIComponent(request.params.lockKey);
        if (!lockKey) throw new RequestError('lockKey must not be empty');
        if (!deps.pool) {
          const lock =
            deps.releaseMemoryResourceLock?.(orgId, lockKey) ??
            state.deleteResourceLock(orgId, lockKey);
          if (lock) {
            state.appendAudit({
              id: crypto.randomUUID(),
              orgId,
              runId: lock.runId,
              eventKey: `resource_lock_released:${lockKey}:${crypto.randomUUID()}`,
              eventType: 'resource_lock_released',
              actorSubject: deps.resolveActor(request),
              payload: {
                lockKey,
                runId: lock.runId,
                taskId: lock.taskId,
                leaseEpoch: lock.leaseEpoch,
              },
              createdAt: new Date().toISOString(),
            });
          }
          return { released: lock !== null, lockKey };
        }
        return withOrgTransaction(deps.pool, orgId, async (client) => {
          const deleted = await client.query(
            `DELETE FROM resource_locks
             WHERE org_id = $1 AND lock_key = $2
             RETURNING run_id, task_id, lease_epoch`,
            [orgId, lockKey],
          );
          const row = deleted.rows[0];
          if (!row) return { released: false, lockKey };
          await client.query(
            `INSERT INTO audit_events
               (org_id, run_id, event_key, event_type, actor_subject, payload)
             VALUES ($1,$2,$3,'resource_lock_released',$4,$5)`,
            [
              orgId,
              String(row.run_id),
              `resource_lock_released:${lockKey}:${crypto.randomUUID()}`,
              deps.resolveActor(request),
              JSON.stringify({
                lockKey,
                runId: String(row.run_id),
                taskId: String(row.task_id),
                leaseEpoch: Number(row.lease_epoch),
              }),
            ],
          );
          return { released: true, lockKey };
        });
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  app.post('/api/v1/templates', async (request, reply) => {
    try {
      const orgId = deps.resolveOrgId(request);
      const definition = unwrapBody<unknown>(request.body);
      rejectSuspiciousSecrets(definition);
      const compiled = validateAndCompileWorkflow(definition);
      if (!deps.registerTemplate) {
        throw new RequestError('Template persistence is unavailable', 500, 'template_store_unavailable');
      }
      const created = await deps.registerTemplate(orgId, compiled.definition);
      state.setTemplateEnabled(created.id, true);
      return reply.code(201).send(state.withTemplateAvailability(created));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.patch<{ Params: { id: string } }>(
    '/api/v1/templates/:id',
    async (request, reply) => {
      try {
        const orgId = deps.resolveOrgId(request);
        const body = unwrapBody<Record<string, unknown>>(request.body);
        rejectSuspiciousSecrets(body);
        if (typeof body.enabled !== 'boolean') {
          throw new RequestError('enabled must be a boolean');
        }
        const templates = (await deps.listTemplates?.(orgId)) ?? [];
        const template = templates.find((candidate) => candidate.id === request.params.id);
        if (!template) {
          return reply.code(404).send({ error: 'template_not_found', message: 'Template not found' });
        }
        state.setTemplateEnabled(template.id, body.enabled);
        if (deps.pool) {
          await withOrgTransaction(deps.pool, orgId, async (client) => {
            await client.query(
              `UPDATE workflow_templates
               SET definition = definition || jsonb_build_object('enabled', $3::boolean)
               WHERE org_id = $1 AND id = $2`,
              [orgId, template.id, body.enabled],
            );
          });
        }
        return state.withTemplateAvailability(template);
      } catch (error) {
        return sendError(reply, error);
      }
    },
  );

  return state;
}
