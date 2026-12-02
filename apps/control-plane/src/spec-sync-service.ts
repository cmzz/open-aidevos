import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ForgeKind, SpecState } from '@aidevos-open/contracts';
import { syncManagedBareMirror } from '@aidevos-open/forge';
import {
  scanOpenSpecChangesFromDir,
  writeContentAddressedSpecBundle,
  type RejectedOpenSpecChange,
  type SpecLintReport,
} from '@aidevos-open/openspec';

export interface ProjectRecord {
  orgId: string;
  id: string;
  forgeKind: ForgeKind;
  forgeInstance: string;
  forgeRepoId: string;
  defaultBranch: string;
  forgeSecretRef: string;
  localRepoPath?: string;
}

export interface StoredSpecRevision {
  orgId: string;
  projectId: string;
  id: string;
  changeKey: string;
  revision: number;
  state: SpecState;
  sourceSha: string;
  bundleSha: string;
  bundleUri: string;
  title: string;
  targetPaths: string[];
  verificationCommands?: string[];
  lint: SpecLintReport;
  createdAt: string;
}

export interface SpecSyncSummary {
  projectId: string;
  sourceSha: string;
  created: StoredSpecRevision[];
  unchanged: StoredSpecRevision[];
  rejected: RejectedOpenSpecChange[];
  archived: string[];
  hasInRepoWorkflowPolicy: boolean;
}

export interface SpecStore {
  createProject(project: ProjectRecord): Promise<ProjectRecord>;
  listProjects(orgId: string): Promise<ProjectRecord[]>;
  getProject(orgId: string, projectId: string): Promise<ProjectRecord | null>;
  findProjectByForgeRepo(
    forgeKind: ForgeKind,
    forgeInstance: string,
    forgeRepoId: string,
  ): Promise<ProjectRecord | null>;
  getLatestSpecRevision(
    orgId: string,
    projectId: string,
    changeKey: string,
  ): Promise<StoredSpecRevision | null>;
  insertSpecRevision(spec: StoredSpecRevision): Promise<StoredSpecRevision>;
  archiveSpecChange(orgId: string, projectId: string, changeKey: string): Promise<boolean>;
  listSpecRevisions(
    orgId: string,
    projectId: string,
    options?: { latestOnly?: boolean },
  ): Promise<StoredSpecRevision[]>;
}

export class InMemorySpecStore implements SpecStore {
  private readonly projects = new Map<string, ProjectRecord>();
  private readonly specs: StoredSpecRevision[] = [];

  async createProject(project: ProjectRecord): Promise<ProjectRecord> {
    this.projects.set(`${project.orgId}:${project.id}`, project);
    return project;
  }

  async listProjects(orgId: string): Promise<ProjectRecord[]> {
    return [...this.projects.values()].filter((p) => p.orgId === orgId);
  }

  async getProject(orgId: string, projectId: string): Promise<ProjectRecord | null> {
    return this.projects.get(`${orgId}:${projectId}`) ?? null;
  }

  async findProjectByForgeRepo(
    forgeKind: ForgeKind,
    forgeInstance: string,
    forgeRepoId: string,
  ): Promise<ProjectRecord | null> {
    for (const p of this.projects.values()) {
      if (
        p.forgeKind === forgeKind &&
        p.forgeInstance === forgeInstance &&
        p.forgeRepoId === forgeRepoId
      ) {
        return p;
      }
    }
    return null;
  }

  async getLatestSpecRevision(
    orgId: string,
    projectId: string,
    changeKey: string,
  ): Promise<StoredSpecRevision | null> {
    const matches = this.specs
      .filter((s) => s.orgId === orgId && s.projectId === projectId && s.changeKey === changeKey)
      .sort((a, b) => b.revision - a.revision);
    return matches[0] ?? null;
  }

  async insertSpecRevision(spec: StoredSpecRevision): Promise<StoredSpecRevision> {
    this.specs.push(spec);
    return spec;
  }

  async archiveSpecChange(orgId: string, projectId: string, changeKey: string): Promise<boolean> {
    let changed = false;
    for (const spec of this.specs) if (spec.orgId === orgId && spec.projectId === projectId && spec.changeKey === changeKey && spec.state !== 'archived') { spec.state = 'archived'; changed = true; }
    return changed;
  }

  async listSpecRevisions(
    orgId: string,
    projectId: string,
    options: { latestOnly?: boolean } = {},
  ): Promise<StoredSpecRevision[]> {
    const filtered = this.specs.filter((s) => s.orgId === orgId && s.projectId === projectId);
    if (!options.latestOnly) {
      return [...filtered].sort((a, b) =>
        a.changeKey === b.changeKey
          ? b.revision - a.revision
          : a.changeKey.localeCompare(b.changeKey),
      );
    }
    const latestMap = new Map<string, StoredSpecRevision>();
    for (const rev of filtered) {
      const prev = latestMap.get(rev.changeKey);
      if (!prev || rev.revision > prev.revision) {
        latestMap.set(rev.changeKey, rev);
      }
    }
    return [...latestMap.values()].sort((a, b) => a.changeKey.localeCompare(b.changeKey));
  }
}

export function resolveGitHeadSha(repoRoot: string): string {
  try {
    const out = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(out)) {
      return out;
    }
  } catch {
    // Non-git fixture dir falls back to caller-provided sourceSha or deterministic digest
  }
  return crypto.createHash('sha1').update(path.resolve(repoRoot)).digest('hex');
}

export class SpecSyncService {
  private readonly store: SpecStore;
  private readonly objectStoreRoot: string;
  private readonly mirrorRoot: string;
  private readonly resolveToken?: (project: ProjectRecord) => Promise<string>;

  constructor(
    store: SpecStore,
    objectStoreRoot: string,
    options: {
      mirrorRoot?: string;
      resolveToken?: (project: ProjectRecord) => Promise<string>;
    } = {},
  ) {
    this.store = store;
    this.objectStoreRoot = objectStoreRoot;
    this.mirrorRoot =
      options.mirrorRoot ?? path.resolve(process.env.MIRROR_ROOT ?? path.join(objectStoreRoot, 'mirrors'));
    this.resolveToken = options.resolveToken;
  }

  getStore(): SpecStore {
    return this.store;
  }

  async syncProjectSpecs(input: {
    orgId: string;
    projectId: string;
    repoRootOverride?: string;
    sourceShaOverride?: string;
  }): Promise<SpecSyncSummary> {
    const project = await this.store.getProject(input.orgId, input.projectId);
    if (!project) {
      throw new Error(`Project "${input.projectId}" not found in org "${input.orgId}"`);
    }

    let repoRoot = input.repoRootOverride ?? project.localRepoPath;
    let syncedHeadSha: string | undefined;

    // Auto-clone/fetch remote GitHub / GHE / GitLab / Gitea repository when no localRepoPath is provided
    // (or when existing localRepoPath is inside our managed mirrorRoot, fetch latest commits before scanning!)
    const isManagedMirror =
      Boolean(repoRoot) && path.resolve(repoRoot!).startsWith(path.resolve(this.mirrorRoot) + path.sep);
    if (!repoRoot || isManagedMirror) {
      const token = this.resolveToken ? await this.resolveToken(project).catch(() => '') : '';
      const mirror = syncManagedBareMirror({
        mirrorRoot: this.mirrorRoot,
        forgeKind: project.forgeKind,
        forgeInstance: project.forgeInstance,
        forgeRepoId: project.forgeRepoId,
        defaultBranch: project.defaultBranch,
        token: token || undefined,
      });
      repoRoot = mirror.mirrorDir;
      syncedHeadSha = mirror.headSha;
      if (project.localRepoPath !== mirror.mirrorDir) {
        await this.store.createProject({ ...project, localRepoPath: mirror.mirrorDir });
      }
    }

    const sourceSha = input.sourceShaOverride ?? syncedHeadSha ?? resolveGitHeadSha(repoRoot);

    // 011: When repoRoot is a real Git repo and sourceSha exists as a commit, scan the exact pinned Git tree
    // (avoiding dirty worktree drift). For non-git test fixtures, scan directory directly.
    let scanRoot = repoRoot;
    let extractedTempDir: string | null = null;
    const isGitRepo = fs.existsSync(path.join(repoRoot, '.git')) || fs.existsSync(path.join(repoRoot, 'HEAD'));
    if (isGitRepo) {
      let commitExists = false;
      try {
        execFileSync('git', ['-C', repoRoot, 'cat-file', '-e', `${sourceSha}^{commit}`], {
          stdio: ['ignore', 'ignore', 'ignore'],
        });
        commitExists = true;
      } catch {
        commitExists = false;
      }
      if (commitExists) {
        extractedTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-spec-tree-'));
        try {
          const tarBuf = execFileSync(
            'git',
            ['-C', repoRoot, 'archive', '--format=tar', sourceSha, 'openspec'],
            { stdio: ['ignore', 'pipe', 'ignore'] },
          );
          const tarFile = path.join(extractedTempDir, 'openspec.tar');
          fs.writeFileSync(tarFile, tarBuf);
          execFileSync('tar', ['-xf', tarFile, '-C', extractedTempDir], {
            stdio: ['ignore', 'ignore', 'ignore'],
          });
          fs.rmSync(tarFile, { force: true });
          scanRoot = extractedTempDir;
        } catch {
          // If openspec/ not yet in commit tree, fall back to clean scanRoot
          fs.rmSync(extractedTempDir, { recursive: true, force: true });
          extractedTempDir = null;
        }
      }
    }

    const scan = (() => {
      try {
        return scanOpenSpecChangesFromDir(scanRoot);
      } finally {
        if (extractedTempDir) {
          fs.rmSync(extractedTempDir, { recursive: true, force: true });
        }
      }
    })();
    const created: StoredSpecRevision[] = [];
    const unchanged: StoredSpecRevision[] = [];
    const archived: string[] = [];
    const active = new Set([...scan.discovered.map((c) => c.changeKey), ...scan.rejected.map((c) => c.changeKey)]);
    for (const revision of await this.store.listSpecRevisions(input.orgId, project.id, { latestOnly: true })) if (revision.state !== 'archived' && !active.has(revision.changeKey) && await this.store.archiveSpecChange(input.orgId, project.id, revision.changeKey)) archived.push(revision.changeKey);

    for (const change of scan.discovered) {
      const latest = await this.store.getLatestSpecRevision(
        input.orgId,
        project.id,
        change.changeKey,
      );

      if (latest && latest.bundleSha === change.bundleSha) {
        unchanged.push(latest);
        continue;
      }

      const storedBundle = writeContentAddressedSpecBundle(
        this.objectStoreRoot,
        change,
        sourceSha,
      );

      const nextRevision: StoredSpecRevision = {
        orgId: input.orgId,
        projectId: project.id,
        id: crypto.randomUUID(),
        changeKey: change.changeKey,
        revision: (latest?.revision ?? 0) + 1,
        state: change.lint.ready ? 'frozen' : 'draft',
        sourceSha,
        bundleSha: storedBundle.bundleSha,
        bundleUri: storedBundle.bundleUri,
        title: change.spec.title,
        targetPaths: change.spec.targetPaths,
        verificationCommands: change.spec.verificationCommands,
        lint: change.lint,
        createdAt: new Date().toISOString(),
      };

      await this.store.insertSpecRevision(nextRevision);
      created.push(nextRevision);
    }

    return {
      projectId: project.id,
      sourceSha,
      created,
      unchanged,
      rejected: scan.rejected,
      archived,
      hasInRepoWorkflowPolicy: scan.hasInRepoWorkflowPolicy,
    };
  }
}
