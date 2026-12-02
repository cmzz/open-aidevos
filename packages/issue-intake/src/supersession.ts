import type { ForgeActor, ForgeReviewThread } from '@aidevos-open/contracts';
import {
  DEFAULT_MAX_ISSUE_COMMENTS,
  DEFAULT_MAX_ISSUE_SNAPSHOT_BYTES,
} from './snapshot.js';

export const DEFAULT_MAX_REVIEW_THREADS = DEFAULT_MAX_ISSUE_COMMENTS;
export const DEFAULT_MAX_REVIEW_FEEDBACK_BYTES = DEFAULT_MAX_ISSUE_SNAPSHOT_BYTES;

export type SpecPrSupersessionReason =
  | 'supersession_planned'
  | 'close_merge_race_detected'
  | 'review_state_unavailable'
  | 'revision_cap_exhausted'
  | 'invalid_rework_state'
  | 'invalid_generation';

export interface PlanSpecPrSupersessionInput {
  currentReviewState: 'open' | 'closed' | 'merged';
  generation: number;
  reworkLeft: number;
  reviewThreads: readonly ForgeReviewThread[];
  maxRework?: number;
  maxReviewThreads?: number;
  maxFeedbackBytes?: number;
}

export interface SpecPrSupersessionPlan {
  allowed: true;
  reason: 'supersession_planned';
  generation: number;
  nextGeneration: number;
  reworkLeft: number;
  feedbackSummary: string;
  reviewThreads: ForgeReviewThread[];
  feedbackTruncated: boolean;
}

export interface SpecPrSupersessionDenial {
  allowed: false;
  reason: Exclude<SpecPrSupersessionReason, 'supersession_planned'>;
}

export type SpecPrSupersessionResult =
  | SpecPrSupersessionPlan
  | SpecPrSupersessionDenial;

const SECRET_PATTERNS = [
  /ghp_[A-Za-z0-9_]+/g,
  /github_pat_[A-Za-z0-9_]+/g,
  /glpat-[A-Za-z0-9_-]+/g,
  /sk-[A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._-]+/g,
];

interface SanitizedReviewText {
  value: string;
  hiddenCommentsStripped: boolean;
  secretsRedacted: boolean;
}

interface SanitizedReviewActor {
  actor: ForgeActor;
  hiddenCommentsStripped: boolean;
  secretsRedacted: boolean;
}

interface SanitizedReviewThread {
  thread: ForgeReviewThread;
  hiddenCommentsStripped: boolean;
  secretsRedacted: boolean;
}

function sanitizeReviewText(value: string): SanitizedReviewText {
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

function sanitizeReviewActor(actor: ForgeActor): SanitizedReviewActor {
  const login = sanitizeReviewText(actor.login);
  const id = typeof actor.id === 'string' ? sanitizeReviewText(actor.id) : undefined;
  return {
    actor: {
      login: login.value,
      actorType: actor.actorType,
      ...(id === undefined
        ? actor.id === undefined
          ? {}
          : { id: actor.id }
        : { id: id.value }),
    },
    hiddenCommentsStripped: login.hiddenCommentsStripped || (id?.hiddenCommentsStripped ?? false),
    secretsRedacted: login.secretsRedacted || (id?.secretsRedacted ?? false),
  };
}

function sanitizeReviewThread(thread: ForgeReviewThread): SanitizedReviewThread {
  const body = sanitizeReviewText(thread.body);
  const author = sanitizeReviewActor(thread.author);
  const id = sanitizeReviewText(thread.id);
  const path = thread.path === undefined ? undefined : sanitizeReviewText(thread.path);
  const side = thread.side;
  const url = thread.url === undefined ? undefined : sanitizeReviewText(thread.url);
  const createdAt =
    thread.createdAt === undefined ? undefined : sanitizeReviewText(thread.createdAt);
  const updatedAt =
    thread.updatedAt === undefined ? undefined : sanitizeReviewText(thread.updatedAt);

  const sanitizedThread: ForgeReviewThread = {
    id: id.value,
    body: body.value,
    author: author.actor,
    ...(path === undefined ? {} : { path: path.value }),
    ...(thread.line === undefined ? {} : { line: thread.line }),
    ...(side === undefined ? {} : { side }),
    ...(thread.resolved === undefined ? {} : { resolved: thread.resolved }),
    ...(url === undefined ? {} : { url: url.value }),
    ...(createdAt === undefined ? {} : { createdAt: createdAt.value }),
    ...(updatedAt === undefined ? {} : { updatedAt: updatedAt.value }),
  };
  return {
    thread: sanitizedThread,
    hiddenCommentsStripped: [
      body,
      author,
      id,
      path,
      url,
      createdAt,
      updatedAt,
    ].some((part) => part?.hiddenCommentsStripped === true),
    secretsRedacted: [
      body,
      author,
      id,
      path,
      url,
      createdAt,
      updatedAt,
    ].some((part) => part?.secretsRedacted === true),
  };
}

function resolveMaxReviewThreads(maxReviewThreads: number | undefined): number {
  const requested = maxReviewThreads ?? DEFAULT_MAX_REVIEW_THREADS;
  if (!Number.isInteger(requested) || requested < 0) {
    throw new RangeError('maxReviewThreads must be a non-negative integer');
  }
  return Math.min(requested, DEFAULT_MAX_REVIEW_THREADS);
}

function resolveMaxFeedbackBytes(maxFeedbackBytes: number | undefined): number {
  const requested = maxFeedbackBytes ?? DEFAULT_MAX_REVIEW_FEEDBACK_BYTES;
  if (!Number.isInteger(requested) || requested < 0) {
    throw new RangeError('maxFeedbackBytes must be a non-negative integer');
  }
  return Math.min(requested, DEFAULT_MAX_REVIEW_FEEDBACK_BYTES);
}

function reviewTimestamp(thread: ForgeReviewThread): number {
  const value = thread.updatedAt ?? thread.createdAt;
  if (value === undefined) {
    return Number.NEGATIVE_INFINITY;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

function selectMostRecentReviewThreads(
  reviewThreads: readonly ForgeReviewThread[],
  maxReviewThreads: number,
): ForgeReviewThread[] {
  if (maxReviewThreads === 0) {
    return [];
  }

  const selected: Array<{ thread: ForgeReviewThread; index: number }> = [];
  for (let index = 0; index < reviewThreads.length; index += 1) {
    const thread = reviewThreads[index];
    if (thread === undefined) {
      continue;
    }
    const entry = { thread, index };
    let insertionIndex = selected.length;
    while (insertionIndex > 0) {
      const previous = selected[insertionIndex - 1];
      if (
        previous === undefined ||
        reviewTimestamp(entry.thread) < reviewTimestamp(previous.thread) ||
        (reviewTimestamp(entry.thread) === reviewTimestamp(previous.thread) &&
          entry.index <= previous.index)
      ) {
        break;
      }
      insertionIndex -= 1;
    }
    selected.splice(insertionIndex, 0, entry);
    if (selected.length > maxReviewThreads) {
      selected.pop();
    }
  }

  return selected
    .sort((left, right) => left.index - right.index)
    .map(({ thread }) => thread);
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return '';
  }

  const parts: string[] = [];
  let byteLength = 0;
  for (const character of value) {
    const characterBytes = Buffer.byteLength(character, 'utf8');
    if (byteLength + characterBytes > maxBytes) {
      break;
    }
    parts.push(character);
    byteLength += characterBytes;
  }
  return parts.join('');
}

function buildFeedbackSummary(reviewThreads: readonly ForgeReviewThread[]): string {
  return reviewThreads
    .map((thread) => {
      const location =
        thread.path === undefined
          ? ''
          : ` ${thread.path}${thread.line === undefined ? '' : `:${thread.line}`}${
              thread.side === undefined ? '' : ` (${thread.side})`
            }`;
      const resolution =
        thread.resolved === undefined
          ? ''
          : ` [${thread.resolved ? 'resolved' : 'unresolved'}]`;
      return `${thread.id} | ${thread.author.login}${location}${resolution}\n${thread.body}`;
    })
    .join('\n\n');
}

function denial(
  reason: Exclude<SpecPrSupersessionReason, 'supersession_planned'>,
): SpecPrSupersessionDenial {
  return { allowed: false, reason };
}

export function planSpecPrSupersession(
  input: PlanSpecPrSupersessionInput,
): SpecPrSupersessionResult {
  if (input.currentReviewState === 'merged') {
    return denial('close_merge_race_detected');
  }
  if (input.currentReviewState !== 'open' && input.currentReviewState !== 'closed') {
    return denial('review_state_unavailable');
  }

  const maxRework = input.maxRework ?? 2;
  if (
    !Number.isInteger(input.generation) ||
    input.generation < 1 ||
    !Number.isInteger(input.reworkLeft) ||
    !Number.isInteger(maxRework) ||
    maxRework < 0 ||
    maxRework > 2 ||
    input.reworkLeft > maxRework
  ) {
    return denial(
      !Number.isInteger(input.generation) || input.generation < 1
        ? 'invalid_generation'
        : 'invalid_rework_state',
    );
  }
  if (input.reworkLeft <= 0) {
    return denial('revision_cap_exhausted');
  }

  const maxReviewThreads = resolveMaxReviewThreads(input.maxReviewThreads);
  const maxFeedbackBytes = resolveMaxFeedbackBytes(input.maxFeedbackBytes);
  const selectedThreads = selectMostRecentReviewThreads(
    input.reviewThreads,
    maxReviewThreads,
  );
  const sanitizedThreads = selectedThreads.map(sanitizeReviewThread);
  const completeSummary = buildFeedbackSummary(
    sanitizedThreads.map(({ thread }) => thread),
  );
  const feedbackSummary = truncateUtf8(completeSummary, maxFeedbackBytes);

  return {
    allowed: true,
    reason: 'supersession_planned',
    generation: input.generation,
    nextGeneration: input.generation + 1,
    reworkLeft: input.reworkLeft - 1,
    feedbackSummary,
    reviewThreads: sanitizedThreads.map(({ thread }) => thread),
    feedbackTruncated:
      selectedThreads.length < input.reviewThreads.length ||
      Buffer.byteLength(feedbackSummary, 'utf8') <
        Buffer.byteLength(completeSummary, 'utf8'),
  };
}
