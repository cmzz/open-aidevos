import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Boxes,
  Bug,
  CheckCircle2,
  Eye,
  FileText,
  GitBranch,
  Layers,
  MessageSquare,
  Plus,
  Rocket,
  Search,
  Upload,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { useWorkspace } from '../../lib/workspace';

interface ProductItem {
  id: string;
  orgId: string;
  slug: string;
  name: string;
  businessLine: string;
  archived: boolean;
  memberCount?: number;
}

interface ProductMember {
  projectId: string;
  repoRole: string;
  contractPaths: string[];
}

interface ProductEdge {
  upstreamProjectId: string;
  downstreamProjectId: string;
  contractKind: string;
}

interface ProductTopology {
  product: ProductItem;
  members: ProductMember[];
  edges: ProductEdge[];
  waves: string[][];
}

interface RequirementSummary {
  id: string;
  productId: string;
  slug: string;
  status: string;
  latestVersionLabel: string | null;
  latestSnapshotId: string | null;
  confirmedSnapshotId: string | null;
  module: string;
  notes: string;
}

interface RequirementDetail {
  requirement: RequirementSummary;
  snapshots: Array<{
    id: string;
    versionLabel: string;
    snapshotSha: string;
    entryPrdPath: string;
    entryDemoPath: string;
    changeSummary: string;
    createdAt: string;
  }>;
  confirmations: Array<{ id: string; actorUserId: string; createdAt: string }>;
  comments: Array<{
    id: string;
    sectionTitle: string | null;
    body: string;
    resolved: boolean;
    createdAt: string;
  }>;
  defects: Array<{
    id: string;
    title: string;
    description: string;
    priority: string;
    status: string;
  }>;
  latestPrdMarkdown: string;
  latestSections: Array<{ anchor: string; title: string; level: number }>;
}

const MAX_PROTO_STORAGE_KEYS = 100;
const MAX_PROTO_STORAGE_BYTES = 1024 * 1024;

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function ProductsPage(): React.ReactElement {
  const { isZh } = useI18n();
  const { projects } = useWorkspace();
  const navigate = useNavigate();

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [topology, setTopology] = useState<ProductTopology | null>(null);
  const [requirements, setRequirements] = useState<RequirementSummary[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [reqDetail, setReqDetail] = useState<RequirementDetail | null>(null);
  const [activeTab, setActiveTab] = useState<'requirements' | 'topology'>('requirements');
  const [detailTab, setDetailTab] = useState<'prd' | 'demo' | 'comments' | 'defects'>('prd');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Create Product form
  const [showNewProduct, setShowNewProduct] = useState(false);
  const [newProdSlug, setNewProdSlug] = useState('');
  const [newProdName, setNewProdName] = useState('');
  const [newProdLine, setNewProdLine] = useState('');

  // Attach Repo form
  const [attachProjectId, setAttachProjectId] = useState('');
  const [attachRole, setAttachRole] = useState('backend');

  // Upload Package form
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadSlug, setUploadSlug] = useState('');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadVersion, setUploadVersion] = useState('v1.0');
  const [uploadPrd, setUploadPrd] = useState('# Overview\nDescribe product intent and acceptance criteria.\n\n## Scope\n- Multi-repo deliverable');
  const [uploadDemo, setUploadDemo] = useState('');

  // Quick comment & defect inputs
  const [commentBody, setCommentBody] = useState('');
  const [defectTitle, setDefectTitle] = useState('');
  const [defectDesc, setDefectDesc] = useState('');

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const protoStoreRef = useRef<Map<string, Record<string, string>>>(new Map());

  // Secure postMessage handler for opaque-origin sandboxed HTML Demo iframe
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        !iframeRef.current ||
        event.source !== iframeRef.current.contentWindow ||
        event.origin !== 'null'
      ) {
        return;
      }
      const data = event.data as
        | { type?: string; snapshotId?: string; op?: string; key?: string; value?: string }
        | undefined;
      if (!data || data.type !== 'aidevos-proto-storage' || typeof data.snapshotId !== 'string') {
        return;
      }
      const nsKey = `proto:${data.snapshotId}`;
      const bucket = protoStoreRef.current.get(nsKey) ?? {};
      if (data.op === 'set' && typeof data.key === 'string' && typeof data.value === 'string') {
        const next = { ...bucket, [data.key]: data.value };
        const keys = Object.keys(next);
        const bytes = new Blob([JSON.stringify(next)]).size;
        if (keys.length <= MAX_PROTO_STORAGE_KEYS && bytes <= MAX_PROTO_STORAGE_BYTES) {
          protoStoreRef.current.set(nsKey, next);
        }
      } else if (data.op === 'remove' && typeof data.key === 'string') {
        delete bucket[data.key];
        protoStoreRef.current.set(nsKey, bucket);
      } else if (data.op === 'clear') {
        protoStoreRef.current.set(nsKey, {});
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  async function refreshProducts() {
    try {
      const data = await apiJson<{ products: ProductItem[] }>('/api/v1/products');
      setProducts(data.products);
      if (!selectedProductId && data.products.length > 0) {
        setSelectedProductId(data.products[0]!.id);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load products');
    }
  }

  async function refreshProductDetail(productId: string) {
    try {
      const [topo, reqs] = await Promise.all([
        apiJson<ProductTopology>(`/api/v1/products/${productId}`),
        apiJson<{ requirements: RequirementSummary[] }>(
          `/api/v1/requirements?productId=${encodeURIComponent(productId)}&q=${encodeURIComponent(searchQuery)}`,
        ),
      ]);
      setTopology(topo);
      setRequirements(reqs.requirements);
      if (reqs.requirements.length > 0 && !reqs.requirements.some((r) => r.slug === selectedSlug)) {
        setSelectedSlug(reqs.requirements[0]!.slug);
      } else if (reqs.requirements.length === 0) {
        setSelectedSlug(null);
        setReqDetail(null);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load product details');
    }
  }

  async function refreshRequirementDetail(slug: string) {
    try {
      const detail = await apiJson<RequirementDetail>(`/api/v1/requirements/${encodeURIComponent(slug)}`);
      setReqDetail(detail);
      setPreviewUrl(null);
      const latestSnap = detail.snapshots[0];
      if (latestSnap?.entryDemoPath) {
        try {
          const prev = await apiJson<{ previewUrl: string }>(
            `/api/v1/requirements/${encodeURIComponent(slug)}/snapshots/${latestSnap.id}/preview-token`,
            { method: 'POST', body: '{}' },
          );
          setPreviewUrl(prev.previewUrl);
        } catch {
          setPreviewUrl(null);
        }
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load requirement');
    }
  }

  useEffect(() => {
    void refreshProducts();
  }, []);

  useEffect(() => {
    if (selectedProductId) {
      void refreshProductDetail(selectedProductId);
    }
  }, [selectedProductId, searchQuery]);

  useEffect(() => {
    if (selectedSlug) {
      void refreshRequirementDetail(selectedSlug);
    }
  }, [selectedSlug]);

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    try {
      const res = await apiJson<{ product?: ProductItem } & Partial<ProductItem>>('/api/v1/products', {
        method: 'POST',
        body: JSON.stringify({
          slug: newProdSlug.trim().toLowerCase(),
          name: newProdName.trim(),
          businessLine: newProdLine.trim(),
        }),
      });
      const created = res.product ?? (res as ProductItem);
      setShowNewProduct(false);
      setNewProdSlug('');
      setNewProdName('');
      setNewProdLine('');
      await refreshProducts();
      setSelectedProductId(created.id);
      setStatusMessage(isZh ? `已创建产品 ${created.name}` : `Created product ${created.name}`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to create product');
    }
  }

  async function handleAttachRepo(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId || !attachProjectId) return;
    setErrorMessage(null);
    try {
      await apiJson(`/api/v1/products/${selectedProductId}/projects/${attachProjectId}`, {
        method: 'PUT',
        body: JSON.stringify({ repoRole: attachRole, contractPaths: [] }),
      });
      await refreshProductDetail(selectedProductId);
      setStatusMessage(isZh ? '已关联仓库至产品拓扑' : 'Attached repository to product topology');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to attach repo');
    }
  }

  async function handleUploadPackage(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId) return;
    setErrorMessage(null);
    try {
      const files: Array<{ path: string; kind: string; contentUtf8: string }> = [
        { path: 'docs/prd.md', kind: 'prd', contentUtf8: uploadPrd },
      ];
      if (uploadDemo.trim()) {
        files.push({ path: 'demo/index.html', kind: 'demo_html', contentUtf8: uploadDemo });
      }
      await apiJson('/api/v1/packages/upload', {
        method: 'POST',
        body: JSON.stringify({
          productId: selectedProductId,
          slug: uploadSlug.trim().toLowerCase(),
          title: uploadTitle.trim(),
          versionLabel: uploadVersion.trim(),
          requestId: `web-${Date.now()}`,
          entryPrdPath: 'docs/prd.md',
          entryDemoPath: uploadDemo.trim() ? 'demo/index.html' : undefined,
          source: 'web',
          files,
        }),
      });
      setShowUploadModal(false);
      await refreshProductDetail(selectedProductId);
      setSelectedSlug(uploadSlug.trim().toLowerCase());
      setStatusMessage(isZh ? '需求包快照已发布' : 'Requirement package snapshot published');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to upload package');
    }
  }

  async function handleConfirmLatest() {
    if (!reqDetail || !reqDetail.snapshots[0]) return;
    setErrorMessage(null);
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/snapshots/${reqDetail.snapshots[0].id}/confirm`,
        { method: 'POST', body: '{}' },
      );
      await refreshRequirementDetail(reqDetail.requirement.slug);
      if (selectedProductId) await refreshProductDetail(selectedProductId);
      setStatusMessage(isZh ? '已签字确认当前不可变快照' : 'Snapshot confirmed');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to confirm snapshot');
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!reqDetail || !reqDetail.snapshots[0] || !commentBody.trim()) return;
    try {
      await apiJson(`/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/comments`, {
        method: 'POST',
        body: JSON.stringify({
          targetKind: 'snapshot_section',
          snapshotId: reqDetail.snapshots[0].id,
          sectionTitle: reqDetail.latestSections[0]?.title ?? 'Overview',
          body: commentBody.trim(),
        }),
      });
      setCommentBody('');
      await refreshRequirementDetail(reqDetail.requirement.slug);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to post comment');
    }
  }

  async function handleAddDefect(e: React.FormEvent) {
    e.preventDefault();
    if (!reqDetail || !defectTitle.trim()) return;
    try {
      await apiJson(`/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/defects`, {
        method: 'POST',
        body: JSON.stringify({
          title: defectTitle.trim(),
          description: defectDesc.trim(),
          priority: 'P1',
        }),
      });
      setDefectTitle('');
      setDefectDesc('');
      await refreshRequirementDetail(reqDetail.requirement.slug);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to report defect');
    }
  }

  async function handleCreateDeliveryPlan() {
    if (!selectedProductId || !reqDetail || !reqDetail.snapshots[0]) return;
    setErrorMessage(null);
    try {
      await apiJson('/api/v1/delivery-plans', {
        method: 'POST',
        body: JSON.stringify({
          productId: selectedProductId,
          requirementId: reqDetail.requirement.id,
          snapshotId: reqDetail.snapshots[0].id,
          unlockMode: 'on_pr_merged',
        }),
      });
      setStatusMessage(isZh ? '已生成跨仓 Delivery Plan' : 'Cross-repo Delivery Plan created');
      navigate('/plans');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to create delivery plan');
    }
  }

  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const latestSnapshot = reqDetail?.snapshots[0] ?? null;
  const isConfirmed =
    reqDetail !== null &&
    reqDetail.requirement.confirmedSnapshotId !== null &&
    reqDetail.requirement.confirmedSnapshotId === reqDetail.requirement.latestSnapshotId;

  return (
    <div className="mx-auto max-w-[1400px] space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
            {isZh ? '产品与需求交付中心' : 'Products & Requirements'}
          </h1>
          <p className="mt-1 text-[13px] text-[var(--text-muted)]">
            {isZh
              ? '组织级多系统/多仓库拓扑、不可变产品需求包（PRD + HTML 原型）、章节评审与跨仓交付编排。'
              : 'Org-scoped multi-repo product topology, immutable PRD + HTML Demo snapshots, section reviews, and cross-repo delivery plans.'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowNewProduct((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
          >
            <Plus className="h-3.5 w-3.5" />
            {isZh ? '新建产品' : 'New Product'}
          </button>
          {selectedProductId && (
            <button
              type="button"
              onClick={() => setShowUploadModal((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[13px] font-medium text-white hover:opacity-90"
            >
              <Upload className="h-3.5 w-3.5" />
              {isZh ? '上传需求包' : 'Upload Package'}
            </button>
          )}
        </div>
      </div>

      {statusMessage && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[13px] text-emerald-600 dark:text-emerald-300">
          {statusMessage}
        </div>
      )}
      {errorMessage && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-600 dark:text-red-300">
          {errorMessage}
        </div>
      )}

      {showNewProduct && (
        <form
          onSubmit={handleCreateProduct}
          className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 md:grid-cols-4"
        >
          <input
            required
            placeholder="slug (e.g. checkout-suite)"
            value={newProdSlug}
            onChange={(e) => setNewProdSlug(e.target.value)}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
          />
          <input
            required
            placeholder={isZh ? '产品名称' : 'Product Name'}
            value={newProdName}
            onChange={(e) => setNewProdName(e.target.value)}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
          />
          <input
            placeholder={isZh ? '业务线（可选）' : 'Business Line (optional)'}
            value={newProdLine}
            onChange={(e) => setNewProdLine(e.target.value)}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
          />
          <button
            type="submit"
            className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[13px] font-medium text-white"
          >
            {isZh ? '保存产品' : 'Create'}
          </button>
        </form>
      )}

      {showUploadModal && (
        <form
          onSubmit={handleUploadPackage}
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4"
        >
          <div className="text-[14px] font-semibold text-[var(--text-primary)]">
            {isZh ? '上传不可变产品需求包（PRD + 可选交互 HTML 原型）' : 'Upload Immutable Product Package'}
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <input
              required
              placeholder="slug (e.g. checkout-v1-6)"
              value={uploadSlug}
              onChange={(e) => setUploadSlug(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
            />
            <input
              required
              placeholder={isZh ? '需求标题' : 'Requirement Title'}
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
            />
            <input
              required
              placeholder="v1.6"
              value={uploadVersion}
              onChange={(e) => setUploadVersion(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
            />
          </div>
          <textarea
            rows={4}
            value={uploadPrd}
            onChange={(e) => setUploadPrd(e.target.value)}
            placeholder="PRD Markdown..."
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 font-mono text-[12px]"
          />
          <textarea
            rows={3}
            value={uploadDemo}
            onChange={(e) => setUploadDemo(e.target.value)}
            placeholder={isZh ? '可选：交互 HTML 原型源码' : 'Optional: Interactive HTML Demo source'}
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 font-mono text-[12px]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowUploadModal(false)}
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[13px]"
            >
              {isZh ? '取消' : 'Cancel'}
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[13px] font-medium text-white"
            >
              {isZh ? '发布快照' : 'Publish Snapshot'}
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Products Catalog */}
        <div className="space-y-3 lg:col-span-3">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3">
            <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
              <Boxes className="h-3.5 w-3.5" />
              {isZh ? `产品目录 (${products.length})` : `Products (${products.length})`}
            </div>
            {products.length === 0 ? (
              <p className="py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                {isZh ? '暂无产品，点击右上角「新建产品」开始。' : 'No products yet. Create one to get started.'}
              </p>
            ) : (
              <div className="space-y-1">
                {products.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setSelectedProductId(p.id)}
                    className={`w-full rounded-lg px-3 py-2 text-left transition ${
                      selectedProductId === p.id
                        ? 'bg-[var(--surface-hover)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-medium">{p.name}</span>
                      <span className="rounded bg-[var(--surface-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                        {p.memberCount ?? 0} repos
                      </span>
                    </div>
                    <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                      {p.slug} {p.businessLine ? `· ${p.businessLine}` : ''}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: Product Workspace */}
        <div className="space-y-4 lg:col-span-9">
          {topology ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 py-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold text-[var(--text-primary)]">
                      {topology.product.name}
                    </span>
                    <span className="rounded bg-[var(--surface-canvas)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                      {topology.product.slug}
                    </span>
                  </div>
                  <div className="mt-1 text-[12px] text-[var(--text-muted)]">
                    {isZh
                      ? `${topology.members.length} 个关联代码仓 · ${topology.waves.length} 个拓扑波次`
                      : `${topology.members.length} linked repos · ${topology.waves.length} topological waves`}
                  </div>
                </div>
                <div className="flex items-center gap-1 rounded-lg bg-[var(--surface-canvas)] p-1">
                  <button
                    type="button"
                    onClick={() => setActiveTab('requirements')}
                    className={`rounded-md px-3 py-1 text-[12.5px] font-medium ${
                      activeTab === 'requirements'
                        ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {isZh ? `需求交付包 (${requirements.length})` : `Requirements (${requirements.length})`}
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('topology')}
                    className={`rounded-md px-3 py-1 text-[12.5px] font-medium ${
                      activeTab === 'topology'
                        ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    {isZh ? '多仓拓扑与波次' : 'Multi-Repo Topology'}
                  </button>
                </div>
              </div>

              {activeTab === 'topology' ? (
                <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      {isZh ? '拓扑波次视图（Kahn 无环校验）' : 'Topological Waves (Kahn Acyclic DAG)'}
                    </div>
                    <form onSubmit={handleAttachRepo} className="flex flex-wrap items-center gap-2">
                      <select
                        value={attachProjectId}
                        onChange={(e) => setAttachProjectId(e.target.value)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 text-[12.5px]"
                      >
                        <option value="">{isZh ? '选择仓库...' : 'Select repo...'}</option>
                        {projects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.forgeRepoId}
                          </option>
                        ))}
                      </select>
                      <select
                        value={attachRole}
                        onChange={(e) => setAttachRole(e.target.value)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 text-[12.5px]"
                      >
                        <option value="api-contract">api-contract</option>
                        <option value="backend">backend</option>
                        <option value="frontend">frontend</option>
                        <option value="shared-lib">shared-lib</option>
                        <option value="infra">infra</option>
                        <option value="monorepo">monorepo</option>
                      </select>
                      <button
                        type="submit"
                        className="rounded-lg bg-[var(--accent-primary)] px-3 py-1 text-[12.5px] font-medium text-white"
                      >
                        {isZh ? '关联仓库' : 'Attach Repo'}
                      </button>
                    </form>
                  </div>

                  {topology.waves.length === 0 ? (
                    <p className="py-6 text-center text-[13px] text-[var(--text-muted)]">
                      {isZh ? '尚未关联仓库，请从上方下拉框添加系统成员仓。' : 'No repositories attached yet.'}
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      {topology.waves.map((wave, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3"
                        >
                          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                            <Layers className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                            Wave {idx + 1}
                          </div>
                          <div className="space-y-2">
                            {wave.map((pid) => {
                              const member = topology.members.find((m) => m.projectId === pid);
                              const proj = projectMap.get(pid);
                              return (
                                <div
                                  key={pid}
                                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate font-mono text-[12px] text-[var(--text-primary)]">
                                      {proj?.forgeRepoId ?? pid.slice(0, 8)}
                                    </span>
                                    <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-600 dark:text-blue-300">
                                      {member?.repoRole ?? 'repo'}
                                    </span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                  {/* Requirements list */}
                  <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 xl:col-span-4">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
                      <input
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={isZh ? '搜索需求...' : 'Search requirements...'}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] py-1.5 pl-8 pr-3 text-[12.5px]"
                      />
                    </div>
                    {requirements.length === 0 ? (
                      <p className="py-8 text-center text-[12.5px] text-[var(--text-muted)]">
                        {isZh ? '暂无需求包，点击「上传需求包」发布首个版本。' : 'No requirement packages yet.'}
                      </p>
                    ) : (
                      <div className="space-y-1.5">
                        {requirements.map((r) => {
                          const confirmed =
                            r.confirmedSnapshotId !== null &&
                            r.confirmedSnapshotId === r.latestSnapshotId;
                          return (
                            <button
                              key={r.id}
                              type="button"
                              onClick={() => setSelectedSlug(r.slug)}
                              className={`w-full rounded-lg border p-2.5 text-left transition ${
                                selectedSlug === r.slug
                                  ? 'border-[var(--accent-primary)] bg-[var(--surface-hover)]'
                                  : 'border-[var(--border-subtle)] hover:bg-[var(--surface-hover)]'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                                  {r.notes || r.slug}
                                </span>
                                <span className="rounded bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                                  {r.latestVersionLabel ?? 'draft'}
                                </span>
                              </div>
                              <div className="mt-1 flex items-center justify-between text-[11px]">
                                <span className="font-mono text-[var(--text-muted)]">{r.slug}</span>
                                <span
                                  className={
                                    confirmed
                                      ? 'font-medium text-emerald-600 dark:text-emerald-400'
                                      : 'text-amber-600 dark:text-amber-400'
                                  }
                                >
                                  {confirmed
                                    ? isZh
                                      ? '已签字确认'
                                      : 'Confirmed'
                                    : isZh
                                      ? '待确认'
                                      : 'Pending Review'}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* Requirement Detail Workbench */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4 xl:col-span-8">
                    {reqDetail ? (
                      <div className="space-y-4">
                        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                {reqDetail.requirement.notes || reqDetail.requirement.slug}
                              </h2>
                              <span className="rounded bg-[var(--surface-canvas)] px-2 py-0.5 font-mono text-[11px]">
                                {latestSnapshot?.versionLabel ?? 'v1'}
                              </span>
                            </div>
                            {latestSnapshot && (
                              <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
                                SNAPSHOT_SHA: {latestSnapshot.snapshotSha.slice(0, 16)}…
                              </div>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {!isConfirmed ? (
                              <button
                                type="button"
                                onClick={handleConfirmLatest}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-[12.5px] font-medium text-emerald-600 dark:text-emerald-300"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                {isZh ? '签字确认快照' : 'Confirm Snapshot'}
                              </button>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/10 px-2.5 py-1 text-[12px] font-medium text-emerald-600 dark:text-emerald-300">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                {isZh ? '已锁定签字' : 'Signed Off'}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={handleCreateDeliveryPlan}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[12.5px] font-medium text-white"
                            >
                              <Rocket className="h-3.5 w-3.5" />
                              {isZh ? '派发跨仓计划' : 'Create Delivery Plan'}
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] pb-2 text-[12.5px]">
                          <button
                            type="button"
                            onClick={() => setDetailTab('prd')}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${
                              detailTab === 'prd' ? 'bg-[var(--surface-hover)] font-medium' : 'text-[var(--text-muted)]'
                            }`}
                          >
                            <FileText className="h-3.5 w-3.5" /> PRD
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailTab('demo')}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${
                              detailTab === 'demo' ? 'bg-[var(--surface-hover)] font-medium' : 'text-[var(--text-muted)]'
                            }`}
                          >
                            <Eye className="h-3.5 w-3.5" /> {isZh ? '隔离原型预览' : 'HTML Demo'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailTab('comments')}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${
                              detailTab === 'comments' ? 'bg-[var(--surface-hover)] font-medium' : 'text-[var(--text-muted)]'
                            }`}
                          >
                            <MessageSquare className="h-3.5 w-3.5" /> {isZh ? `评审 (${reqDetail.comments.length})` : `Reviews (${reqDetail.comments.length})`}
                          </button>
                          <button
                            type="button"
                            onClick={() => setDetailTab('defects')}
                            className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${
                              detailTab === 'defects' ? 'bg-[var(--surface-hover)] font-medium' : 'text-[var(--text-muted)]'
                            }`}
                          >
                            <Bug className="h-3.5 w-3.5" /> {isZh ? `缺陷 (${reqDetail.defects.length})` : `Defects (${reqDetail.defects.length})`}
                          </button>
                        </div>

                        {detailTab === 'prd' && (
                          <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--surface-canvas)] p-4 font-sans text-[13.5px] leading-relaxed text-[var(--text-primary)]">
                            {reqDetail.latestPrdMarkdown || (isZh ? '暂无 PRD 内容' : 'No PRD content')}
                          </pre>
                        )}

                        {detailTab === 'demo' && (
                          <div>
                            {previewUrl ? (
                              <iframe
                                ref={iframeRef}
                                title="Isolated HTML Demo Preview"
                                sandbox="allow-scripts allow-forms"
                                referrerPolicy="no-referrer"
                                src={previewUrl}
                                className="h-[420px] w-full rounded-lg border border-[var(--border-subtle)] bg-white"
                              />
                            ) : (
                              <p className="py-12 text-center text-[13px] text-[var(--text-muted)]">
                                {isZh ? '当前快照未包含 HTML 原型，或隔离预览域未配置。' : 'No HTML Demo in this snapshot or preview gateway not configured.'}
                              </p>
                            )}
                          </div>
                        )}

                        {detailTab === 'comments' && (
                          <div className="space-y-3">
                            <form onSubmit={handleAddComment} className="flex gap-2">
                              <input
                                value={commentBody}
                                onChange={(e) => setCommentBody(e.target.value)}
                                placeholder={isZh ? '输入章节评审意见（可用【采纳】标记最终结论）...' : 'Add section review comment...'}
                                className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
                              />
                              <button
                                type="submit"
                                className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[12.5px] font-medium text-white"
                              >
                                {isZh ? '发表' : 'Post'}
                              </button>
                            </form>
                            <div className="space-y-2">
                              {reqDetail.comments.map((c) => (
                                <div
                                  key={c.id}
                                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 text-[13px]"
                                >
                                  <div className="mb-1 text-[11px] font-medium text-[var(--text-muted)]">
                                    § {c.sectionTitle ?? 'General'}
                                  </div>
                                  <div className="text-[var(--text-primary)]">{c.body}</div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {detailTab === 'defects' && (
                          <div className="space-y-3">
                            <form onSubmit={handleAddDefect} className="grid grid-cols-1 gap-2 md:grid-cols-3">
                              <input
                                value={defectTitle}
                                onChange={(e) => setDefectTitle(e.target.value)}
                                placeholder={isZh ? '缺陷标题' : 'Defect title'}
                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
                              />
                              <input
                                value={defectDesc}
                                onChange={(e) => setDefectDesc(e.target.value)}
                                placeholder={isZh ? '复现步骤与期望' : 'Repro steps'}
                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
                              />
                              <button
                                type="submit"
                                className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[12.5px] font-medium text-white"
                              >
                                {isZh ? '登记缺陷' : 'Log Defect'}
                              </button>
                            </form>
                            <div className="space-y-2">
                              {reqDetail.defects.map((d) => (
                                <div
                                  key={d.id}
                                  className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 text-[13px]"
                                >
                                  <div>
                                    <div className="font-medium text-[var(--text-primary)]">{d.title}</div>
                                    <div className="text-[12px] text-[var(--text-muted)]">{d.description}</div>
                                  </div>
                                  <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-300">
                                    {d.priority} · {d.status}
                                  </span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="flex flex-col items-center justify-center py-16 text-[13px] text-[var(--text-muted)]">
                        <GitBranch className="mb-2 h-6 w-6 opacity-50" />
                        {isZh ? '从左侧选择一条需求包以查看 PRD、隔离原型与评审记录' : 'Select a requirement package to inspect PRD, HTML demo, and reviews.'}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] py-16 text-center text-[13px] text-[var(--text-muted)]">
              {isZh ? '请先在左侧选择或创建一个产品（Logical System）' : 'Select or create a Product on the left.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
