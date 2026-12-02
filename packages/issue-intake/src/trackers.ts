import crypto from 'node:crypto';
import { reserveIssueChangeKey } from './profile.js';

export type IssueTrackerKind = 'jira' | 'linear';

export interface TrackerHttpRequest {
  url: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: string;
}

export interface TrackerHttpResponse {
  status: number;
  json: unknown;
}

export interface TrackerHttpClient {
  request(input: TrackerHttpRequest): Promise<TrackerHttpResponse>;
}

export interface TrackerWebhookInput {
  rawBody: string;
  signature?: string;
  headers?: Record<string, string | string[] | undefined>;
}

export interface TrackerIssueReference {
  id?: string;
  key?: string;
}

export type TrackerIssueReferenceInput = string | TrackerIssueReference;

export interface NormalizedTrackerIssue {
  kind: IssueTrackerKind;
  id: string;
  key: string;
  title: string;
  description: string;
  url: string;
  status: string;
  labels: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface IssueTrackerAdapter {
  readonly kind: IssueTrackerKind;
  verifyWebhook(input: TrackerWebhookInput): boolean;
  verifyWebhook(rawBody: string, signature: string): boolean;
  readIssue(reference: TrackerIssueReferenceInput): Promise<NormalizedTrackerIssue>;
  postStatusLink(
    reference: TrackerIssueReferenceInput,
    markerKey: string,
    body: string,
  ): Promise<void>;
}

export interface JiraIssueTrackerAdapterOptions {
  baseUrl: string;
  webhookSecret: string;
  apiToken: string;
  email?: string;
  client?: TrackerHttpClient;
}

export interface LinearIssueTrackerAdapterOptions {
  webhookSecret: string;
  apiKey: string;
  apiUrl?: string;
  baseUrl?: string;
  client?: TrackerHttpClient;
}

export interface EpicSpecChildInput {
  title: string;
}

export interface EpicSpecDecompositionChild {
  title: string;
  reservedChangeKey: string;
}

export interface PlanEpicSpecDecompositionInput {
  issueNumber?: string | number;
  issueKey?: string;
  title?: string;
  epicTitle?: string;
  childTitles?: readonly string[];
  children?: readonly (string | EpicSpecChildInput)[];
  maxChildSpecs?: number;
}

export interface EpicSpecDecompositionPlan {
  issueNumber: string;
  title: string;
  children: EpicSpecDecompositionChild[];
}

const DEFAULT_LINEAR_GRAPHQL_URL = 'https://api.linear.app/graphql';

const defaultTrackerHttpClient: TrackerHttpClient = {
  async request(input) {
    const response = await fetch(input.url, {
      method: input.method,
      headers: input.headers,
      body: input.body,
    });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return {
      status: response.status,
      json,
    };
  },
};

function normalizeBaseUrl(value: string, label: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new TypeError(`${label} must be an absolute HTTP(S) URL`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TypeError(`${label} must be an absolute HTTP(S) URL`);
  }
  return trimmed;
}

function requireSuccessfulResponse(
  response: TrackerHttpResponse,
  operation: string,
): void {
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`${operation} failed with HTTP ${response.status}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, operation: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${operation} returned an invalid response`);
  }
  return value;
}

function requiredString(
  value: unknown,
  operation: string,
  field: string,
): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${operation} returned an invalid ${field}`);
  }
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set(
      value
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim())
        .filter((entry) => entry !== ''),
    ),
  ];
}

function documentText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(documentText).join('');
  }
  if (!isRecord(value)) {
    return '';
  }
  const text = optionalString(value.text);
  const children = value.content;
  return `${text ?? ''}${Array.isArray(children) ? children.map(documentText).join('') : ''}`;
}

function headerValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  const entry = Object.entries(headers ?? {}).find(
    ([key]) => key.toLowerCase() === name.toLowerCase(),
  )?.[1];
  const value = entry;
  if (Array.isArray(value)) {
    return value.length === 1 ? value[0] : undefined;
  }
  return value;
}

function normalizeHmacSignature(signature: string | undefined): Buffer | undefined {
  if (typeof signature !== 'string') {
    return undefined;
  }
  const trimmed = signature.trim();
  const withoutAlgorithm = trimmed.toLowerCase().startsWith('sha256=')
    ? trimmed.slice('sha256='.length)
    : trimmed;
  const normalized = withoutAlgorithm.toLowerCase();
  const decoded = Buffer.from(normalized, 'hex');
  if (
    decoded.length !== 32 ||
    decoded.toString('hex') !== normalized
  ) {
    return undefined;
  }
  return decoded;
}

function verifyHmacSha256(
  rawBody: string,
  providedSignature: string | undefined,
  secret: string,
): boolean {
  if (secret.trim() === '' || typeof rawBody !== 'string') {
    return false;
  }
  const provided = normalizeHmacSignature(providedSignature);
  if (provided === undefined) {
    return false;
  }
  const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest();
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

function resolveWebhookInput(
  input: TrackerWebhookInput | string,
  signature: string | undefined,
): { rawBody: string; signature: string | undefined } | undefined {
  if (typeof input === 'string') {
    return signature === undefined ? undefined : { rawBody: input, signature };
  }
  if (typeof input.rawBody !== 'string') {
    return undefined;
  }
  return {
    rawBody: input.rawBody,
    signature: input.signature ?? signature,
  };
}

function validateMarkerKey(markerKey: string): void {
  if (
    markerKey.trim() === '' ||
    markerKey.includes('\n') ||
    markerKey.includes('\r') ||
    markerKey.includes('-->')
  ) {
    throw new TypeError('markerKey must be a non-empty single-line marker identifier');
  }
}

function validateCommentBody(body: string): void {
  if (typeof body !== 'string' || body.trim() === '') {
    throw new TypeError('body must be a non-empty string');
  }
}

function commentWithMarker(body: string, markerKey: string): string {
  return `${body}\n\n<!-- aidevos:marker:${markerKey} -->`;
}

function referenceKey(reference: TrackerIssueReferenceInput): string {
  const value =
    typeof reference === 'string'
      ? reference
      : reference.key ?? reference.id ?? '';
  if (value.trim() === '') {
    throw new TypeError('issue reference must include an id or key');
  }
  return value.trim();
}

function referenceId(reference: TrackerIssueReferenceInput): string {
  const value =
    typeof reference === 'string'
      ? reference
      : reference.id ?? reference.key ?? '';
  if (value.trim() === '') {
    throw new TypeError('issue reference must include an id or key');
  }
  return value.trim();
}

function jiraAuthentication(options: JiraIssueTrackerAdapterOptions): string {
  if (options.apiToken.trim() === '') {
    throw new TypeError('apiToken must not be empty');
  }
  if (options.email === undefined) {
    return `Bearer ${options.apiToken}`;
  }
  const credentials = Buffer.from(
    `${options.email}:${options.apiToken}`,
    'utf8',
  ).toString('base64');
  return `Basic ${credentials}`;
}

export class JiraIssueTrackerAdapter implements IssueTrackerAdapter {
  readonly kind = 'jira' as const;
  private readonly baseUrl: string;
  private readonly webhookSecret: string;
  private readonly authorization: string;
  private readonly client: TrackerHttpClient;

  constructor(options: JiraIssueTrackerAdapterOptions) {
    this.baseUrl = normalizeBaseUrl(options.baseUrl, 'Jira baseUrl');
    this.webhookSecret = options.webhookSecret;
    this.authorization = jiraAuthentication(options);
    this.client = options.client ?? defaultTrackerHttpClient;
  }

  verifyWebhook(input: TrackerWebhookInput): boolean;
  verifyWebhook(rawBody: string, signature: string): boolean;
  verifyWebhook(
    input: TrackerWebhookInput | string,
    signature?: string,
  ): boolean {
    const resolved = resolveWebhookInput(input, signature);
    if (resolved === undefined) {
      return false;
    }
    const headerSignature =
      typeof input === 'string'
        ? undefined
        : headerValue(input.headers, 'x-jira-signature') ??
          headerValue(input.headers, 'x-hub-signature-256') ??
          headerValue(input.headers, 'x-signature');
    return verifyHmacSha256(
      resolved.rawBody,
      resolved.signature ?? headerSignature,
      this.webhookSecret,
    );
  }

  async readIssue(reference: TrackerIssueReferenceInput): Promise<NormalizedTrackerIssue> {
    const issueKey = referenceKey(reference);
    const operation = `Jira readIssue ${issueKey}`;
    const response = await this.client.request({
      url: `${this.baseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}`,
      method: 'GET',
      headers: {
        authorization: this.authorization,
        accept: 'application/json',
      },
    });
    requireSuccessfulResponse(response, operation);
    const payload = requireRecord(response.json, operation);
    const fields = requireRecord(payload.fields, operation);
    const status = isRecord(fields.status)
      ? requiredString(fields.status.name, operation, 'status')
      : requiredString(fields.status, operation, 'status');
    const key = requiredString(payload.key, operation, 'key');
    const createdAt = optionalString(fields.created);
    const updatedAt = optionalString(fields.updated);

    return {
      kind: this.kind,
      id: requiredString(payload.id, operation, 'id'),
      key,
      title: requiredString(fields.summary, operation, 'title'),
      description: documentText(fields.description),
      url: optionalString(payload.url) ?? `${this.baseUrl}/browse/${encodeURIComponent(key)}`,
      status,
      labels: stringList(fields.labels),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    };
  }

  async postStatusLink(
    reference: TrackerIssueReferenceInput,
    markerKey: string,
    body: string,
  ): Promise<void> {
    validateMarkerKey(markerKey);
    validateCommentBody(body);
    const issueKey = referenceKey(reference);
    const comment = commentWithMarker(body, markerKey);
    const response = await this.client.request({
      url: `${this.baseUrl}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`,
      method: 'POST',
      headers: {
        authorization: this.authorization,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        body: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: comment,
                },
              ],
            },
          ],
        },
      }),
    });
    requireSuccessfulResponse(response, `Jira postStatusLink ${issueKey}`);
  }
}

function linearGraphqlPayload(
  response: TrackerHttpResponse,
  operation: string,
): Record<string, unknown> {
  requireSuccessfulResponse(response, operation);
  const payload = requireRecord(response.json, operation);
  if (Array.isArray(payload.errors) && payload.errors.length > 0) {
    throw new Error(`${operation} returned GraphQL errors`);
  }
  return requireRecord(payload.data, operation);
}

function linearLabels(value: unknown): string[] {
  if (!isRecord(value)) {
    return [];
  }
  if (!Array.isArray(value.nodes)) {
    return [];
  }
  return stringList(
    value.nodes.map((node) =>
      isRecord(node) ? node.name : node,
    ),
  );
}

export class LinearIssueTrackerAdapter implements IssueTrackerAdapter {
  readonly kind = 'linear' as const;
  private readonly apiUrl: string;
  private readonly webhookSecret: string;
  private readonly apiKey: string;
  private readonly client: TrackerHttpClient;

  constructor(options: LinearIssueTrackerAdapterOptions) {
    this.apiUrl = normalizeBaseUrl(
      options.apiUrl ?? options.baseUrl ?? DEFAULT_LINEAR_GRAPHQL_URL,
      'Linear apiUrl',
    );
    this.webhookSecret = options.webhookSecret;
    this.apiKey = options.apiKey;
    this.client = options.client ?? defaultTrackerHttpClient;
  }

  verifyWebhook(input: TrackerWebhookInput): boolean;
  verifyWebhook(rawBody: string, signature: string): boolean;
  verifyWebhook(
    input: TrackerWebhookInput | string,
    signature?: string,
  ): boolean {
    const resolved = resolveWebhookInput(input, signature);
    if (resolved === undefined) {
      return false;
    }
    const headerSignature =
      typeof input === 'string'
        ? undefined
        : headerValue(input.headers, 'linear-signature') ??
          headerValue(input.headers, 'signature');
    return verifyHmacSha256(
      resolved.rawBody,
      resolved.signature ?? headerSignature,
      this.webhookSecret,
    );
  }

  async readIssue(reference: TrackerIssueReferenceInput): Promise<NormalizedTrackerIssue> {
    const issueId = referenceId(reference);
    const operation = `Linear readIssue ${issueId}`;
    const response = await this.client.request({
      url: this.apiUrl,
      method: 'POST',
      headers: {
        authorization: this.apiKey,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        query: [
          'query ReadIssue($id: String!) {',
          '  issue(id: $id) {',
          '    id identifier title description url createdAt updatedAt',
          '    state { name }',
          '    labels { nodes { name } }',
          '  }',
          '}',
        ].join('\n'),
        variables: {
          id: issueId,
        },
      }),
    });
    const data = linearGraphqlPayload(response, operation);
    const issue = requireRecord(data.issue, operation);
    const state = isRecord(issue.state)
      ? requiredString(issue.state.name, operation, 'status')
      : requiredString(issue.state, operation, 'status');
    const createdAt = optionalString(issue.createdAt);
    const updatedAt = optionalString(issue.updatedAt);

    return {
      kind: this.kind,
      id: requiredString(issue.id, operation, 'id'),
      key: requiredString(issue.identifier, operation, 'key'),
      title: requiredString(issue.title, operation, 'title'),
      description: optionalString(issue.description) ?? '',
      url: requiredString(issue.url, operation, 'url'),
      status: state,
      labels: linearLabels(issue.labels),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    };
  }

  async postStatusLink(
    reference: TrackerIssueReferenceInput,
    markerKey: string,
    body: string,
  ): Promise<void> {
    validateMarkerKey(markerKey);
    validateCommentBody(body);
    const issueId = referenceId(reference);
    const operation = `Linear postStatusLink ${issueId}`;
    const comment = commentWithMarker(body, markerKey);
    const response = await this.client.request({
      url: this.apiUrl,
      method: 'POST',
      headers: {
        authorization: this.apiKey,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        query: [
          'mutation CreateStatusLink($issueId: String!, $body: String!) {',
          '  commentCreate(input: { issueId: $issueId, body: $body }) {',
          '    success',
          '  }',
          '}',
        ].join('\n'),
        variables: {
          issueId,
          body: comment,
        },
      }),
    });
    const data = linearGraphqlPayload(response, operation);
    const result = requireRecord(data.commentCreate, operation);
    if (result.success !== true) {
      throw new Error(`${operation} was not accepted`);
    }
  }
}

function decompositionIssueNumber(input: PlanEpicSpecDecompositionInput): string {
  const value = input.issueNumber ?? input.issueKey ?? '';
  const normalized = String(value).trim();
  if (normalized === '') {
    throw new TypeError('issueNumber or issueKey is required');
  }
  return normalized;
}

function decompositionTitle(input: PlanEpicSpecDecompositionInput): string {
  const value = input.title ?? input.epicTitle ?? '';
  const normalized = value.trim();
  if (normalized === '') {
    throw new TypeError('title or epicTitle is required');
  }
  return normalized;
}

function decompositionChildren(
  input: PlanEpicSpecDecompositionInput,
): Array<{ title: string }> {
  const values = input.childTitles ?? input.children ?? [];
  return values
    .map((value) => {
      const title = typeof value === 'string' ? value : value.title;
      return { title: title.trim() };
    })
    .filter((child) => child.title !== '');
}

export function planEpicSpecDecomposition(
  input: PlanEpicSpecDecompositionInput,
): EpicSpecDecompositionPlan {
  const issueNumber = decompositionIssueNumber(input);
  const title = decompositionTitle(input);
  const maxChildSpecs = input.maxChildSpecs ?? 10;
  if (
    !Number.isInteger(maxChildSpecs) ||
    maxChildSpecs < 1 ||
    maxChildSpecs > 10
  ) {
    throw new RangeError('maxChildSpecs must be an integer from 1 through 10');
  }

  const reservedKeys = new Set<string>();
  const children: EpicSpecDecompositionChild[] = [];
  for (const child of decompositionChildren(input)) {
    const reservedChangeKey = reserveIssueChangeKey(issueNumber, child.title);
    if (reservedKeys.has(reservedChangeKey)) {
      continue;
    }
    reservedKeys.add(reservedChangeKey);
    children.push({
      title: child.title,
      reservedChangeKey,
    });
    if (children.length >= maxChildSpecs) {
      break;
    }
  }

  return {
    issueNumber,
    title,
    children,
  };
}
