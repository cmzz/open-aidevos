import { useState } from 'react';

type Screen = 'intake' | 'dispatch' | 'fleet' | 'cockpit';

const SAMPLE_SPECS = [
  {
    key: 'add-health-meta',
    repo: 'gitlab.corp.internal/platform/orders',
    forge: 'GitLab MR',
    size: 'S',
    ready: true,
    paths: ['src/routes/health.ts', 'tests/health.test.ts'],
  },
  {
    key: 'backfill-auth-unit-tests',
    repo: 'git.corp.internal/core/identity',
    forge: 'GitHub Enterprise PR',
    size: 'M',
    ready: true,
    paths: ['tests/oidc-guard.test.ts'],
  },
  {
    key: 'migrate-v3-sdk-client',
    repo: 'github.com/acme/sdk-node',
    forge: 'GitHub PR',
    size: 'L',
    ready: false,
    paths: ['src/client.ts', 'src/transport.ts'],
  },
];

export function App() {
  const [screen, setScreen] = useState<Screen>('intake');

  return (
    <div className="layout">
      <header className="header">
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>aidevos-open</h1>
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>
            Enterprise AI-Native Delivery Engine · Many OpenSpecs → Verified, SHA-Bound PRs/MRs
          </div>
        </div>
        <nav className="nav">
          <button className={screen === 'intake' ? 'active' : ''} onClick={() => setScreen('intake')}>
            1. Spec Intake
          </button>
          <button
            className={screen === 'dispatch' ? 'active' : ''}
            onClick={() => setScreen('dispatch')}
          >
            2. Batch Dispatch
          </button>
          <button className={screen === 'fleet' ? 'active' : ''} onClick={() => setScreen('fleet')}>
            3. Fleet Tower
          </button>
          <button
            className={screen === 'cockpit' ? 'active' : ''}
            onClick={() => setScreen('cockpit')}
          >
            4. PR Evidence Cockpit
          </button>
        </nav>
      </header>

      {screen === 'intake' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Spec Intake &amp; Pre-Flight Readiness</h2>
          <div className="grid">
            {SAMPLE_SPECS.map((spec) => (
              <div key={spec.key} className="card" style={{ marginBottom: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 8 }}>
                  <strong>{spec.key}</strong>
                  <span className={`badge ${spec.ready ? 'ok' : 'warn'}`}>
                    {spec.ready ? `READY · ${spec.size}` : 'NEEDS CRITERIA'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginBottom: 6 }}>
                  {spec.repo} ({spec.forge})
                </div>
                <div style={{ fontSize: 12 }}>Paths: {spec.paths.join(', ')}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {screen === 'dispatch' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Batch Dispatch &amp; SOP Templates</h2>
          <p style={{ color: 'var(--muted)', fontSize: 14 }}>
            Select multiple ready OpenSpecs, run blast-radius path overlap detection, and dispatch
            against versioned non-Turing-complete SOP templates.
          </p>
          <div className="grid">
            {[
              'standard-feature',
              'targeted-bugfix',
              'test-backfill',
              'mechanical-migration',
              'cross-model-hardening',
            ].map((tpl) => (
              <div key={tpl} className="card" style={{ marginBottom: 0 }}>
                <strong>{tpl}</strong>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 6 }}>
                  Agent (gateway-only) → Offline Verify (--network=none) → Human Gate → Exact-SHA PR
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {screen === 'fleet' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Fleet Run Control Tower (Exception-First)</h2>
          <p style={{ color: 'var(--muted)', fontSize: 14 }}>
            Monitor 10–50+ concurrent OpenSpec runs across GitHub, GitHub Enterprise, and GitLab.
            Healthy runs stay quiet; only approval gates, drift, or bounded loop exhaustion surface.
          </p>
          <div className="card" style={{ marginBottom: 0 }}>
            <span className="badge ok">AWAITING REVIEW</span>{' '}
            <strong>add-health-meta</strong> · gen=1 · Verified SHA{' '}
            <code>d4794ae9d93427642b2d69e91aa0e79d388d7869</code>
          </div>
        </section>
      )}

      {screen === 'cockpit' && (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>High-Trust PR Evidence Cockpit</h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <span className="badge ok">SHA-BOUND ATTESTATION VERIFIED</span>
            <span className="badge ok">OFFLINE VERIFY EXIT=0 (--network=none)</span>
            <span className="badge">ZERO PROTECTED TEST TAMPERING</span>
          </div>
          <pre className="diff">
            {`--- a/src/routes/health.ts
+++ b/src/routes/health.ts
@@ -1,3 +1,11 @@
+export function healthMetaHandler() {
+  return { status: 'ok', version: '0.1.0', uptimeSeconds: Math.floor(process.uptime()) };
+}`}
          </pre>
        </section>
      )}
    </div>
  );
}
