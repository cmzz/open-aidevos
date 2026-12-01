#!/usr/bin/env node
import path from 'node:path';
import {
  compileIssueToOpenSpecDraft,
  scanOpenSpecChangesFromDir,
} from '../packages/openspec/dist/index.js';

const [cmd, ...args] = process.argv.slice(2);
const baseUrl = (process.env.AIDEVOS_URL ?? 'http://127.0.0.1:4100').replace(/\/+$/, '');
const token = process.env.AIDEVOS_TOKEN ?? '';

function headers(extra = {}) {
  return {
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

if (!cmd || cmd === '--help' || cmd === '-h') {
  console.log(`aidevos-open CLI

Usage:
  aidevos lint [repoPath]                     Scan & lint openspec/changes/* locally
  aidevos sync <projectId>                    Trigger repo-native OpenSpec sync
  aidevos dispatch <projectId> <specId...>    Dispatch batch wave runs
  aidevos watch                               List active Fleet runs
  aidevos compile-issue <num> <title> <body>  Compile an Issue into an OpenSpec draft bundle`);
  process.exit(0);
}

if (cmd === 'lint') {
  const repoPath = path.resolve(args[0] ?? process.cwd());
  const scan = scanOpenSpecChangesFromDir(repoPath);
  console.log(
    JSON.stringify(
      {
        repoPath,
        discovered: scan.discovered.map((d) => ({
          changeKey: d.changeKey,
          ready: d.lint.ready,
          sizeClass: d.lint.sizeClass,
          issues: d.lint.issues,
        })),
        rejected: scan.rejected,
      },
      null,
      2,
    ),
  );
  const failed = scan.rejected.length > 0 || scan.discovered.some((d) => !d.lint.ready);
  process.exit(failed ? 1 : 0);
}

if (cmd === 'compile-issue') {
  const [issueNumber, title, ...bodyParts] = args;
  if (!issueNumber || !title) {
    console.error('Usage: aidevos compile-issue <num> <title> [body]');
    process.exit(2);
  }
  const draft = compileIssueToOpenSpecDraft({
    issueNumber,
    title,
    body: bodyParts.join(' '),
  });
  console.log(JSON.stringify(draft, null, 2));
  process.exit(0);
}

if (cmd === 'sync') {
  const projectId = args[0];
  if (!projectId) {
    console.error('Usage: aidevos sync <projectId>');
    process.exit(2);
  }
  const res = await fetch(`${baseUrl}/api/v1/projects/${projectId}/sync-specs`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' }),
    body: JSON.stringify({}),
  });
  console.log(JSON.stringify(await res.json(), null, 2));
  process.exit(res.ok ? 0 : 1);
}

if (cmd === 'dispatch') {
  const [projectId, ...specIds] = args;
  if (!projectId || specIds.length === 0) {
    console.error('Usage: aidevos dispatch <projectId> <specId...>');
    process.exit(2);
  }
  const res = await fetch(`${baseUrl}/api/v1/batches`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/json' }),
    body: JSON.stringify({ projectId, specIds, enforceWaveBarrier: true }),
  });
  console.log(JSON.stringify(await res.json(), null, 2));
  process.exit(res.ok ? 0 : 1);
}

if (cmd === 'watch') {
  const res = await fetch(`${baseUrl}/api/v1/runs`, { headers: headers() });
  console.log(JSON.stringify(await res.json(), null, 2));
  process.exit(res.ok ? 0 : 1);
}

console.error(`Unknown command: ${cmd}`);
process.exit(2);
