import type { ForgeActorAccess } from '@aidevos-open/contracts';

const TRUSTED_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

export type ClarificationResumeCommand = 'clarify-ok' | 'spec';

export type ClarificationResumeReason =
  | 'clarification_resumed'
  | 'clarification_cap_exhausted'
  | 'maintainer_confirmation_required'
  | 'clarification_not_active'
  | 'unsupported_clarification_command'
  | 'ambiguous_clarification_command'
  | 'invalid_clarification_state';

export interface ClarificationResumeInput {
  phase: string;
  clarificationsLeft: number;
  commentBody?: string;
  actorAccess?: ForgeActorAccess;
}

export interface ClarificationResumeResult {
  allowed: boolean;
  reason: ClarificationResumeReason;
  clarificationsLeft: number;
  command?: ClarificationResumeCommand;
  nextPhase?: 'investigating' | 'spec_authoring';
}

export type RevisionRequestTrigger = 'comment' | 'review' | 'comment_and_review';

export type RevisionRequestReason =
  | 'revision_requested'
  | 'revision_cap_exhausted'
  | 'maintainer_confirmation_required'
  | 'spec_pr_not_active'
  | 'unsupported_revision_trigger'
  | 'invalid_rework_state';

export interface RevisionRequestInput {
  phase: string;
  reworkLeft: number;
  maxRework: number;
  actorAccess?: ForgeActorAccess;
  commentBody?: string;
  reviewState?: string;
}

export interface RevisionRequestResult {
  allowed: boolean;
  reason: RevisionRequestReason;
  reworkLeft: number;
  trigger?: RevisionRequestTrigger;
}

function isVerifiedHumanMaintainer(actorAccess: unknown): boolean {
  if (typeof actorAccess !== 'object' || actorAccess === null) {
    return false;
  }
  const candidate = actorAccess as Partial<ForgeActorAccess>;
  return (
    candidate.actorType === 'human' &&
    candidate.permission !== undefined &&
    TRUSTED_PERMISSIONS.has(candidate.permission)
  );
}

function hasCommandLine(commentBody: string | undefined, command: string): boolean {
  return (commentBody ?? '')
    .split(/\r\n|\r|\n/)
    .some((line) => line.trim().toLowerCase() === command);
}

function classifyClarificationCommand(
  commentBody: string | undefined,
): ClarificationResumeCommand | 'unsupported' | 'ambiguous' {
  const commands = new Set<ClarificationResumeCommand>();
  if (hasCommandLine(commentBody, '/aidevos clarify-ok')) {
    commands.add('clarify-ok');
  }
  if (hasCommandLine(commentBody, '/aidevos spec')) {
    commands.add('spec');
  }

  if (commands.size === 0) {
    return 'unsupported';
  }
  if (commands.size > 1) {
    return 'ambiguous';
  }
  return commands.values().next().value as ClarificationResumeCommand;
}

function denial(
  reason: Exclude<ClarificationResumeReason, 'clarification_resumed'>,
  clarificationsLeft: number,
): ClarificationResumeResult {
  return {
    allowed: false,
    reason,
    clarificationsLeft,
  };
}

export function evaluateClarificationResume(
  input: ClarificationResumeInput,
): ClarificationResumeResult {
  if (input.phase !== 'awaiting_clarification') {
    return denial('clarification_not_active', input.clarificationsLeft);
  }
  if (!Number.isInteger(input.clarificationsLeft)) {
    return denial('invalid_clarification_state', input.clarificationsLeft);
  }
  if (!isVerifiedHumanMaintainer(input.actorAccess)) {
    return denial('maintainer_confirmation_required', input.clarificationsLeft);
  }

  const command = classifyClarificationCommand(input.commentBody);
  if (command === 'unsupported') {
    return denial('unsupported_clarification_command', input.clarificationsLeft);
  }
  if (command === 'ambiguous') {
    return denial('ambiguous_clarification_command', input.clarificationsLeft);
  }
  if (input.clarificationsLeft <= 0) {
    return denial('clarification_cap_exhausted', input.clarificationsLeft);
  }

  return {
    allowed: true,
    reason: 'clarification_resumed',
    clarificationsLeft: input.clarificationsLeft - 1,
    command,
    nextPhase: command === 'spec' ? 'spec_authoring' : 'investigating',
  };
}

function classifyRevisionTrigger(input: RevisionRequestInput): RevisionRequestTrigger | undefined {
  const commentRequested =
    input.commentBody !== undefined &&
    hasCommandLine(input.commentBody, '/aidevos revise');
  const reviewRequested =
    input.reviewState?.trim().toLowerCase() === 'changes_requested';

  if (commentRequested && reviewRequested) {
    return 'comment_and_review';
  }
  if (commentRequested) {
    return 'comment';
  }
  if (reviewRequested) {
    return 'review';
  }
  return undefined;
}

export function evaluateRevisionRequest(
  input: RevisionRequestInput,
): RevisionRequestResult {
  if (input.phase !== 'spec_pr_open') {
    return {
      allowed: false,
      reason: 'spec_pr_not_active',
      reworkLeft: input.reworkLeft,
    };
  }
  if (!isVerifiedHumanMaintainer(input.actorAccess)) {
    return {
      allowed: false,
      reason: 'maintainer_confirmation_required',
      reworkLeft: input.reworkLeft,
    };
  }

  const trigger = classifyRevisionTrigger(input);
  if (trigger === undefined) {
    return {
      allowed: false,
      reason: 'unsupported_revision_trigger',
      reworkLeft: input.reworkLeft,
    };
  }
  if (
    !Number.isInteger(input.reworkLeft) ||
    !Number.isInteger(input.maxRework) ||
    input.maxRework < 0 ||
    input.maxRework > 2 ||
    input.reworkLeft > input.maxRework
  ) {
    return {
      allowed: false,
      reason: 'invalid_rework_state',
      reworkLeft: input.reworkLeft,
    };
  }
  if (input.reworkLeft <= 0) {
    return {
      allowed: false,
      reason: 'revision_cap_exhausted',
      reworkLeft: input.reworkLeft,
    };
  }

  return {
    allowed: true,
    reason: 'revision_requested',
    reworkLeft: input.reworkLeft - 1,
    trigger,
  };
}
