import http from 'node:http';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

const VALID_PROTOCOLS = new Set(['openai', 'anthropic']);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeUpstreamUrl(value, routeId) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`gateway_route_upstream_url_invalid:${routeId}`);
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`gateway_route_upstream_url_invalid:${routeId}`);
  }

  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0
  ) {
    throw new Error(`gateway_route_upstream_url_invalid:${routeId}`);
  }

  return parsed.toString().replace(/\/+$/, '');
}

function normalizeGatewayRoutes(rawRoutes, env) {
  if (!isRecord(rawRoutes)) {
    throw new Error('gateway_routes_must_be_object');
  }

  const routeEntries = [];
  for (const [routeId, rawRoute] of Object.entries(rawRoutes)) {
    if (routeId.length === 0 || routeId.includes('/')) {
      throw new Error(`gateway_route_id_invalid:${routeId}`);
    }
    if (!isRecord(rawRoute)) {
      throw new Error(`gateway_route_must_be_object:${routeId}`);
    }

    const { protocol, upstreamUrl, apiKeyEnv, allowKeyless, modelOverride } = rawRoute;
    if (typeof protocol !== 'string' || !VALID_PROTOCOLS.has(protocol)) {
      throw new Error(`gateway_route_protocol_invalid:${routeId}`);
    }
    if (apiKeyEnv !== undefined && (typeof apiKeyEnv !== 'string' || apiKeyEnv.length === 0)) {
      throw new Error(`gateway_route_api_key_env_invalid:${routeId}`);
    }
    if (allowKeyless !== undefined && typeof allowKeyless !== 'boolean') {
      throw new Error(`gateway_route_allow_keyless_invalid:${routeId}`);
    }
    if (modelOverride !== undefined && (typeof modelOverride !== 'string' || modelOverride.length === 0)) {
      throw new Error(`gateway_route_model_override_invalid:${routeId}`);
    }

    const configuredKeyValue = apiKeyEnv === undefined ? undefined : env[apiKeyEnv];
    if (configuredKeyValue !== undefined && typeof configuredKeyValue !== 'string') {
      throw new Error(`gateway_route_api_key_value_invalid:${routeId}`);
    }

    routeEntries.push([
      routeId,
      {
        protocol,
        upstreamUrl: normalizeUpstreamUrl(upstreamUrl, routeId),
        ...(apiKeyEnv === undefined ? {} : { apiKeyEnv }),
        allowKeyless: allowKeyless === true,
        ...(modelOverride === undefined ? {} : { modelOverride }),
      },
    ]);
  }
  return Object.fromEntries(routeEntries);
}

export function parseGatewayRoutes(rawJson, env = process.env) {
  if (rawJson === undefined || rawJson === '') {
    return {};
  }

  let rawRoutes;
  try {
    rawRoutes = JSON.parse(rawJson);
  } catch {
    throw new Error('gateway_routes_json_invalid');
  }

  return normalizeGatewayRoutes(rawRoutes, env);
}

function joinUpstreamUrl(base, urlPath) {
  if (base.endsWith('/v1') && (urlPath === '/v1' || urlPath.startsWith('/v1/'))) {
    return `${base}${urlPath.slice(3)}`;
  }
  return `${base}${urlPath}`;
}

function rewriteModel(rawBody, modelOverride) {
  if (!modelOverride || !rawBody || rawBody.length === 0) {
    return rawBody;
  }

  try {
    const parsed = JSON.parse(rawBody.toString('utf8'));
    if (isRecord(parsed) && 'model' in parsed) {
      parsed.model = modelOverride;
      return Buffer.from(JSON.stringify(parsed), 'utf8');
    }
  } catch {
    return rawBody;
  }
  return rawBody;
}

function collectBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function proxyUpstream(req, res, targetBase, authHeaders, options = {}) {
  const urlPath = options.urlPath ?? req.url ?? '/';
  const targetUrl = joinUpstreamUrl(targetBase, urlPath);

  try {
    const collected = req.method === 'GET' || req.method === 'HEAD'
      ? undefined
      : await collectBody(req);
    const body = req.method === 'POST'
      ? rewriteModel(collected, options.modelOverride)
      : collected;

    const forwardHeaders = {};
    for (const [name, value] of Object.entries(req.headers)) {
      const lowerName = name.toLowerCase();
      if (
        lowerName === 'host' ||
        lowerName === 'connection' ||
        lowerName === 'content-length' ||
        lowerName === 'authorization' ||
        lowerName === 'x-api-key'
      ) {
        continue;
      }
      if (typeof value === 'string') {
        forwardHeaders[name] = value;
      } else if (Array.isArray(value)) {
        forwardHeaders[name] = value.join(', ');
      }
    }
    Object.assign(forwardHeaders, authHeaders);

    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers: forwardHeaders,
      body: body && body.length > 0 ? new Uint8Array(body) : undefined
    });

    const outHeaders = {};
    upstream.headers.forEach((value, name) => {
      const lowerName = name.toLowerCase();
      if (
        lowerName === 'transfer-encoding' ||
        lowerName === 'content-encoding' ||
        lowerName === 'connection'
      ) {
        return;
      }
      outHeaders[name] = value;
    });
    res.writeHead(upstream.status, outHeaders);

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      res.end();
    }
  } catch (error) {
    sendJson(res, 502, {
      error: 'upstream_gateway_error',
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

function parseNamedRouteRequest(urlPath) {
  const match = /^\/routes\/([^/]+)(\/v1(?:\/.*)?)$/.exec(urlPath);
  if (!match) {
    return undefined;
  }

  try {
    return {
      routeId: decodeURIComponent(match[1]),
      upstreamPath: match[2],
    };
  } catch {
    return undefined;
  }
}

function resolveRouteAuthHeaders(route, env) {
  const apiKey = route.apiKeyEnv === undefined ? undefined : env[route.apiKeyEnv];
  if (typeof apiKey === 'string' && apiKey.length > 0) {
    return route.protocol === 'openai'
      ? { authorization: `Bearer ${apiKey}` }
      : { 'x-api-key': apiKey };
  }
  return route.allowKeyless ? {} : undefined;
}

function legacyProxyState(env) {
  return {
    openai: {
      upstreamUrl: (env.OPENAI_UPSTREAM_URL ?? 'https://api.openai.com').replace(/\/+$/, ''),
      apiKey: env.OPENAI_API_KEY ?? '',
      allowKeyless: env.OPENAI_PROXY_ALLOW_KEYLESS === 'true',
      modelOverride: env.OPENAI_MODEL_OVERRIDE ?? '',
    },
    anthropic: {
      upstreamUrl: (env.ANTHROPIC_UPSTREAM_URL ?? 'https://api.anthropic.com').replace(/\/+$/, ''),
      apiKey: env.ANTHROPIC_API_KEY ?? '',
      allowKeyless: env.ANTHROPIC_PROXY_ALLOW_KEYLESS === 'true',
    },
  };
}

export function createGatewayServer(config = {}) {
  const env = config.env ?? process.env;
  const routes = config.routes === undefined
    ? parseGatewayRoutes(env.LLM_GATEWAY_ROUTES_JSON, env)
    : normalizeGatewayRoutes(config.routes, env);
  const legacy = legacyProxyState(env);

  return http.createServer(async (req, res) => {
    const urlPath = req.url ?? '/';

    if (urlPath === '/healthz') {
      const openaiLive = Boolean(legacy.openai.apiKey || legacy.openai.allowKeyless);
      const anthropicLive = Boolean(legacy.anthropic.apiKey || legacy.anthropic.allowKeyless);
      sendJson(res, 200, {
        status: 'ok',
        service: 'aidevos-open-llm-gateway',
        mode: openaiLive || anthropicLive || Object.keys(routes).length > 0
          ? 'live-proxy'
          : 'offline-demo',
        providers: {
          openai: openaiLive,
          anthropic: anthropicLive,
        },
        routes: Object.entries(routes).map(([routeId, route]) => ({
          id: routeId,
          protocol: route.protocol,
        })),
      });
      return;
    }

    if (urlPath.startsWith('/routes/')) {
      const namedRequest = parseNamedRouteRequest(urlPath);
      const route = namedRequest && Object.hasOwn(routes, namedRequest.routeId)
        ? routes[namedRequest.routeId]
        : undefined;
      if (!namedRequest || !route) {
        sendJson(res, 404, { error: 'unknown_gateway_route' });
        return;
      }

      const authHeaders = resolveRouteAuthHeaders(route, env);
      if (!authHeaders) {
        sendJson(res, 502, { error: 'upstream_auth_not_configured' });
        return;
      }

      await proxyUpstream(req, res, route.upstreamUrl, authHeaders, {
        urlPath: namedRequest.upstreamPath,
        modelOverride: route.modelOverride,
      });
      return;
    }

    const openaiLive = Boolean(legacy.openai.apiKey || legacy.openai.allowKeyless);
    const anthropicLive = Boolean(legacy.anthropic.apiKey || legacy.anthropic.allowKeyless);

    if (anthropicLive && urlPath.startsWith('/v1/messages')) {
      const headers = {
        'anthropic-version': req.headers['anthropic-version'] ?? '2023-06-01',
      };
      if (legacy.anthropic.apiKey) {
        headers['x-api-key'] = legacy.anthropic.apiKey;
      }
      await proxyUpstream(req, res, legacy.anthropic.upstreamUrl, headers);
      return;
    }

    if (openaiLive && urlPath.startsWith('/v1/')) {
      const headers = {};
      if (legacy.openai.apiKey) {
        headers.authorization = `Bearer ${legacy.openai.apiKey}`;
      }
      await proxyUpstream(req, res, legacy.openai.upstreamUrl, headers, {
        modelOverride: legacy.openai.modelOverride,
      });
      return;
    }

    if (
      req.method === 'POST' &&
      (urlPath === '/v1/chat/completions' ||
        urlPath === '/v1/messages' ||
        urlPath === '/v1/responses')
    ) {
      await collectBody(req);
      sendJson(res, 200, {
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
      });
      return;
    }

    sendJson(res, 404, { error: 'not_found' });
  });
}

const entryPath = process.argv[1];
const isStandaloneEntrypoint =
  entryPath !== undefined && import.meta.url === pathToFileURL(entryPath).href;

if (isStandaloneEntrypoint) {
  const port = Number(process.env.DEMO_GATEWAY_PORT ?? 4199);
  const server = createGatewayServer({ env: process.env });
  server.listen(port, '0.0.0.0', () => {
    const address = server.address();
    const boundPort = address && typeof address === 'object' ? address.port : port;
    const mode = process.env.OPENAI_API_KEY ||
      process.env.OPENAI_PROXY_ALLOW_KEYLESS === 'true' ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.ANTHROPIC_PROXY_ALLOW_KEYLESS === 'true' ||
      process.env.LLM_GATEWAY_ROUTES_JSON
      ? 'live-proxy'
      : 'offline-demo';
    console.log(`[llm-gateway] listening on 0.0.0.0:${boundPort} (mode=${mode})`);
  });
}
