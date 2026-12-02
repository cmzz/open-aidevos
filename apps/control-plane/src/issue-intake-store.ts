import type { Pool } from 'pg';
import {
  PgIssueIntakeRepository,
  type IssueIntakePhase,
  type IssueIntakeProfile,
  type IssueIntakeRow,
  type IssueIntakeSourceKind,
  type IssueIntakeTriageStateUpdate,
  type ReserveIssueIntakeChangeKeyInput,
  type TransitionIssueIntakePhaseInput,
  type UpsertIssueIntakeInput,
} from '@aidevos-open/db';

export type {
  IssueIntakePhase,
  IssueIntakeProfile,
  IssueIntakeRow,
  IssueIntakeSourceKind,
  IssueIntakeTriageStateUpdate,
  ReserveIssueIntakeChangeKeyInput,
  TransitionIssueIntakePhaseInput,
  UpsertIssueIntakeInput,
};

export interface IssueIntakeRepository {
  upsertIntake(input: UpsertIssueIntakeInput): Promise<IssueIntakeRow>;
  getIntake(orgId: string, intakeId: string): Promise<IssueIntakeRow | null>;
  findByExternalIssue(
    orgId: string,
    projectId: string,
    sourceKind: IssueIntakeSourceKind,
    externalIssueId: string,
  ): Promise<IssueIntakeRow | null>;
  listProjectIntakes(orgId: string, projectId: string): Promise<IssueIntakeRow[]>;
  transitionPhase(input: TransitionIssueIntakePhaseInput): Promise<IssueIntakeRow | null>;
  updateTriageState(input: IssueIntakeTriageStateUpdate): Promise<IssueIntakeRow | null>;
  reserveChangeKey(input: ReserveIssueIntakeChangeKeyInput): Promise<IssueIntakeRow | null>;
}

export class InMemoryIssueIntakeRepository implements IssueIntakeRepository {
  private readonly intakes = new Map<string, IssueIntakeRow>();

  private identityKey(input: {
    orgId: string;
    projectId: string;
    sourceKind: IssueIntakeSourceKind;
    externalIssueId: string;
  }): string {
    return [input.orgId, input.projectId, input.sourceKind, input.externalIssueId].join(':');
  }

  async upsertIntake(input: UpsertIssueIntakeInput): Promise<IssueIntakeRow> {
    const key = this.identityKey(input);
    const existing = this.intakes.get(key);
    const now = new Date().toISOString();
    if (existing) {
      const updated: IssueIntakeRow = {
        ...existing,
        issueNumber: input.issueNumber,
        issueUrl: input.issueUrl ?? existing.issueUrl,
        title: input.title,
        metadata: input.metadata ?? existing.metadata,
        updatedAt: now,
      };
      this.intakes.set(key, updated);
      return { ...updated };
    }

    const created: IssueIntakeRow = {
      orgId: input.orgId,
      id: input.id,
      projectId: input.projectId,
      sourceKind: input.sourceKind,
      externalIssueId: input.externalIssueId,
      issueNumber: input.issueNumber,
      issueUrl: input.issueUrl ?? null,
      title: input.title,
      reservedChangeKey: input.reservedChangeKey,
      profile: input.profile ?? 'bugfix',
      phase: input.phase ?? 'triage_queued',
      triageCommentId: input.triageCommentId ?? null,
      latestIssueSnapshotSha: input.latestIssueSnapshotSha ?? null,
      clarificationsLeft: input.clarificationsLeft ?? 2,
      autoImplRequested: input.autoImplRequested ?? false,
      metadata: input.metadata ?? {},
      createdAt: now,
      updatedAt: now,
    };
    this.intakes.set(key, created);
    return { ...created };
  }

  async getIntake(orgId: string, intakeId: string): Promise<IssueIntakeRow | null> {
    const intake = [...this.intakes.values()].find(
      (candidate) => candidate.orgId === orgId && candidate.id === intakeId,
    );
    return intake ? { ...intake } : null;
  }

  async findByExternalIssue(
    orgId: string,
    projectId: string,
    sourceKind: IssueIntakeSourceKind,
    externalIssueId: string,
  ): Promise<IssueIntakeRow | null> {
    const intake = this.intakes.get(this.identityKey({ orgId, projectId, sourceKind, externalIssueId }));
    return intake ? { ...intake } : null;
  }

  async listProjectIntakes(orgId: string, projectId: string): Promise<IssueIntakeRow[]> {
    return [...this.intakes.values()]
      .filter((intake) => intake.orgId === orgId && intake.projectId === projectId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
      .map((intake) => ({ ...intake }));
  }

  async transitionPhase(
    input: TransitionIssueIntakePhaseInput,
  ): Promise<IssueIntakeRow | null> {
    const entry = [...this.intakes.entries()].find(
      ([, intake]) =>
        intake.orgId === input.orgId &&
        intake.id === input.intakeId &&
        intake.phase === input.expectedPhase,
    );
    if (!entry) return null;
    const updated: IssueIntakeRow = {
      ...entry[1],
      phase: input.nextPhase,
      updatedAt: new Date().toISOString(),
    };
    this.intakes.set(entry[0], updated);
    return { ...updated };
  }

  async updateTriageState(
    input: IssueIntakeTriageStateUpdate,
  ): Promise<IssueIntakeRow | null> {
    const entry = [...this.intakes.entries()].find(
      ([, intake]) => intake.orgId === input.orgId && intake.id === input.intakeId,
    );
    if (!entry) return null;
    const current = entry[1];
    const updated: IssueIntakeRow = {
      ...current,
      triageCommentId: 'triageCommentId' in input
        ? input.triageCommentId ?? null
        : current.triageCommentId,
      latestIssueSnapshotSha: 'latestIssueSnapshotSha' in input
        ? input.latestIssueSnapshotSha ?? null
        : current.latestIssueSnapshotSha,
      clarificationsLeft: 'clarificationsLeft' in input
        ? input.clarificationsLeft ?? 2
        : current.clarificationsLeft,
      autoImplRequested: 'autoImplRequested' in input
        ? input.autoImplRequested ?? false
        : current.autoImplRequested,
      metadata: 'metadata' in input ? input.metadata ?? {} : current.metadata,
      updatedAt: new Date().toISOString(),
    };
    this.intakes.set(entry[0], updated);
    return { ...updated };
  }

  async reserveChangeKey(
    input: ReserveIssueIntakeChangeKeyInput,
  ): Promise<IssueIntakeRow | null> {
    const entry = [...this.intakes.entries()].find(
      ([, intake]) =>
        intake.orgId === input.orgId &&
        intake.id === input.intakeId &&
        intake.phase !== 'closed',
    );
    if (!entry) return null;
    const updated: IssueIntakeRow = {
      ...entry[1],
      reservedChangeKey: input.changeKey,
      updatedAt: new Date().toISOString(),
    };
    this.intakes.set(entry[0], updated);
    return { ...updated };
  }
}

export function createIssueIntakeRepository(pool?: Pool): IssueIntakeRepository {
  return pool ? new PgIssueIntakeRepository(pool) : new InMemoryIssueIntakeRepository();
}
