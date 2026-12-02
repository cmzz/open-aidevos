import crypto from 'node:crypto';
import type {
  ForgeActor,
  ForgeIssue,
  ForgeIssueComment,
} from '@aidevos-open/contracts';

export const DEFAULT_MAX_ISSUE_COMMENTS = 30;
export const DEFAULT_MAX_ISSUE_SNAPSHOT_BYTES = 65_536;

export interface UntrustedIssueSnapshot {
  issueNumber: string;
  title: string;
  body: string;
  comments: ForgeIssueComment[];
  hiddenCommentsStripped: boolean;
  secretsRedacted: boolean;
  truncated: boolean;
  byteLength: number;
  snapshotSha: string;
}

export interface BuildUntrustedIssueSnapshotInput {
  issue: ForgeIssue;
  comments: readonly ForgeIssueComment[];
  maxComments?: number;
  maxBytes?: number;
}

interface SanitizedText {
  value: string;
  hiddenCommentsStripped: boolean;
  secretsRedacted: boolean;
}

interface SnapshotContent {
  issueNumber: string;
  title: string;
  body: string;
  comments: ForgeIssueComment[];
}

const SECRET_PATTERNS = [
  /ghp_[A-Za-z0-9_]+/g,
  /github_pat_[A-Za-z0-9_]+/g,
  /glpat-[A-Za-z0-9_-]+/g,
  /sk-[A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._-]+/g,
];

function sanitizeText(value: string): SanitizedText {
  const withoutHiddenComments = value.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  let sanitized = withoutHiddenComments;

  for (const pattern of SECRET_PATTERNS) {
    sanitized = sanitized.replace(pattern, '[REDACTED]');
  }

  return {
    value: sanitized,
    hiddenCommentsStripped: withoutHiddenComments !== value,
    secretsRedacted: sanitized !== withoutHiddenComments,
  };
}

function sanitizeActor(actor: ForgeActor): {
  actor: ForgeActor;
  hiddenCommentsStripped: boolean;
  secretsRedacted: boolean;
} {
  const login = sanitizeText(actor.login);
  const id = typeof actor.id === 'string' ? sanitizeText(actor.id) : undefined;

  return {
    actor: {
      login: login.value,
      ...(id === undefined
        ? actor.id === undefined
          ? {}
          : { id: actor.id }
        : { id: id.value }),
      actorType: actor.actorType,
    },
    hiddenCommentsStripped: login.hiddenCommentsStripped || (id?.hiddenCommentsStripped ?? false),
    secretsRedacted: login.secretsRedacted || (id?.secretsRedacted ?? false),
  };
}

function sanitizeComment(comment: ForgeIssueComment): {
  comment: ForgeIssueComment;
  hiddenCommentsStripped: boolean;
  secretsRedacted: boolean;
} {
  const body = sanitizeText(comment.body);
  const author = sanitizeActor(comment.author);
  const id = sanitizeText(comment.id);
  const url = sanitizeText(comment.url);
  const createdAt = sanitizeText(comment.createdAt);
  const updatedAt = sanitizeText(comment.updatedAt);
  const authorAssociation =
    comment.authorAssociation === undefined ? undefined : sanitizeText(comment.authorAssociation);

  const sanitizedComment: ForgeIssueComment = {
    id: id.value,
    body: body.value,
    author: author.actor,
    url: url.value,
    createdAt: createdAt.value,
    updatedAt: updatedAt.value,
    ...(authorAssociation === undefined ? {} : { authorAssociation: authorAssociation.value }),
  };

  return {
    comment: sanitizedComment,
    hiddenCommentsStripped: [
      body,
      author,
      id,
      url,
      createdAt,
      updatedAt,
      authorAssociation,
    ].some((part) => part?.hiddenCommentsStripped === true),
    secretsRedacted: [
      body,
      author,
      id,
      url,
      createdAt,
      updatedAt,
      authorAssociation,
    ].some((part) => part?.secretsRedacted === true),
  };
}

function canonicalizeJson(value: unknown): string {
  if (value === null) {
    return 'null';
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item === undefined ? null : item)).join(',')}]`;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(([key, entryValue]) => `${JSON.stringify(key)}:${canonicalizeJson(entryValue)}`)
      .join(',')}}`;
  }

  return JSON.stringify(value);
}

function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, 'utf8');
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return '';
  }

  const parts: string[] = [];
  let byteLength = 0;
  for (const character of value) {
    const characterBytes = utf8ByteLength(character);
    if (byteLength + characterBytes > maxBytes) {
      break;
    }
    parts.push(character);
    byteLength += characterBytes;
  }

  return parts.join('');
}

function resolveMaxComments(maxComments: number | undefined): number {
  const requested = maxComments ?? DEFAULT_MAX_ISSUE_COMMENTS;
  if (!Number.isInteger(requested) || requested < 0) {
    throw new RangeError('maxComments must be a non-negative integer');
  }
  return Math.min(requested, DEFAULT_MAX_ISSUE_COMMENTS);
}

function resolveMaxBytes(maxBytes: number | undefined): number {
  const requested = maxBytes ?? DEFAULT_MAX_ISSUE_SNAPSHOT_BYTES;
  if (!Number.isInteger(requested) || requested < 0) {
    throw new RangeError('maxBytes must be a non-negative integer');
  }
  return Math.min(requested, DEFAULT_MAX_ISSUE_SNAPSHOT_BYTES);
}

function selectMostRecentComments(
  comments: readonly ForgeIssueComment[],
  maxComments: number,
): ForgeIssueComment[] {
  if (maxComments === 0) {
    return [];
  }

  const selected: Array<{ comment: ForgeIssueComment; index: number; createdAt: number }> = [];
  for (let index = 0; index < comments.length; index += 1) {
    const comment = comments[index];
    if (comment === undefined) {
      continue;
    }

    const parsedCreatedAt = Date.parse(comment.createdAt);
    const entry = {
      comment,
      index,
      createdAt: Number.isFinite(parsedCreatedAt)
        ? parsedCreatedAt
        : Number.NEGATIVE_INFINITY,
    };
    let insertionIndex = selected.length;
    while (insertionIndex > 0) {
      const previous = selected[insertionIndex - 1];
      if (previous === undefined) {
        break;
      }
      const entryIsMoreRecent =
        entry.createdAt > previous.createdAt ||
        (entry.createdAt === previous.createdAt && entry.index > previous.index);
      if (!entryIsMoreRecent) {
        break;
      }
      insertionIndex -= 1;
    }

    selected.splice(insertionIndex, 0, entry);
    if (selected.length > maxComments) {
      selected.pop();
    }
  }

  return selected
    .sort((left, right) => left.index - right.index)
    .map(({ comment }) => comment);
}

function contentByteLength(content: SnapshotContent): number {
  return utf8ByteLength(canonicalizeJson(content));
}

function maxFittingPrefix(
  value: string,
  updateValue: (candidate: string) => SnapshotContent,
  maxBytes: number,
): string {
  let low = 0;
  let high = utf8ByteLength(value);
  let best = '';

  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const candidate = truncateUtf8(value, middle);
    if (contentByteLength(updateValue(candidate)) <= maxBytes) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return best;
}

function enforceByteLimit(
  content: SnapshotContent,
  maxBytes: number,
): { content: SnapshotContent; truncated: boolean } {
  if (contentByteLength(content) <= maxBytes) {
    return { content, truncated: false };
  }

  const emptyEnvelope: SnapshotContent = {
    issueNumber: content.issueNumber,
    title: '',
    body: '',
    comments: [],
  };
  if (contentByteLength(emptyEnvelope) > maxBytes) {
    throw new RangeError('maxBytes is too small for the required snapshot envelope');
  }

  const retainedComments = [...content.comments];
  let title = content.title;
  let body = content.body;
  const withRetainedComments = { ...content, title, body, comments: retainedComments };
  if (contentByteLength(withRetainedComments) > maxBytes) {
    body = maxFittingPrefix(
      content.body,
      (candidate) => ({
        ...withRetainedComments,
        body: candidate,
      }),
      maxBytes,
    );
  }

  const withTruncatedBody = { ...withRetainedComments, body };
  if (contentByteLength(withTruncatedBody) > maxBytes) {
    title = maxFittingPrefix(
      content.title,
      (candidate) => ({
        ...withTruncatedBody,
        title: candidate,
      }),
      maxBytes,
    );
  }

  const withTruncatedText = { ...withTruncatedBody, title };
  while (
    retainedComments.length > 0 &&
    contentByteLength({ ...withTruncatedText, comments: retainedComments.slice(1) }) > maxBytes
  ) {
    retainedComments.shift();
  }

  return {
    content: {
      ...withTruncatedText,
      title,
      comments: retainedComments,
    },
    truncated: true,
  };
}

export function buildUntrustedIssueSnapshot(
  input: BuildUntrustedIssueSnapshotInput,
): UntrustedIssueSnapshot {
  const maxComments = resolveMaxComments(input.maxComments);
  const maxBytes = resolveMaxBytes(input.maxBytes);
  const selectedComments = selectMostRecentComments(input.comments, maxComments);

  const issueNumber = sanitizeText(input.issue.number);
  const title = sanitizeText(input.issue.title);
  const body = sanitizeText(input.issue.body);
  const sanitizedComments = selectedComments.map(sanitizeComment);

  const hiddenCommentsStripped = [
    issueNumber,
    title,
    body,
    ...sanitizedComments.map(({ hiddenCommentsStripped: hidden }) => ({
      hiddenCommentsStripped: hidden,
    })),
  ].some((part) => part.hiddenCommentsStripped);
  const secretsRedacted = [
    issueNumber,
    title,
    body,
    ...sanitizedComments.map(({ secretsRedacted: redacted }) => ({
      secretsRedacted: redacted,
    })),
  ].some((part) => part.secretsRedacted);

  const bounded = enforceByteLimit(
    {
      issueNumber: issueNumber.value,
      title: title.value,
      body: body.value,
      comments: sanitizedComments.map(({ comment }) => comment),
    },
    maxBytes,
  );

  const canonicalSnapshot = canonicalizeJson(bounded.content);
  return {
    ...bounded.content,
    hiddenCommentsStripped,
    secretsRedacted,
    truncated: bounded.truncated || selectedComments.length < input.comments.length,
    byteLength: utf8ByteLength(canonicalSnapshot),
    snapshotSha: crypto.createHash('sha256').update(canonicalSnapshot).digest('hex'),
  };
}
