import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Monitor,
  RefreshCw,
  Smartphone,
  Tablet,
} from 'lucide-react';

interface PreviewTokenPayload {
  token: string;
  previewBaseUrl: string;
  demoFiles: string[];
  expiresAt: string;
}

interface SnapshotSummary {
  id: string;
  versionLabel: string;
  entryDemoPath: string | null;
}

interface RequirementBrief {
  slug: string;
  title: string;
  currentSnapshotId: string | null;
}

const MAX_PROTO_KEYS = 100;
const MAX_PROTO_BYTES = 1024 * 1024;

export function PrototypeHostPage(): React.ReactElement {
  const [searchParams, setSearchParams] = useSearchParams();
  const slug = searchParams.get('slug') ?? '';
  const requestedSnapshotId = searchParams.get('snapshotId') ?? '';
  const requestedDemo = searchParams.get('demo') ?? '';

  const [requirement, setRequirement] = useState<RequirementBrief | null>(null);
  const [snapshot, setSnapshot] = useState<SnapshotSummary | null>(null);
  const [preview, setPreview] = useState<PreviewTokenPayload | null>(null);
  const [activeDemo, setActiveDemo] = useState<string>(requestedDemo);
  const [viewport, setViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (!slug) {
      setError('缺少 slug 参数，无法加载交互原型。');
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const detailRes = await fetch(`/api/v1/requirements/${encodeURIComponent(slug)}`, {
          credentials: 'include',
        });
        const detail = await detailRes.json().catch(() => ({}));
        if (!detailRes.ok) {
          throw new Error(detail.error || `Failed to load requirement (${detailRes.status})`);
        }
        const reqData = detail.requirement as RequirementBrief;
        const snapshots = (detail.snapshots ?? []) as SnapshotSummary[];
        const targetSnap =
          snapshots.find((s) => s.id === requestedSnapshotId) ??
          snapshots.find((s) => s.id === reqData.currentSnapshotId) ??
          snapshots[0] ??
          null;
        if (!targetSnap) {
          throw new Error('该需求暂无可预览的快照。');
        }
        const tokenRes = await fetch(
          `/api/v1/requirements/${encodeURIComponent(slug)}/snapshots/${encodeURIComponent(targetSnap.id)}/preview-token`,
          { method: 'POST', credentials: 'include' },
        );
        const tokenData = (await tokenRes.json().catch(() => ({}))) as PreviewTokenPayload & {
          error?: string;
        };
        if (!tokenRes.ok) {
          throw new Error(tokenData.error || `Preview token failed (${tokenRes.status})`);
        }
        if (cancelled) return;
        setRequirement(reqData);
        setSnapshot(targetSnap);
        setPreview(tokenData);
        const initialDemo =
          (requestedDemo && tokenData.demoFiles.includes(requestedDemo) ? requestedDemo : null) ??
          targetSnap.entryDemoPath ??
          tokenData.demoFiles[0] ??
          '';
        setActiveDemo(initialDemo);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug, requestedSnapshotId]);

  // Sandboxed iframe storage shim host listener (strictly bound to iframe contentWindow & opaque null origin)
  useEffect(() => {
    if (!snapshot) return;
    const prefix = `proto:${snapshot.id}:`;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow || event.origin !== 'null') return;
      const data = event.data as
        | { type?: string; key?: string; value?: string | null; requestId?: string }
        | null;
      if (!data || typeof data.type !== 'string') return;
      const target = iframeRef.current?.contentWindow;
      if (!target) return;

      const listKeys = (): string[] => {
        const keys: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const k = window.localStorage.key(i);
          if (k && k.startsWith(prefix)) keys.push(k);
        }
        return keys;
      };

      if (data.type === 'proto:storage:sync-request') {
        const snapshotMap: Record<string, string> = {};
        for (const fullKey of listKeys()) {
          const val = window.localStorage.getItem(fullKey);
          if (val !== null) snapshotMap[fullKey.slice(prefix.length)] = val;
        }
        target.postMessage({ type: 'proto:storage:sync', entries: snapshotMap }, '*');
        return;
      }

      if (data.type === 'proto:storage:set' && typeof data.key === 'string') {
        const fullKey = `${prefix}${data.key}`;
        const existingKeys = listKeys();
        if (!existingKeys.includes(fullKey) && existingKeys.length >= MAX_PROTO_KEYS) return;
        let totalBytes = 0;
        for (const k of existingKeys) {
          if (k !== fullKey) totalBytes += (window.localStorage.getItem(k) ?? '').length;
        }
        const nextVal = String(data.value ?? '');
        if (totalBytes + nextVal.length > MAX_PROTO_BYTES) return;
        window.localStorage.setItem(fullKey, nextVal);
      } else if (data.type === 'proto:storage:remove' && typeof data.key === 'string') {
        window.localStorage.removeItem(`${prefix}${data.key}`);
      } else if (data.type === 'proto:storage:clear') {
        for (const k of listKeys()) window.localStorage.removeItem(k);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [snapshot]);

  const demoSrc =
    preview && activeDemo
      ? `${preview.previewBaseUrl.replace(/\/+$/, '')}/${activeDemo.replace(/^\/+/, '')}?v=${reloadNonce}`
      : null;

  const viewportWidth =
    viewport === 'mobile' ? '390px' : viewport === 'tablet' ? '820px' : '100%';

  return (
    <div className="flex h-screen w-screen flex-col bg-[var(--surface-canvas)] text-[var(--text-primary)]">
      {/* Calm Carbon Topbar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--surface-card)] px-4">
        <div className="flex min-w-0 items-center gap-3">
          <Link
            to="/products"
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回工作台
          </Link>
          <div className="h-4 w-px bg-[var(--border-subtle)]" />
          <div className="min-w-0 truncate text-[13px] font-medium">
            {requirement ? requirement.title : slug || '原型预览'}
          </div>
          {snapshot ? (
            <span className="rounded bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
              {snapshot.versionLabel}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          {preview && preview.demoFiles.length > 1 ? (
            <select
              value={activeDemo}
              onChange={(e) => {
                const next = e.target.value;
                setActiveDemo(next);
                const params = new URLSearchParams(searchParams);
                params.set('demo', next);
                setSearchParams(params, { replace: true });
              }}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 font-mono text-[12px] text-[var(--text-primary)] outline-none"
            >
              {preview.demoFiles.map((file) => (
                <option key={file} value={file}>
                  {file}
                </option>
              ))}
            </select>
          ) : activeDemo ? (
            <span className="font-mono text-[11.5px] text-[var(--text-muted)]">{activeDemo}</span>
          ) : null}

          <div className="inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-0.5">
            {(
              [
                ['desktop', Monitor, '桌面'],
                ['tablet', Tablet, '平板'],
                ['mobile', Smartphone, '移动'],
              ] as const
            ).map(([key, Icon, label]) => (
              <button
                key={key}
                type="button"
                title={label}
                onClick={() => setViewport(key)}
                className={`rounded px-2 py-1 text-[11.5px] transition-colors ${
                  viewport === key
                    ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            title="刷新原型"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新
          </button>
        </div>
      </header>

      {/* Canvas */}
      <main className="flex flex-1 items-center justify-center overflow-auto bg-[var(--surface-canvas)] p-4">
        {loading ? (
          <div className="text-[13px] text-[var(--text-muted)]">正在加载隔离沙箱原型...</div>
        ) : error ? (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 px-4 py-3 text-[13px] text-rose-600 dark:text-rose-400">
            {error}
          </div>
        ) : demoSrc ? (
          <div
            className="h-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-white shadow-sm transition-all"
            style={{ width: viewportWidth, maxWidth: '100%' }}
          >
            <iframe
              ref={iframeRef}
              key={`${snapshot?.id}:${activeDemo}:${reloadNonce}`}
              src={demoSrc}
              title={`Prototype ${activeDemo}`}
              sandbox="allow-scripts allow-forms"
              className="h-full w-full border-0"
            />
          </div>
        ) : (
          <div className="text-[13px] text-[var(--text-muted)]">当前快照未包含 HTML 交互原型。</div>
        )}
      </main>
    </div>
  );
}
