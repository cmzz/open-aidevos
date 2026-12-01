import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function redactCredentials(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 4) continue;
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

export function pushGitRefSafely(input: {
  workdir: string;
  remoteUrl: string;
  localRef: string;
  remoteRef: string;
  username?: string;
  token?: string;
  forceWithLeaseExpected?: string | null;
}): void {
  const secrets = input.token ? [input.token] : [];
  let askpassPath: string | null = null;
  let tmpDir: string | null = null;

  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
    };

    if (input.token) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-askpass-'), );
      fs.chmodSync(tmpDir, 0o700);
      askpassPath = path.join(tmpDir, 'askpass.sh');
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

    const pushArgs = [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'http.followRedirects=false',
      'push',
    ];
    if (input.forceWithLeaseExpected !== undefined) {
      pushArgs.push(
        input.forceWithLeaseExpected === null
          ? `--force-with-lease=${input.remoteRef}:`
          : `--force-with-lease=${input.remoteRef}:${input.forceWithLeaseExpected}`,
      );
    }
    pushArgs.push(input.remoteUrl, `${input.localRef}:${input.remoteRef}`);

    execFileSync('git', pushArgs, {
      cwd: input.workdir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new Error(`Safe git push failed: ${redactCredentials(rawMsg, secrets)}`);
  } finally {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}
