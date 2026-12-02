import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

type MockRequest = {
  method: string;
  path: string;
  body: unknown;
};

type MockRoute = {
  status?: number;
  body: unknown;
};

type CliResult = {
  code: number;
  stdout: string;
  stderr: string;
};

const here = path.dirname(fileURLToPath(import.meta.url));
const cliScript = path.resolve(here, '../../../scripts/aidevos-cli.mjs');

async function runCli(args: string[], env: Record<string, string> = {}): Promise<CliResult> {
  try {
    const result = await execFileAsync(process.execPath, [cliScript, ...args], {
      env: { ...process.env, ...env },
    });
    return {
      code: 0,
      stdout: String(result.stdout),
      stderr: String(result.stderr),
    };
  } catch (error) {
    const failure = error as {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: typeof failure.code === 'number' ? failure.code : 1,
      stdout: String(failure.stdout ?? ''),
      stderr: String(failure.stderr ?? ''),
    };
  }
}

async function withMockServer(
  routes: Record<string, MockRoute>,
  verify: (baseUrl: string, requests: MockRequest[]) => Promise<void>,
): Promise<void> {
  const requests: MockRequest[] = [];
  const server = createServer((request, response) => {
    let rawBody = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      rawBody += chunk;
    });
    request.on('end', () => {
      const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
      const method = request.method ?? 'GET';
      const routeKey = `${method} ${requestUrl.pathname}`;
      const body = rawBody ? JSON.parse(rawBody) : undefined;
      requests.push({ method, path: requestUrl.pathname, body });

      const route = routes[routeKey];
      if (!route) {
        response.statusCode = 404;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: 'route_not_found', routeKey }));
        return;
      }

      response.statusCode = route.status ?? 200;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(route.body));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address() as AddressInfo;
  try {
    await verify(`http://127.0.0.1:${address.port}`, requests);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }
}

describe('aidevos CLI', () => {
  it('prints help for all supported subcommands', async () => {
    const result = await runCli(['--help']);

    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('aidevos lint');
    expect(result.stdout).toContain('aidevos sync');
    expect(result.stdout).toContain('aidevos intakes <projectId>');
    expect(result.stdout).toContain('aidevos capacity');
    expect(result.stdout).toContain('aidevos dispatch');
    expect(result.stdout).toContain('--template <slug>');
    expect(result.stdout).toContain('--backend <name>');
    expect(result.stdout).toContain('--model <model>');
    expect(result.stdout).toContain('--reviewer-model <model>');
    expect(result.stdout).toContain('aidevos watch');
    expect(result.stdout).toContain('aidevos status');
    expect(result.stdout).toContain('aidevos logs');
    expect(result.stdout).toContain('aidevos approve <runId>');
    expect(result.stdout).toContain('aidevos reject <runId>');
    expect(result.stdout).toContain('aidevos compile-issue');
  });

  it('rejects intakes without a project identifier', async () => {
    const result = await runCli(['intakes']);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('Usage: aidevos intakes <projectId>\n');
  });

  it('fetches and formats engineering capacity', async () => {
    await withMockServer(
      {
        'GET /api/v1/capacity': {
          body: {
            quotaPolicies: [{ maxActiveTasks: 20 }],
            activeRuns: 3,
            queuedRuns: 1,
          },
        },
      },
      async (baseUrl, requests) => {
        const result = await runCli(['capacity'], { AIDEVOS_URL: baseUrl });

        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({
          quotaPolicies: [{ maxActiveTasks: 20 }],
          activeRuns: 3,
          queuedRuns: 1,
        });
        expect(requests).toEqual([
          { method: 'GET', path: '/api/v1/capacity', body: undefined },
        ]);
      },
    );
  });

  it('forwards dispatch template, backend, model, and reviewer model flags', async () => {
    await withMockServer(
      {
        'POST /api/v1/batches': {
          status: 201,
          body: { batchId: 'batch-1', dispatchedCount: 2 },
        },
      },
      async (baseUrl, requests) => {
        const result = await runCli(
          [
            'dispatch',
            'project-1',
            'spec-1',
            '--template',
            'cross-model-hardening',
            '--backend',
            'codex',
            '--model',
            'author-model',
            '--reviewer-model',
            'reviewer-model',
            'spec-2',
          ],
          { AIDEVOS_URL: baseUrl },
        );

        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({
          batchId: 'batch-1',
          dispatchedCount: 2,
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]).toEqual({
          method: 'POST',
          path: '/api/v1/batches',
          body: {
            projectId: 'project-1',
            specIds: ['spec-1', 'spec-2'],
            enforceWaveBarrier: true,
            templateSlug: 'cross-model-hardening',
            agentBackend: 'codex',
            agentModel: 'author-model',
            reviewerModel: 'reviewer-model',
          },
        });
      },
    );
  });

  it('fails closed when approval input lacks an attested SHA', async () => {
    await withMockServer(
      {
        'GET /api/v1/runs/run-missing-sha': {
          body: {
            run: {
              id: 'run-missing-sha',
              generation: 3,
              headSha: 'a'.repeat(40),
              diffSha: null,
            },
          },
        },
      },
      async (baseUrl, requests) => {
        const result = await runCli(['approve', 'run-missing-sha'], {
          AIDEVOS_URL: baseUrl,
        });

        expect(result.code).toBe(2);
        expect(result.stdout).toBe('');
        expect(result.stderr).toContain('attested headSha and diffSha');
        expect(requests).toEqual([
          {
            method: 'GET',
            path: '/api/v1/runs/run-missing-sha',
            body: undefined,
          },
        ]);
      },
    );
  });

  it('approves with exact generation and SHA bindings', async () => {
    const headSha = 'a'.repeat(40);
    const diffSha = 'b'.repeat(64);
    await withMockServer(
      {
        'GET /api/v1/runs/run-1': {
          body: {
            run: {
              id: 'run-1',
              generation: 7,
              headSha,
              diffSha,
            },
          },
        },
        'POST /api/v1/runs/run-1/approve': {
          body: { ok: true },
        },
      },
      async (baseUrl, requests) => {
        const result = await runCli(
          ['approve', 'run-1', '--publish', '--comment', 'verified locally'],
          { AIDEVOS_URL: baseUrl },
        );

        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ ok: true });
        expect(requests).toHaveLength(2);
        expect(requests[1]).toEqual({
          method: 'POST',
          path: '/api/v1/runs/run-1/approve',
          body: {
            expectedGeneration: 7,
            expectedHeadSha: headSha,
            expectedDiffSha: diffSha,
            publishNow: true,
            comment: 'verified locally',
          },
        });
      },
    );
  });

  it('rejects a run with the complete operator reason', async () => {
    await withMockServer(
      {
        'POST /api/v1/runs/run-2/reject': {
          body: { ok: true },
        },
      },
      async (baseUrl, requests) => {
        const result = await runCli(
          ['reject', 'run-2', 'needs', 'targeted', 'changes'],
          { AIDEVOS_URL: baseUrl },
        );

        expect(result.code).toBe(0);
        expect(JSON.parse(result.stdout)).toEqual({ ok: true });
        expect(requests).toEqual([
          {
            method: 'POST',
            path: '/api/v1/runs/run-2/reject',
            body: { reason: 'needs targeted changes' },
          },
        ]);
      },
    );
  });

  it('fails closed when rejection has no reason', async () => {
    const result = await runCli(['reject', 'run-3']);

    expect(result.code).toBe(2);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('Usage: aidevos reject <runId> <reason...>');
  });
});
