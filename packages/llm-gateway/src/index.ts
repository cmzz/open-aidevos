import type { LLMGatewayConfig } from '@aidevos-open/contracts';

const PUBLIC_MODEL_HOSTS = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
]);

export function validateEnterpriseGatewayConfig(config: LLMGatewayConfig): void {
  const parsed = new URL(config.endpoint);
  if (config.network === 'air_gapped' && PUBLIC_MODEL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Air-gapped gateway posture forbids public model endpoint "${parsed.hostname}"`,
    );
  }
}

export function buildGatewayRuntimeEnv(
  config: LLMGatewayConfig,
  modelAlias: string,
): Record<string, string> {
  validateEnterpriseGatewayConfig(config);
  const resolvedModel = config.models[modelAlias] ?? modelAlias;
  const env: Record<string, string> = {
    DO_NOT_TRACK: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    AIDEVOS_LLM_MODEL: resolvedModel,
  };

  if (config.protocol === 'anthropic-compatible') {
    env.ANTHROPIC_BASE_URL = config.endpoint;
    env.ANTHROPIC_MODEL = resolvedModel;
  } else {
    env.OPENAI_BASE_URL = config.endpoint;
    env.OPENAI_MODEL = resolvedModel;
  }

  if (config.caBundleMount) {
    env.NODE_EXTRA_CA_CERTS = config.caBundleMount;
    env.SSL_CERT_FILE = config.caBundleMount;
    env.REQUESTS_CA_BUNDLE = config.caBundleMount;
  }

  if (config.proxy) {
    env.HTTP_PROXY = config.proxy.url;
    env.HTTPS_PROXY = config.proxy.url;
    if (config.proxy.noProxy.length > 0) {
      env.NO_PROXY = config.proxy.noProxy.join(',');
    }
  }

  return env;
}
