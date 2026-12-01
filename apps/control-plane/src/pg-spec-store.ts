import crypto from 'node:crypto';
import type { Pool } from 'pg';
import type { ForgeKind, SpecState } from '@aidevos-open/contracts';
import { withOrgTransaction } from '@aidevos-open/db';
import type {
  ProjectRecord,
  SpecStore,
  StoredSpecRevision,
} from './spec-sync-service.js';

/**
 * Production PostgreSQL implementation of SpecStore backed by `projects` and `specs` tables
 * with strict org-level RLS via `withOrgTransaction`.
 */
export class PgSpecStore implements SpecStore {
  constructor(private readonly pool: Pool) {}

  async ensureOrg(orgId: string, slug: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO orgs (id, slug) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
      [orgId, slug],
    );
  }

  async createProject(project: ProjectRecord): Promise<ProjectRecord> {
    await this.ensureOrg(project.orgId, `org-${project.orgId.slice(0, 8)}`);
    return withOrgTransaction(this.pool, project.orgId, async (client) => {
      await client.query(
        `INSERT INTO projects (
          org_id, id, forge_kind, forge_instance, forge_repo_id,
          default_branch, forge_secret_ref, settings
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (forge_instance, forge_repo_id) DO UPDATE
          SET default_branch = EXCLUDED.default_branch,
              forge_secret_ref = EXCLUDED.forge_secret_ref,
              settings = EXCLUDED.settings`,
        [
          project.orgId,
          project.id,
          project.forgeKind,
          project.forgeInstance,
          project.forgeRepoId,
          project.defaultBranch,
          project.forgeSecretRef,
          JSON.stringify({ localRepoPath: project.localRepoPath ?? null }),
        ],
      );
      return project;
    });
  }

  async listProjects(orgId: string): Promise<ProjectRecord[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<{
        org_id: string;
        id: string;
        forge_kind: ForgeKind;
        forge_instance: string;
        forge_repo_id: string;
        default_branch: string;
        forge_secret_ref: string;
        settings: { localRepoPath?: string | null };
      }>(`SELECT * FROM projects WHERE org_id = $1 ORDER BY created_at DESC`, [orgId]);
      return res.rows.map((r) => ({
        orgId: r.org_id,
        id: r.id,
        forgeKind: r.forge_kind,
        forgeInstance: r.forge_instance,
        forgeRepoId: r.forge_repo_id,
        defaultBranch: r.default_branch,
        forgeSecretRef: r.forge_secret_ref,
        localRepoPath: r.settings?.localRepoPath ?? undefined,
      }));
    });
  }

  async getProject(orgId: string, projectId: string): Promise<ProjectRecord | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<{
        org_id: string;
        id: string;
        forge_kind: ForgeKind;
        forge_instance: string;
        forge_repo_id: string;
        default_branch: string;
        forge_secret_ref: string;
        settings: { localRepoPath?: string | null };
      }>(`SELECT * FROM projects WHERE org_id = $1 AND id = $2`, [orgId, projectId]);
      const r = res.rows[0];
      if (!r) return null;
      return {
        orgId: r.org_id,
        id: r.id,
        forgeKind: r.forge_kind,
        forgeInstance: r.forge_instance,
        forgeRepoId: r.forge_repo_id,
        defaultBranch: r.default_branch,
        forgeSecretRef: r.forge_secret_ref,
        localRepoPath: r.settings?.localRepoPath ?? undefined,
      };
    });
  }

  async findProjectByForgeRepo(
    forgeKind: ForgeKind,
    forgeInstance: string,
    forgeRepoId: string,
  ): Promise<ProjectRecord | null> {
    // Webhook ingress resolves project by canonical (forge_instance, forge_repo_id)
    const res = await this.pool.query<{
      org_id: string;
      id: string;
      forge_kind: ForgeKind;
      forge_instance: string;
      forge_repo_id: string;
      default_branch: string;
      forge_secret_ref: string;
      settings: { localRepoPath?: string | null };
    }>(
      `SELECT * FROM projects WHERE forge_kind = $1 AND forge_instance = $2 AND forge_repo_id = $3 LIMIT 1`,
      [forgeKind, forgeInstance, forgeRepoId],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      orgId: r.org_id,
      id: r.id,
      forgeKind: r.forge_kind,
      forgeInstance: r.forge_instance,
      forgeRepoId: r.forge_repo_id,
      defaultBranch: r.default_branch,
      forgeSecretRef: r.forge_secret_ref,
      localRepoPath: r.settings?.localRepoPath ?? undefined,
    };
  }

  async getLatestSpecRevision(
    orgId: string,
    projectId: string,
    changeKey: string,
  ): Promise<StoredSpecRevision | null> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const res = await client.query<{
        id: string;
        change_key: string;
        revision: number;
        state: SpecState;
        source_sha: string | null;
        bundle_sha: string;
        bundle_uri: string;
        created_at: Date;
      }>(
        `SELECT * FROM specs
         WHERE org_id = $1 AND project_id = $2 AND change_key = $3
         ORDER BY revision DESC LIMIT 1`,
        [orgId, projectId, changeKey],
      );
      const r = res.rows[0];
      if (!r) return null;
      return {
        orgId,
        projectId,
        id: r.id,
        changeKey: r.change_key,
        revision: r.revision,
        state: r.state,
        sourceSha: r.source_sha ?? '0'.repeat(40),
        bundleSha: r.bundle_sha,
        bundleUri: r.bundle_uri,
        title: r.change_key,
        targetPaths: [],
        lint: { ready: r.state === 'frozen', sizeClass: 'S', bundleSha: r.bundle_sha, issues: [] },
        createdAt: r.created_at.toISOString(),
      };
    });
  }

  async insertSpecRevision(spec: StoredSpecRevision): Promise<StoredSpecRevision> {
    return withOrgTransaction(this.pool, spec.orgId, async (client) => {
      const id = spec.id || crypto.randomUUID();
      await client.query(
        `INSERT INTO specs (
          org_id, project_id, id, change_key, revision, state, source_sha, bundle_sha, bundle_uri
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          spec.orgId,
          spec.projectId,
          id,
          spec.changeKey,
          spec.revision,
          spec.state,
          spec.sourceSha,
          spec.bundleSha,
          spec.bundleUri,
        ],
      );
      return { ...spec, id };
    });
  }

  async listSpecRevisions(
    orgId: string,
    projectId: string,
    options: { latestOnly?: boolean } = {},
  ): Promise<StoredSpecRevision[]> {
    return withOrgTransaction(this.pool, orgId, async (client) => {
      const query = options.latestOnly
        ? `SELECT DISTINCT ON (change_key) * FROM specs
           WHERE org_id = $1 AND project_id = $2
           ORDER BY change_key ASC, revision DESC`
        : `SELECT * FROM specs
           WHERE org_id = $1 AND project_id = $2
           ORDER BY change_key ASC, revision DESC`;
      const res = await client.query<{
        id: string;
        change_key: string;
        revision: number;
        state: SpecState;
        source_sha: string | null;
        bundle_sha: string;
        bundle_uri: string;
        created_at: Date;
      }>(query, [orgId, projectId]);
      return res.rows.map((r) => ({
        orgId,
        projectId,
        id: r.id,
        changeKey: r.change_key,
        revision: r.revision,
        state: r.state,
        sourceSha: r.source_sha ?? '0'.repeat(40),
        bundleSha: r.bundle_sha,
        bundleUri: r.bundle_uri,
        title: r.change_key,
        targetPaths: [],
        lint: { ready: r.state === 'frozen', sizeClass: 'S', bundleSha: r.bundle_sha, issues: [] },
        createdAt: r.created_at.toISOString(),
      }));
    });
  }
}
