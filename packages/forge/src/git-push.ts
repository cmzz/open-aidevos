import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type CandidateBundleResolver = (
  uri: string,
  expectedSha256?: string,
) => Promise<Buffer>;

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

export function pushCandidateBundleExact(input: {
  bundleUri: string;
  remoteUrl: string;
  remoteRef: string;
  expectedRemoteSha: string | null;
  expectedHeadSha: string;
  expectedBundleDigest?: string;
  username?: string;
  token?: string;
}): void {
  if (!input.bundleUri.startsWith('file://')) {
    throw new Error(
      `Unsupported candidate bundle URI scheme (fail-closed): ${input.bundleUri}. Only file:// bundles are supported by local git push.`,
    );
  }
  const bundlePath = path.resolve(input.bundleUri.slice('file://'.length));
  if (!fs.existsSync(bundlePath)) {
    throw new Error(`Candidate git bundle not found at ${bundlePath}`);
  }

  pushCandidateBundleBytesExact({
    bundleBytes: fs.readFileSync(bundlePath),
    remoteUrl: input.remoteUrl,
    remoteRef: input.remoteRef,
    expectedRemoteSha: input.expectedRemoteSha,
    expectedHeadSha: input.expectedHeadSha,
    expectedBundleDigest: input.expectedBundleDigest,
    username: input.username,
    token: input.token,
  });
}

export function pushCandidateBundleBytesExact(input: {
  bundleBytes: Buffer;
  remoteUrl: string;
  remoteRef: string;
  expectedRemoteSha: string | null;
  expectedHeadSha: string;
  expectedBundleDigest?: string;
  username?: string;
  token?: string;
}): void {
  const actualBundleDigest = crypto
    .createHash('sha256')
    .update(input.bundleBytes)
    .digest('hex');
  if (input.expectedBundleDigest && actualBundleDigest !== input.expectedBundleDigest) {
    throw new Error(
      `Candidate bundle digest mismatch before push: expected ${input.expectedBundleDigest}, got ${actualBundleDigest}`,
    );
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-push-bundle-'));
  fs.chmodSync(tempRoot, 0o700);
  const bundlePath = path.join(tempRoot, 'candidate.bundle');
  const scratch = path.join(tempRoot, 'repository.git');
  fs.writeFileSync(bundlePath, input.bundleBytes, { mode: 0o600 });

  try {
    execFileSync(
      'git',
      [
        '-c',
        'safe.directory=*',
        '-c',
        'core.hooksPath=/dev/null',
        'clone',
        '--bare',
        bundlePath,
        scratch,
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const unpackedHead = execFileSync('git', ['-C', scratch, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (unpackedHead !== input.expectedHeadSha) {
      throw new Error(
        `Bundle HEAD mismatch before push: expected ${input.expectedHeadSha}, got ${unpackedHead}`,
      );
    }

    pushGitRefSafely({
      workdir: scratch,
      remoteUrl: input.remoteUrl,
      localRef: unpackedHead,
      remoteRef: input.remoteRef,
      username: input.username,
      token: input.token,
      forceWithLeaseExpected: input.expectedRemoteSha,
    });
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

export async function pushCandidateBundleFromStoreExact(input: {
  bundleUri: string;
  remoteUrl: string;
  remoteRef: string;
  expectedRemoteSha: string | null;
  expectedHeadSha: string;
  expectedBundleDigest?: string;
  bundleResolver?: CandidateBundleResolver;
  username?: string;
  token?: string;
}): Promise<void> {
  if (input.bundleUri.startsWith('file://')) {
    pushCandidateBundleExact({
      bundleUri: input.bundleUri,
      remoteUrl: input.remoteUrl,
      remoteRef: input.remoteRef,
      expectedRemoteSha: input.expectedRemoteSha,
      expectedHeadSha: input.expectedHeadSha,
      expectedBundleDigest: input.expectedBundleDigest,
      username: input.username,
      token: input.token,
    });
    return;
  }

  if (!input.bundleResolver) {
    throw new Error(
      `Candidate bundle resolver missing for non-file URI (fail-closed): ${input.bundleUri}`,
    );
  }

  const bundleBytes = await input.bundleResolver(
    input.bundleUri,
    input.expectedBundleDigest,
  );
  pushCandidateBundleBytesExact({
    bundleBytes,
    remoteUrl: input.remoteUrl,
    remoteRef: input.remoteRef,
    expectedRemoteSha: input.expectedRemoteSha,
    expectedHeadSha: input.expectedHeadSha,
    expectedBundleDigest: input.expectedBundleDigest,
    username: input.username,
    token: input.token,
  });
}
