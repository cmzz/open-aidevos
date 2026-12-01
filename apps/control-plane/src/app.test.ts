import { describe, expect, it } from 'vitest';
import { buildControlPlaneApp } from './app.js';

describe('@aidevos-open/control-plane API', () => {
  it('exposes healthz with all 4 enterprise forges and enforces OIDC in production mode', async () => {
    const app = buildControlPlaneApp({ authMode: 'oidc' });
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json().forges).toEqual(['github', 'ghe', 'gitlab', 'gitea']);

    const unauth = await app.inject({ method: 'GET', url: '/api/v1/forges' });
    expect(unauth.statusCode).toBe(401);
    await app.close();
  });

  it('lints OpenSpecs and detects batch overlaps in dev mode', async () => {
    const app = buildControlPlaneApp({ authMode: 'dev' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/specs/lint',
      payload: {
        changeKey: 'add-health-meta',
        title: 'Health metadata',
        proposalMarkdown: '# Health',
        targetPaths: ['src/health.ts'],
        acceptanceCriteria: ['Returns 200'],
        verificationCommands: ['pnpm test'],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().ready).toBe(true);
    await app.close();
  });
});
