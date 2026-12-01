import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ForgeKind } from '@aidevos-open/contracts';
import { redactCredentials } from './git-push.js';
import { assertAllowedForgeInstance } from './secret-resolver.js';

export function buildForgeCloneUrl(input: {
  forgeKind: ForgeKind;
  forgeInstance: string;
  forgeRepoId: string;
}): string {
  assertAllowedForgeInstance(input.forgeInstance);
  const repoId = input.forgeRepoId.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  if (!repoId || repoId.includes('..')) {
    throw new Error(`Invalid forgeRepoId: ${input.forgeRepoId}`);
  }
  const hasScheme = /^https?:\/\//i.test(input.forgeInstance);
  const host = hasScheme
    ? input.forgeInstance.replace(/\/+$/, '')
    : input.forgeKind === 'gitea'
      ? `http://${input.forgeInstance.replace(/\/+$/, '')}`
      : `https://${input.forgeInstance.replace(/\/+$/, '')}`;
  return `${host}/${repoId}.git`;
}

function runGitWithAskpass(input: {
  args: string[];
  cwd?: string;
  username?: string;
  token?: string;
}): string {
  const secrets = input.token ? [input.token] : [];
  let tmpDir: string | null = null;

  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    };

    if (input.token) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-mirror-askpass-'));
      fs.chmodSync(tmpDir, 0o700);
      const askpassPath = path.join(tmpDir, 'askpass.sh');
      fs.writeFileSync(
        askpassPath,
        `#!/bin/sh
case "$1" in
  *Username*) printf '%s\\n' "$AIDEVOS_GIT_USERNAME" ;;
  *) printf '%s\\n' "$AIDEVOS_GIT_TOKEN" ;;
esac
`,
        { mode: 0o700 },
      );
      env.GIT_ASKPASS = askpassPath;
      env.AIDEVOS_GIT_USERNAME = input.username ?? 'x-access-token';
      env.AIDEVOS_GIT_TOKEN = input.token;
    }

    return execFileSync(
      'git',
      [
        '-c',
        'safe.directory=*',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'http.followRedirects=false',
        ...input.args,
      ],
      {
        cwd: input.cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim();
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Managed Git mirror sync failed: ${redactCredentials(rawMsg, secrets)}`);
  } finally {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

export interface ManagedMirrorSyncResult {
  mirrorDir: string;
  remoteUrl: string;
  headSha: string;
}

/**
 * Clones or fetches a remote GitHub / GHE / GitLab / Gitea repository into a managed bare mirror
 * using GIT_ASKPASS (never embedding tokens in URLs or .git/config).
 */
export function syncManagedBareMirror(input: {
  mirrorRoot: string;
  forgeKind: ForgeKind;
  forgeInstance: string;
  forgeRepoId: string;
  defaultBranch?: string;
  token?: string;
  remoteUrlOverride?: string;
}): ManagedMirrorSyncResult {
  const remoteUrl =
    input.remoteUrlOverride ??
    buildForgeCloneUrl({
      forgeKind: input.forgeKind,
      forgeInstance: input.forgeInstance,
      forgeRepoId: input.forgeRepoId,
    });

  const safeInstance = input.forgeInstance.replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeRepo = input.forgeRepoId.replace(/[^a-zA-Z0-9._-]/g, '__');
  const rootAbs = path.resolve(input.mirrorRoot);
  const mirrorDir = path.resolve(rootAbs, input.forgeKind, safeInstance, `${safeRepo}.git`);
  if (!mirrorDir.startsWith(rootAbs + path.sep)) {
    throw new Error(`Managed mirror path escape blocked: ${mirrorDir}`);
  }
  fs.mkdirSync(path.dirname(mirrorDir), { recursive: true });

  const username =
    input.forgeKind === 'gitlab'
      ? 'oauth2'
      : input.forgeKind === 'gitea'
        ? input.forgeRepoId.split('/')[0] ?? 'gitea'
        : 'x-access-token';

  if (!fs.existsSync(path.join(mirrorDir, 'HEAD'))) {
    runGitWithAskpass({
      args: ['clone', '--bare', remoteUrl, mirrorDir],
      username,
      token: input.token,
    });
  } else {
    runGitWithAskpass({
      args: ['-C', mirrorDir, 'fetch', '--prune', remoteUrl, '+refs/heads/*:refs/heads/*'],
      username,
      token: input.token,
    });
  }

  const branch = input.defaultBranch ?? 'main';
  let headSha = '';
  for (const ref of [`refs/heads/${branch}`, 'HEAD']) {
    try {
      headSha = runGitWithAskpass({ args: ['-C', mirrorDir, 'rev-parse', '--verify', ref] });
      if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(headSha)) break;
    } catch {
      // try fallback ref
    }
  }
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(headSha)) {
    throw new Error(`Could not resolve HEAD commit SHA in managed mirror ${mirrorDir}`);
  }

  return { mirrorDir, remoteUrl, headSha };
}
