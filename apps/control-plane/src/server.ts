import { buildControlPlaneApp } from './app.js';
import type { OidcBrowserConfig } from './app.js';
import type { OidcVerifierConfig } from './auth/oidc.js';

function loadOidcConfigFromEnv(): OidcVerifierConfig | undefined {
  const issuer = process.env.OIDC_ISSUER;
  const audience = process.env.OIDC_AUDIENCE;
  const verificationKey = process.env.OIDC_VERIFICATION_KEY;
  const jwksUri = process.env.OIDC_JWKS_URI;
  if (!issuer || !audience || (!verificationKey && !jwksUri)) return undefined;
  const alg = process.env.OIDC_ALGORITHM === 'HS256' ? 'HS256' : 'RS256';
  let groupRoleMap: OidcVerifierConfig['groupRoleMap'];
  if (process.env.OIDC_GROUP_ROLE_MAP) {
    try {
      groupRoleMap = JSON.parse(process.env.OIDC_GROUP_ROLE_MAP) as OidcVerifierConfig['groupRoleMap'];
    } catch {
      // ignore invalid JSON map
    }
  }
  return {
    issuer,
    audience,
    verificationKey,
    jwksUri,
    algorithm: alg,
    groupRoleMap,
  };
}

export function loadOidcBrowserConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): OidcBrowserConfig | undefined {
  const clientId = env.OIDC_CLIENT_ID;
  const redirectUri = env.OIDC_REDIRECT_URI;
  const authorizationEndpoint = env.OIDC_AUTHORIZATION_ENDPOINT;
  const tokenEndpoint = env.OIDC_TOKEN_ENDPOINT;
  if (!clientId || !redirectUri || !authorizationEndpoint || !tokenEndpoint) {
    return undefined;
  }
  const scopes = (env.OIDC_SCOPES ?? '')
    .split(/[,\s]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
  return {
    clientId,
    redirectUri,
    authorizationEndpoint,
    tokenEndpoint,
    clientSecret: env.OIDC_CLIENT_SECRET,
    scopes: scopes.length > 0 ? scopes : undefined,
    postLoginRedirectUrl: env.OIDC_POST_LOGIN_REDIRECT_URL,
  };
}

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 4100);
const oidcConfig = loadOidcConfigFromEnv();
const jiraWebhookSecret = process.env.JIRA_WEBHOOK_SECRET;
const linearWebhookSecret = process.env.LINEAR_WEBHOOK_SECRET;
const trackerWebhookSecrets =
  jiraWebhookSecret || linearWebhookSecret
    ? {
        jira: jiraWebhookSecret,
        linear: linearWebhookSecret,
      }
    : undefined;

if (process.env.AUTH_MODE === 'oidc' && !oidcConfig) {
  console.error('[control-plane] FATAL: AUTH_MODE=oidc requires OIDC_ISSUER, OIDC_AUDIENCE, and OIDC_JWKS_URI or OIDC_VERIFICATION_KEY');
  process.exit(1);
}

const app = buildControlPlaneApp({
  oidcConfig,
  oidcBrowserConfig: loadOidcBrowserConfigFromEnv(),
  workerAuthToken: process.env.WORKER_AUTH_TOKEN,
  trackerWebhookSecrets,
  logger: true,
});

// Periodic lease reaper to recover tasks from crashed workers without manual intervention
const reapIntervalMs = Number(process.env.LEASE_REAP_INTERVAL_MS ?? 30_000);
const reapTimer = setInterval(() => {
  void app.reapExpiredLeasesInternal().catch((error) => {
    app.log.error({ err: error }, 'Failed to reap expired leases');
  });
}, reapIntervalMs);
reapTimer.unref();

app.addHook('onClose', async () => {
  clearInterval(reapTimer);
});

await app.listen({ host, port });
console.log(`[control-plane] listening on http://${host}:${port}`);
