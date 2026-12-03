import {
  spawn,
  type ChildProcessByStdio,
} from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

interface GatewayRouteConfig {
  protocol: 'openai' | 'anthropic';
  upstreamUrl: string;
  apiKeyEnv?: string;
  allowKeyless?: boolean;
  modelOverride?: string;
}

interface GatewayServerConfig {
  env?: NodeJS.ProcessEnv;
  routes?: Record<string, GatewayRouteConfig>;
}

interface GatewayModule {
  createGatewayServer(config?: GatewayServerConfig): http.Server;
  parseGatewayRoutes(
    rawJson?: string,
    env?: NodeJS.ProcessEnv,
  ): Record<string, GatewayRouteConfig>;
}

interface CapturedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface UpstreamFixture {
  origin: string;
  requests: CapturedRequest[];
  close(): Promise<void>;
}

interface ChildExit {
  code: number | null;
  signal: NodeJS.Signals | null;
}

interface HealthBody {
  routes: Array<{ id: string; protocol: string }>;
}

type GatewayChildProcess = ChildProcessByStdio<null, Readable, Readable>;

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(currentDirectory, '../../..');
const gatewayPath = path.join(repositoryRoot, 'deploy/compose/demo-gateway.mjs');
const gatewayModule = await import(
  new URL('../../../deploy/compose/demo-gateway.mjs', import.meta.url).href
) as GatewayModule;

function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('gateway test server did not bind to a TCP port');
  }
  return `http://127.0.0.1:${address.port}`;
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
    server.closeAllConnections();
  });
}

async function createMockUpstream(): Promise<UpstreamFixture> {
  const requests: CapturedRequest[] = [];
  const server = http.createServer(async (req, res) => {
    const body = await readRequestBody(req);
    requests.push({
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.headers,
      body: body.toString('utf8'),
    });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'mock-upstream-response', ok: true }));
  });
  const origin = await listen(server);
  return {
    origin,
    requests,
    close: () => closeServer(server),
  };
}

function waitForGatewayPort(
  child: GatewayChildProcess,
  readStdout: () => string,
  readStderr: () => string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      clearInterval(poll);
      reject(new Error(`gateway child startup timed out: ${readStderr()}`));
    }, 5_000);
    const poll = setInterval(() => {
      const match = /listening on 0\.0\.0\.0:(\d+)/.exec(readStdout());
      if (match?.[1]) {
        clearTimeout(timeout);
        clearInterval(poll);
        resolve(Number(match[1]));
        return;
      }
      if (child.exitCode !== null) {
        clearTimeout(timeout);
        clearInterval(poll);
        reject(new Error(`gateway child exited before startup: ${readStderr()}`));
      }
    }, 10);
  });
}

function waitForExit(child: GatewayChildProcess): Promise<ChildExit> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({
      code: child.exitCode,
      signal: child.signalCode,
    });
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('gateway child process did not terminate'));
    }, 2_000);
    child.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
  });
}

describe('057c multi-upstream model gateway', () => {
  it('forwards named OpenAI and Anthropic routes without exposing client or upstream credentials', async () => {
    const openaiUpstream = await createMockUpstream();
    const anthropicUpstream = await createMockUpstream();
    const openaiSecret = 'test-openai-route-secret';
    const anthropicSecret = 'test-anthropic-route-secret';
    const routeConfig = {
      'openai-primary': {
        protocol: 'openai',
        upstreamUrl: openaiUpstream.origin,
        apiKeyEnv: 'TEST_OPENAI_ROUTE_KEY',
        modelOverride: 'gateway-selected-model',
      },
      'anthropic-primary': {
        protocol: 'anthropic',
        upstreamUrl: anthropicUpstream.origin,
        apiKeyEnv: 'TEST_ANTHROPIC_ROUTE_KEY',
      },
    } satisfies Record<string, GatewayRouteConfig>;
    const env: NodeJS.ProcessEnv = {
      LLM_GATEWAY_ROUTES_JSON: JSON.stringify(routeConfig),
      TEST_OPENAI_ROUTE_KEY: openaiSecret,
      TEST_ANTHROPIC_ROUTE_KEY: anthropicSecret,
    };
    const gateway = gatewayModule.createGatewayServer({ env });
    const gatewayOrigin = await listen(gateway);

    try {
      const openaiResponse = await fetch(
        `${gatewayOrigin}/routes/openai-primary/v1/chat/completions`,
        {
          method: 'POST',
          headers: {
            authorization: 'Bearer client-supplied-secret',
            'content-type': 'application/json',
            'x-api-key': 'client-supplied-x-api-key',
          },
          body: JSON.stringify({ model: 'client-selected-model', messages: [] }),
        },
      );
      expect(openaiResponse.status).toBe(200);
      expect(await openaiResponse.json()).toEqual({
        id: 'mock-upstream-response',
        ok: true,
      });
      expect(openaiUpstream.requests).toHaveLength(1);
      expect(openaiUpstream.requests[0]?.method).toBe('POST');
      expect(openaiUpstream.requests[0]?.url).toBe('/v1/chat/completions');
      expect(openaiUpstream.requests[0]?.headers.authorization).toBe(
        `Bearer ${openaiSecret}`,
      );
      expect(openaiUpstream.requests[0]?.headers['x-api-key']).toBeUndefined();
      expect(JSON.parse(openaiUpstream.requests[0]?.body ?? '{}')).toEqual({
        model: 'gateway-selected-model',
        messages: [],
      });

      const anthropicResponse = await fetch(
        `${gatewayOrigin}/routes/anthropic-primary/v1/messages`,
        {
          method: 'POST',
          headers: {
            'anthropic-version': '2023-06-01',
            authorization: 'Bearer client-supplied-secret',
            'content-type': 'application/json',
            'x-api-key': 'client-supplied-x-api-key',
          },
          body: JSON.stringify({ model: 'client-anthropic-model', messages: [] }),
        },
      );
      expect(anthropicResponse.status).toBe(200);
      expect(anthropicUpstream.requests).toHaveLength(1);
      expect(anthropicUpstream.requests[0]?.url).toBe('/v1/messages');
      expect(anthropicUpstream.requests[0]?.headers['x-api-key']).toBe(
        anthropicSecret,
      );
      expect(anthropicUpstream.requests[0]?.headers.authorization).toBeUndefined();
      expect(JSON.parse(anthropicUpstream.requests[0]?.body ?? '{}')).toEqual({
        model: 'client-anthropic-model',
        messages: [],
      });

      const unknownRoute = await fetch(
        `${gatewayOrigin}/routes/missing-route/v1/chat/completions`,
      );
      expect(unknownRoute.status).toBe(404);
      expect(await unknownRoute.json()).toEqual({
        error: 'unknown_gateway_route',
      });

      const healthResponse = await fetch(`${gatewayOrigin}/healthz`);
      expect(healthResponse.status).toBe(200);
      const healthBody = await healthResponse.json() as HealthBody;
      expect(healthBody.routes).toEqual([
        { id: 'openai-primary', protocol: 'openai' },
        { id: 'anthropic-primary', protocol: 'anthropic' },
      ]);
      const serializedHealth = JSON.stringify(healthBody);
      expect(serializedHealth).toContain('openai-primary');
      expect(serializedHealth).toContain('anthropic-primary');
      expect(serializedHealth).not.toContain(openaiSecret);
      expect(serializedHealth).not.toContain(anthropicSecret);
      expect(serializedHealth).not.toContain('TEST_OPENAI_ROUTE_KEY');
      expect(serializedHealth).not.toContain('TEST_ANTHROPIC_ROUTE_KEY');
    } finally {
      await closeServer(gateway);
      await openaiUpstream.close();
      await anthropicUpstream.close();
    }
  });

  it('fails closed without a route key and forwards explicitly keyless routes without auth', async () => {
    const upstream = await createMockUpstream();
    const gateway = gatewayModule.createGatewayServer({
      env: {
        LLM_GATEWAY_ROUTES_JSON: JSON.stringify({
          'requires-key': {
            protocol: 'openai',
            upstreamUrl: upstream.origin,
            apiKeyEnv: 'MISSING_ROUTE_API_KEY',
          },
          'explicit-keyless': {
            protocol: 'openai',
            upstreamUrl: upstream.origin,
            allowKeyless: true,
          },
        }),
      },
    });
    const gatewayOrigin = await listen(gateway);

    try {
      const failedResponse = await fetch(
        `${gatewayOrigin}/routes/requires-key/v1/responses`,
        { method: 'POST', body: '{}' },
      );
      expect(failedResponse.status).toBe(502);
      expect(await failedResponse.json()).toEqual({
        error: 'upstream_auth_not_configured',
      });
      expect(upstream.requests).toHaveLength(0);

      const keylessResponse = await fetch(
        `${gatewayOrigin}/routes/explicit-keyless/v1/responses`,
        { method: 'POST', body: '{}' },
      );
      expect(keylessResponse.status).toBe(200);
      expect(upstream.requests).toHaveLength(1);
      expect(upstream.requests[0]?.headers.authorization).toBeUndefined();
      expect(upstream.requests[0]?.headers['x-api-key']).toBeUndefined();
    } finally {
      await closeServer(gateway);
      await upstream.close();
    }
  });

  it('preserves the legacy offline deterministic response', async () => {
    const gateway = gatewayModule.createGatewayServer({ env: {} });
    const gatewayOrigin = await listen(gateway);

    try {
      const response = await fetch(`${gatewayOrigin}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'client-model', messages: [] }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        id: 'demo-completion-1',
        model: 'demo-deterministic-v1',
      });
    } finally {
      await closeServer(gateway);
    }
  });

  it('boots as a standalone process on an ephemeral port and terminates cleanly', async () => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    childEnv.DEMO_GATEWAY_PORT = '0';
    childEnv.LLM_GATEWAY_ROUTES_JSON = JSON.stringify({
      'standalone-route': {
        protocol: 'anthropic',
        upstreamUrl: 'http://127.0.0.1:1',
        allowKeyless: true,
      },
    });
    delete childEnv.OPENAI_API_KEY;
    delete childEnv.ANTHROPIC_API_KEY;

    const child = spawn(process.execPath, [gatewayPath], {
      cwd: repositoryRoot,
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let childStdout = '';
    let childStderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      childStdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      childStderr += chunk;
    });

    try {
      const port = await waitForGatewayPort(
        child,
        () => childStdout,
        () => childStderr,
      );
      const healthResponse = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(healthResponse.status).toBe(200);
      expect(await healthResponse.json()).toMatchObject({
        status: 'ok',
        routes: [{ id: 'standalone-route', protocol: 'anthropic' }],
      });
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM');
      }
      const exit = await waitForExit(child);
      expect(exit.signal).toBe('SIGTERM');
    }
  }, 10_000);
});
