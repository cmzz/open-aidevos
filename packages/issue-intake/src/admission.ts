import type {
  ForgeActorAccess,
  ForgeEvent,
  GitForgeAdapter,
  RepoRef,
} from '@aidevos-open/contracts';

export type IssueIntakeAction = 'triage' | 'author_spec' | 'request_auto_impl';

export type IssueIntakeAdmissionReason =
  | 'admitted'
  | 'unsupported_event'
  | 'unsupported_label'
  | 'unsupported_comment_command'
  | 'ambiguous_comment_command'
  | 'unsolicited_issue_opened'
  | 'active_spec_authoring_run_exists'
  | 'missing_actor'
  | 'actor_access_unavailable'
  | 'actor_access_lookup_failed'
  | 'untrusted_actor'
  | 'insufficient_permission';

export interface IssueIntakeAdmissionInput {
  event: ForgeEvent;
  repo: RepoRef;
  adapter: Pick<GitForgeAdapter, 'readActorAccess'>;
  hasActiveSpecAuthoringRun?: boolean;
  allowAutoTriageOnOpen?: boolean;
}

export interface IssueIntakeAdmissionResult {
  allowed: boolean;
  action?: IssueIntakeAction;
  reason: IssueIntakeAdmissionReason;
  actorAccess?: ForgeActorAccess;
}

const LABEL_ACTIONS = new Map<string, IssueIntakeAction>([
  ['aidevos/triage', 'triage'],
  ['aidevos/spec', 'author_spec'],
  ['aidevos/auto-impl', 'request_auto_impl'],
]);

const TRUSTED_PERMISSIONS = new Set(['admin', 'maintain', 'write']);

type TriggerClassification =
  | { action: IssueIntakeAction }
  | { reason: Exclude<IssueIntakeAdmissionReason, 'admitted'> };

function classifyCommentCommand(commentBody: string | undefined): TriggerClassification {
  if (commentBody === undefined) {
    return { reason: 'unsupported_comment_command' };
  }

  const actions = new Set<IssueIntakeAction>();
  for (const rawLine of commentBody.split(/\r\n|\r|\n/)) {
    const line = rawLine.trim().toLowerCase();
    if (line === '/aidevos triage') {
      actions.add('triage');
    } else if (line === '/aidevos spec') {
      actions.add('author_spec');
    }
  }

  if (actions.size === 0) {
    return { reason: 'unsupported_comment_command' };
  }
  if (actions.size > 1) {
    return { reason: 'ambiguous_comment_command' };
  }

  return { action: actions.values().next().value as IssueIntakeAction };
}

function classifyTrigger(event: ForgeEvent): TriggerClassification {
  if (event.type === 'issue_labeled') {
    const action = event.labelName === undefined ? undefined : LABEL_ACTIONS.get(event.labelName);
    return action === undefined ? { reason: 'unsupported_label' } : { action };
  }

  if (event.type === 'issue_comment_created') {
    return classifyCommentCommand(event.commentBody);
  }

  if (event.type === 'issue_opened') {
    return { action: 'triage' };
  }

  return { reason: 'unsupported_event' };
}

function deny(
  reason: IssueIntakeAdmissionReason,
  actorAccess?: ForgeActorAccess,
): IssueIntakeAdmissionResult {
  return actorAccess === undefined
    ? { allowed: false, reason }
    : { allowed: false, reason, actorAccess };
}

function isActorAccess(value: unknown): value is ForgeActorAccess {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const candidate = value as Partial<ForgeActorAccess>;
  return (
    typeof candidate.login === 'string' &&
    typeof candidate.actorType === 'string' &&
    typeof candidate.permission === 'string'
  );
}

export async function evaluateIssueIntakeAdmission(
  input: IssueIntakeAdmissionInput,
): Promise<IssueIntakeAdmissionResult> {
  const trigger = classifyTrigger(input.event);
  if ('reason' in trigger) {
    return deny(trigger.reason);
  }

  if (input.event.type === 'issue_opened' && input.allowAutoTriageOnOpen !== true) {
    return deny('unsolicited_issue_opened');
  }

  if (input.hasActiveSpecAuthoringRun === true) {
    return deny('active_spec_authoring_run_exists');
  }

  const eventActor = input.event.actor;
  if (eventActor === undefined) {
    return deny('missing_actor');
  }

  const readActorAccess = input.adapter.readActorAccess;
  if (readActorAccess === undefined) {
    return deny('actor_access_unavailable');
  }

  let actorAccess: ForgeActorAccess;
  try {
    const liveAccess = await readActorAccess.call(input.adapter, input.repo, eventActor);
    if (!isActorAccess(liveAccess)) {
      return deny('actor_access_lookup_failed');
    }
    actorAccess = liveAccess;
  } catch {
    return deny('actor_access_lookup_failed');
  }

  if (actorAccess.actorType !== 'human') {
    return deny('untrusted_actor', actorAccess);
  }

  if (!TRUSTED_PERMISSIONS.has(actorAccess.permission)) {
    return deny('insufficient_permission', actorAccess);
  }

  return {
    allowed: true,
    action: trigger.action,
    reason: 'admitted',
    actorAccess,
  };
}
