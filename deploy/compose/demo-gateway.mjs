import http from 'node:http';
import { Readable } from 'node:stream';

const port = Number(process.env.DEMO_GATEWAY_PORT ?? 4199);
const OPENAI_UPSTREAM = (process.env.OPENAI_UPSTREAM_URL ?? 'https://api.openai.com').replace(/\/+$/, '');
const OPENAI_API_KEY = process.env.OPENAI_API_KEY ?? '';
const ANTHROPIC_UPSTREAM = (process.env.ANTHROPIC_UPSTREAM_URL ?? 'https://api.anthropic.com').replace(/\/+$/, '');
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY ?? '';

function collectBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function proxyUpstream(req, res, targetBase, authHeaders) {
  const urlPath = req.url ?? '/';
  const targetUrl = `${targetBase}${urlPath}`;
  const body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await collectBody(req);

  const forwardHeaders = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lk = k.toLowerCase();
    // Strip hop-by-hop and sandbox placeholder auth headers; inject real upstream auth here
    if (
      lk === 'host' ||
      lk === 'connection' ||
      lk === 'content-length' ||
      lk === 'authorization' ||
      lk === 'x-api-key'
    ) {
      continue;
    }
    if (typeof v === 'string') forwardHeaders[k] = v;
  }
  Object.assign(forwardHeaders, authHeaders);

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: forwardHeaders,
      body: body && body.length > 0 ? new Uint8Array(body) : undefined,
    });

    const outHeaders = {};
    upstream.headers.forEach((val, key) => {
      const lk = key.toLowerCase();
      if (lk === 'transfer-encoding' || lk === 'content-encoding' || lk === 'connection') return;
      outHeaders[key] = val;
    });
    res.writeHead(upstream.status, outHeaders);

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (err) {
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: 'upstream_gateway_error',
        message: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}

const server = http.createServer(async (req, res) => {
  const url = req.url ?? '/';
  if (url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'ok',
        service: 'aidevos-open-llm-gateway',
        mode: OPENAI_API_KEY || ANTHROPIC_API_KEY ? 'live-proxy' : 'offline-demo',
        providers: {
          openai: Boolean(OPENAI_API_KEY),
          anthropic: Boolean(ANTHROPIC_API_KEY),
        },
      }),
    );
    return;
  }

  // Real Anthropic proxy (zero-secret: real x-api-key stays ONLY inside this gateway container)
  if (ANTHROPIC_API_KEY && url.startsWith('/v1/messages')) {
    await proxyUpstream(req, res, ANTHROPIC_UPSTREAM, {
      'x-api-key': ANTHROPIC_API_KEY,
      'anthropic-version': req.headers['anthropic-version'] ?? '2023-06-01',
    });
    return;
  }

  // Real OpenAI / OpenAI-compatible proxy (supports /v1/responses, /v1/chat/completions, /v1/models)
  if (OPENAI_API_KEY && url.startsWith('/v1/')) {
    await proxyUpstream(req, res, OPENAI_UPSTREAM, {
      authorization: `Bearer ${OPENAI_API_KEY}`,
    });
    return;
  }

  // Offline deterministic demo fallback when no upstream API key is configured
  if (req.method === 'POST' && (url === '/v1/chat/completions' || url === '/v1/messages' || url === '/v1/responses')) {
    await collectBody(req);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'demo-completion-1',
        model: 'demo-deterministic-v1',
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: 'Demo deterministic patch ready for offline verification.',
            },
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 48, total_tokens: 168 },
      }),
    );
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: 'not_found' }));
});

server.listen(port, '0.0.0.0', () => {
  const mode = OPENAI_API_KEY || ANTHROPIC_API_KEY ? 'live-proxy' : 'offline-demo';
  console.log(`[llm-gateway] listening on 0.0.0.0:${port} (mode=${mode})`);
});
