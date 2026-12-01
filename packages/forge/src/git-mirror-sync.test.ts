import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildForgeCloneUrl, syncManagedBareMirror } from './git-mirror-sync.js';

describe('@aidevos-open/forge managed remote Git mirror', () => {
  it('builds canonical HTTPS/HTTP clone URLs across GitHub, GHE, GitLab, and Gitea', () => {
    expect(
      buildForgeCloneUrl({ forgeKind: 'github', forgeInstance: 'github.com', forgeRepoId: 'acme/app' }),
    ).toBe('https://github.com/acme/app.git');
    expect(
      buildForgeCloneUrl({ forgeKind: 'gitlab', forgeInstance: 'gitlab.corp.internal', forgeRepoId: 'team/svc' }),
    ).toBe('https://gitlab.corp.internal/team/svc.git');
    expect(
      buildForgeCloneUrl({ forgeKind: 'gitea', forgeInstance: 'gitea:3000', forgeRepoId: 'demo/sample' }),
    ).toBe('http://gitea:3000/demo/sample.git');
  });

  it('clones and incrementally fetches a remote bare repository into an isolated mirrorRoot', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-mirror-test-'));
    const remoteBare = path.join(tmp, 'remote.git');
    const authorWork = path.join(tmp, 'author');
    const mirrorRoot = path.join(tmp, 'mirrors');

    const git = (cwd: string, args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=Dev', '-c', 'user.email=dev@local', ...args],
        { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      ).trim();

    try {
      fs.mkdirSync(remoteBare, { recursive: true });
      execFileSync('git', ['init', '--bare', remoteBare]);
      fs.mkdirSync(authorWork, { recursive: true });
      fs.writeFileSync(path.join(authorWork, 'README.md'), '# v1\n');
      git(authorWork, ['init', '-b', 'main']);
      git(authorWork, ['add', '-A']);
      git(authorWork, ['commit', '--no-gpg-sign', '-m', 'v1']);
      git(authorWork, ['remote', 'add', 'origin', remoteBare]);
      git(authorWork, ['push', '-u', 'origin', 'main']);
      const sha1 = git(authorWork, ['rev-parse', 'HEAD']);

      const sync1 = syncManagedBareMirror({
        mirrorRoot,
        forgeKind: 'github',
        forgeInstance: 'github.com',
        forgeRepoId: 'acme/app',
        defaultBranch: 'main',
        remoteUrlOverride: remoteBare,
      });
      expect(sync1.headSha).toBe(sha1);
      expect(fs.existsSync(path.join(sync1.mirrorDir, 'HEAD'))).toBe(true);

      // Push a new commit to remote -> second sync MUST fetch and advance headSha
      fs.writeFileSync(path.join(authorWork, 'README.md'), '# v2\n');
      git(authorWork, ['add', '-A']);
      git(authorWork, ['commit', '--no-gpg-sign', '-m', 'v2']);
      git(authorWork, ['push', 'origin', 'main']);
      const sha2 = git(authorWork, ['rev-parse', 'HEAD']);

      const sync2 = syncManagedBareMirror({
        mirrorRoot,
        forgeKind: 'github',
        forgeInstance: 'github.com',
        forgeRepoId: 'acme/app',
        defaultBranch: 'main',
        remoteUrlOverride: remoteBare,
      });
      expect(sync2.headSha).toBe(sha2);
      expect(sync2.headSha).not.toBe(sha1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
