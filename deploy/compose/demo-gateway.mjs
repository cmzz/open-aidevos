import http from 'node:http';
import { Readable } from 'node:stream';

const port = Number(process.env.DEMO_GATEWAY_PORT ?? 4199);
const OPENAI_UPSTREAM = (process.env.OPENAI_UPSTREAM_URL ?? 'https://api.openai.com').replace(/\/+$/, '');
const OPENAI_API_KEY = process.env.OPENAI_API_KEY ?? '';
const OPENAI_PROXY_ALLOW_KEYLESS = process.env.OPENAI_PROXY_ALLOW_KEYLESS === 'true';
const OPENAI_MODEL_OVERRIDE = process.env.OPENAI_MODEL_OVERRIDE ?? '';
const ANTHROPIC_UPSTREAM = (process.env.ANTHROPIC_UPSTREAM_URL ?? 'https://api.anthropic.com').replace(/\/+$/, '');
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY ?? '';
const ANTHROPIC_PROXY_ALLOW_KEYLESS = process.env.ANTHROPIC_PROXY_ALLOW_KEYLESS === 'true';

function joinUpstreamUrl(base, urlPath) {
  // Avoid duplicating /v1 when upstream base already includes /v1 (e.g. MiMo, GLM, local routers)
  if (base.endsWith('/v1') && urlPath.startsWith('/v1/')) {
    return `${base}${urlPath.slice(3)}`;
  }
  return `${base}${urlPath}`;
}

function maybeRewriteModel(rawBody) {
  if (!OPENAI_MODEL_OVERRIDE || !rawBody || rawBody.length === 0) return rawBody;
  try {
    const parsed = JSON.parse(rawBody.toString('utf8'));
    if (parsed && typeof parsed === 'object' && 'model' in parsed) {
      parsed.model = OPENAI_MODEL_OVERRIDE;
      return Buffer.from(JSON.stringify(parsed), 'utf8');
    }
  } catch {
    // non-JSON body; forward unmodified
  }
  return rawBody;
}

function collectBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function proxyUpstream(req, res, targetBase, authHeaders, rewriteModel = false) {
  const urlPath = req.url ?? '/';
  const targetUrl = joinUpstreamUrl(targetBase, urlPath);
  const collected = req.method === 'GET' || req.method === 'HEAD' ? undefined : await collectBody(req);
  const body = rewriteModel && collected ? maybeRewriteModel(collected) : collected;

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
  const openaiLive = Boolean(OPENAI_API_KEY || OPENAI_PROXY_ALLOW_KEYLESS);
  const anthropicLive = Boolean(ANTHROPIC_API_KEY || ANTHROPIC_PROXY_ALLOW_KEYLESS);

  if (url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        status: 'ok',
        service: 'aidevos-open-llm-gateway',
        mode: openaiLive || anthropicLive ? 'live-proxy' : 'offline-demo',
        providers: {
          openai: openaiLive,
          anthropic: anthropicLive,
        },
      }),
    );
    return;
  }

  // Real Anthropic proxy (zero-secret: real x-api-key stays ONLY inside this gateway container)
  if (anthropicLive && url.startsWith('/v1/messages')) {
    const headers = { 'anthropic-version': req.headers['anthropic-version'] ?? '2023-06-01' };
    if (ANTHROPIC_API_KEY) headers['x-api-key'] = ANTHROPIC_API_KEY;
    await proxyUpstream(req, res, ANTHROPIC_UPSTREAM, headers);
    return;
  }

  // Real OpenAI / OpenAI-compatible proxy (supports /v1/responses, /v1/chat/completions, /v1/models)
  if (openaiLive && url.startsWith('/v1/')) {
    const headers = {};
    if (OPENAI_API_KEY) headers.authorization = `Bearer ${OPENAI_API_KEY}`;
    await proxyUpstream(req, res, OPENAI_UPSTREAM, headers, true);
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
  const mode =
    OPENAI_API_KEY || OPENAI_PROXY_ALLOW_KEYLESS || ANTHROPIC_API_KEY || ANTHROPIC_PROXY_ALLOW_KEYLESS
      ? 'live-proxy'
      : 'offline-demo';
  console.log(`[llm-gateway] listening on 0.0.0.0:${port} (mode=${mode})`);
});
