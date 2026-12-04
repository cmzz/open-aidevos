import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  BookOpen,
  Bot,
  Boxes,
  Bug,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  FileText,
  GitBranch,
  History,
  Layers,
  List,
  MessageSquare,
  Monitor,
  Pencil,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Smartphone,
  Tablet,
  Upload,
} from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import { useWorkspace } from '../../lib/workspace';
import { AiContextBoardView } from './AiContextBoardView';
import { AI_CONTEXT_TEMPLATE, parseAiContext } from './aiContextParser';
import { DefectsWorkbench, type DefectRecord } from './DefectsWorkbench';
import { DocumentDiffView } from './DocumentDiffView';
import { SkillGuidePanel } from './SkillGuidePanel';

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

interface SnapshotSummary {
  id: string;
  versionLabel: string;
  snapshotSha: string;
  entryPrdPath: string;
  entryDemoPath: string;
  changeSummary: string;
  changeReason: string;
  warnings: Array<Record<string, unknown>>;
  createdAt: string;
}

interface SectionComment {
  id: string;
  parentId: string | null;
  sectionAnchor: string | null;
  sectionTitle: string | null;
  quote: string;
  body: string;
  resolved: boolean;
  createdAt: string;
}

interface DemoAsset {
  path: string;
  name: string;
  kind: 'b_end' | 'c_end' | 'html';
  previewUrl: string | null;
}

interface RequirementDetail {
  requirement: RequirementSummary;
  activeSnapshot: SnapshotSummary | null;
  snapshots: SnapshotSummary[];
  confirmations: Array<{ id: string; actorUserId: string; createdAt: string }>;
  comments: SectionComment[];
  defects: DefectRecord[];
  documents: {
    prd: string;
    solution: string;
    aiContext: string;
  };
  demos: DemoAsset[];
  latestPrdMarkdown: string;
  latestSections: Array<{ anchor: string; title: string; level: number }>;
}

type DocKey = 'prd' | 'solution' | 'aiContext';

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
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [reqDetail, setReqDetail] = useState<RequirementDetail | null>(null);

  const [activeTab, setActiveTab] = useState<'requirements' | 'topology' | 'guide'>('requirements');
  const [detailTab, setDetailTab] = useState<'docs' | 'demo' | 'defects' | 'history'>('docs');
  const [docKey, setDocKey] = useState<DocKey>('prd');
  const [aiView, setAiView] = useState<'board' | 'source'>('board');
  const [rightRail, setRightRail] = useState<'outline' | 'reviews'>('reviews');
  const [commentFilter, setCommentFilter] = useState<'open' | 'resolved' | 'all'>('open');

  // Prototype viewer state
  const [selectedDemoPath, setSelectedDemoPath] = useState<string | null>(null);
  const [demoViewport, setDemoViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [demoReloadKey, setDemoReloadKey] = useState(0);

  // Version Diff state
  const [compareFromId, setCompareFromId] = useState<string>('');
  const [compareToId, setCompareToId] = useState<string>('');
  const [compareDocs, setCompareDocs] = useState<{ before: RequirementDetail['documents']; after: RequirementDetail['documents'] } | null>(null);
  const [diffDocKey, setDiffDocKey] = useState<DocKey>('prd');

  // Online Editor state
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState('');
  const [editVersion, setEditVersion] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editReason, setEditReason] = useState('');

  // Search & Feedback
  const [searchQuery, setSearchQuery] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedAgent, setCopiedAgent] = useState(false);

  // Create Product form
  const [showNewProduct, setShowNewProduct] = useState(false);
  const [newProdSlug, setNewProdSlug] = useState('');
  const [newProdName, setNewProdName] = useState('');
  const [newProdLine, setNewProdLine] = useState('');

  // Attach Repo form
  const [attachProjectId, setAttachProjectId] = useState('');
  const [attachRole, setAttachRole] = useState('backend');

  // Upload Package Modal
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadSlug, setUploadSlug] = useState('');
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadVersion, setUploadVersion] = useState('v1.0');
  const [uploadSummary, setUploadSummary] = useState('首次发布需求包');
  const [uploadReason, setUploadReason] = useState('产品迭代评审');
  const [uploadPrd, setUploadPrd] = useState('# 1. 背景与目标\n描述本次迭代目标与业务价值。\n\n## 2. 功能范围\n- 核心能力一\n\n## 3. 验收标准\n- 端到端测试通过');
  const [uploadSolution, setUploadSolution] = useState('');
  const [uploadAiContext, setUploadAiContext] = useState(AI_CONTEXT_TEMPLATE);
  const [uploadDemo, setUploadDemo] = useState('');
  const [validateReport, setValidateReport] = useState<{
    ok: boolean;
    errors: Array<{ message: string }>;
    fixes: Array<{ message: string }>;
    warnings: Array<{ message: string }>;
  } | null>(null);

  // Section comments & replies
  const [selectedQuote, setSelectedQuote] = useState('');
  const [commentSection, setCommentSection] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');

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
        setSelectedSnapshotId(null);
      } else if (reqs.requirements.length === 0) {
        setSelectedSlug(null);
        setReqDetail(null);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load product details');
    }
  }

  async function refreshRequirementDetail(slug: string, snapshotId?: string | null) {
    try {
      const qs = snapshotId ? `?snapshotId=${encodeURIComponent(snapshotId)}` : '';
      const detail = await apiJson<RequirementDetail>(
        `/api/v1/requirements/${encodeURIComponent(slug)}${qs}`,
      );
      setReqDetail(detail);
      if (detail.demos.length > 0 && !detail.demos.some((d) => d.path === selectedDemoPath)) {
        setSelectedDemoPath(detail.demos[0]!.path);
      }
      if (detail.snapshots.length >= 2 && !compareFromId) {
        setCompareFromId(detail.snapshots[1]!.id);
        setCompareToId(detail.snapshots[0]!.id);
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
      void refreshRequirementDetail(selectedSlug, selectedSnapshotId);
    }
  }, [selectedSlug, selectedSnapshotId]);

  useEffect(() => {
    if (detailTab !== 'history' || !selectedSlug || !compareFromId || !compareToId) return;
    Promise.all([
      apiJson<RequirementDetail>(
        `/api/v1/requirements/${encodeURIComponent(selectedSlug)}?snapshotId=${encodeURIComponent(compareFromId)}`,
      ),
      apiJson<RequirementDetail>(
        `/api/v1/requirements/${encodeURIComponent(selectedSlug)}?snapshotId=${encodeURIComponent(compareToId)}`,
      ),
    ])
      .then(([before, after]) =>
        setCompareDocs({ before: before.documents, after: after.documents }),
      )
      .catch(() => setCompareDocs(null));
  }, [detailTab, selectedSlug, compareFromId, compareToId]);

  const activeDocText = reqDetail?.documents[docKey] ?? '';
  const parsedAiBoard = useMemo(
    () => (docKey === 'aiContext' ? parseAiContext(activeDocText) : null),
    [docKey, activeDocText],
  );

  function buildUploadPayload() {
    const files: Array<{ path: string; kind: string; contentUtf8: string }> = [
      { path: 'docs/prd.md', kind: 'prd', contentUtf8: uploadPrd },
    ];
    if (uploadSolution.trim()) {
      files.push({ path: 'docs/solution.md', kind: 'prd', contentUtf8: uploadSolution });
    }
    if (uploadAiContext.trim()) {
      files.push({ path: 'docs/ai-context.md', kind: 'prd', contentUtf8: uploadAiContext });
    }
    if (uploadDemo.trim()) {
      files.push({ path: 'demo/index.html', kind: 'demo_html', contentUtf8: uploadDemo });
    }
    return {
      productId: selectedProductId,
      slug: uploadSlug.trim().toLowerCase(),
      title: uploadTitle.trim(),
      versionLabel: uploadVersion.trim(),
      requestId: `web-${crypto.randomUUID()}`,
      changeSummary: uploadSummary.trim() || '上传需求包',
      changeReason: uploadReason.trim() || '产品迭代交付',
      entryPrdPath: 'docs/prd.md',
      entryDemoPath: uploadDemo.trim() ? 'demo/index.html' : undefined,
      aiContextPath: uploadAiContext.trim() ? 'docs/ai-context.md' : undefined,
      source: 'web',
      files,
    };
  }

  async function handleJsonFileImport(file: File | undefined) {
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text()) as Record<string, unknown>;
      const manifest = (raw.manifest ?? raw) as Record<string, unknown>;
      if (typeof manifest.slug === 'string') setUploadSlug(manifest.slug);
      if (typeof manifest.title === 'string') setUploadTitle(manifest.title);
      if (typeof manifest.version === 'string') setUploadVersion(manifest.version);
      if (typeof manifest.versionLabel === 'string') setUploadVersion(manifest.versionLabel);
      const files = Array.isArray(raw.files) ? (raw.files as Array<Record<string, unknown>>) : [];
      for (const f of files) {
        const p = String(f.path ?? '').toLowerCase();
        const content = String(f.contentUtf8 ?? f.content ?? '');
        if (p.includes('prd')) setUploadPrd(content);
        else if (p.includes('solution')) setUploadSolution(content);
        else if (p.includes('ai-context') || p.includes('ai_context')) setUploadAiContext(content);
        else if (p.endsWith('.html')) setUploadDemo(content);
      }
      setStatusMessage(`已解析 JSON 需求包 ${file.name}，请点击预检或发布`);
    } catch {
      setErrorMessage('JSON 需求包解析失败，请检查文件格式');
    }
  }

  async function handleValidatePackage() {
    setErrorMessage(null);
    try {
      const report = await apiJson<{
        ok: boolean;
        errors: Array<{ message: string }>;
        fixes: Array<{ message: string }>;
        warnings: Array<{ message: string }>;
      }>('/api/v1/packages/validate', {
        method: 'POST',
        body: JSON.stringify(buildUploadPayload()),
      });
      setValidateReport(report);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '预检失败');
    }
  }

  async function handleUploadPackage(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId) return;
    setErrorMessage(null);
    try {
      const payload = buildUploadPayload();
      await apiJson('/api/v1/packages/upload', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setShowUploadModal(false);
      setValidateReport(null);
      await refreshProductDetail(selectedProductId);
      setSelectedSlug(payload.slug);
      setSelectedSnapshotId(null);
      setStatusMessage(isZh ? '不可变需求包快照已发布' : 'Requirement package snapshot published');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to upload package');
    }
  }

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

  async function handleConfirmLatest() {
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    setErrorMessage(null);
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/snapshots/${reqDetail.activeSnapshot.id}/confirm`,
        { method: 'POST', body: '{}' },
      );
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
      if (selectedProductId) await refreshProductDetail(selectedProductId);
      setStatusMessage(isZh ? '已签字确认当前不可变快照' : 'Snapshot confirmed');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to confirm snapshot');
    }
  }

  async function handleCopyForAgent() {
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    try {
      const minted = await apiJson<{ contextUrl: string }>(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/snapshots/${reqDetail.activeSnapshot.id}/context-token`,
        { method: 'POST', body: JSON.stringify({ ttlSeconds: 900 }) },
      );
      const fullUrl = `${window.location.origin}${minted.contextUrl}`;
      await navigator.clipboard.writeText(fullUrl);
      setCopiedAgent(true);
      setStatusMessage('已复制 Agent 15 分钟只读上下文链接（含 PRD + AI Context + 【采纳】评审摘要）');
      setTimeout(() => setCopiedAgent(false), 2500);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '生成 Agent 上下文链接失败');
    }
  }

  function startOnlineEdit() {
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    setEditDraft(reqDetail.documents[docKey] ?? '');
    setEditVersion(reqDetail.activeSnapshot.versionLabel);
    setEditSummary('');
    setEditReason('');
    setEditing(true);
  }

  async function handleSaveOnlineEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    setErrorMessage(null);
    try {
      await apiJson(`/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/revisions`, {
        method: 'POST',
        body: JSON.stringify({
          baseSnapshotId: reqDetail.activeSnapshot.id,
          versionLabel: editVersion.trim() || reqDetail.activeSnapshot.versionLabel,
          changeSummary: editSummary.trim() || `在线更新 ${docKey}`,
          changeReason: editReason.trim() || '网页修订',
          edits: { [docKey]: editDraft },
        }),
      });
      setEditing(false);
      setSelectedSnapshotId(null);
      await refreshRequirementDetail(reqDetail.requirement.slug, null);
      if (selectedProductId) await refreshProductDetail(selectedProductId);
      setStatusMessage('已生成新不可变快照（历史版本保持只读，需重新签字确认）');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '提交修订失败');
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!reqDetail || !reqDetail.activeSnapshot || !commentBody.trim()) return;
    try {
      await apiJson(`/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/comments`, {
        method: 'POST',
        body: JSON.stringify({
          targetKind: 'snapshot_section',
          snapshotId: reqDetail.activeSnapshot.id,
          sectionTitle: commentSection || reqDetail.latestSections[0]?.title || 'Overview',
          quote: selectedQuote.slice(0, 500),
          body: commentBody.trim(),
        }),
      });
      setCommentBody('');
      setSelectedQuote('');
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to post comment');
    }
  }

  async function handleReplyComment(parentId: string) {
    if (!reqDetail || !reqDetail.activeSnapshot || !replyBody.trim()) return;
    try {
      await apiJson(`/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/comments`, {
        method: 'POST',
        body: JSON.stringify({
          targetKind: 'snapshot_section',
          snapshotId: reqDetail.activeSnapshot.id,
          parentId,
          body: replyBody.trim(),
        }),
      });
      setReplyTargetId(null);
      setReplyBody('');
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '回复失败');
    }
  }

  async function handleToggleResolve(comment: SectionComment) {
    if (!reqDetail) return;
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/comments/${comment.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ resolved: !comment.resolved }),
        },
      );
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : '更新状态失败');
    }
  }

  async function handleCreateDeliveryPlan() {
    if (!selectedProductId || !reqDetail || !reqDetail.activeSnapshot) return;
    setErrorMessage(null);
    try {
      await apiJson('/api/v1/delivery-plans', {
        method: 'POST',
        body: JSON.stringify({
          productId: selectedProductId,
          requirementId: reqDetail.requirement.id,
          snapshotId: reqDetail.activeSnapshot.id,
          unlockMode: 'on_pr_merged',
        }),
      });
      setStatusMessage(isZh ? '已生成跨仓 Delivery Plan' : 'Cross-repo Delivery Plan created');
      navigate('/plans');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to create delivery plan');
    }
  }

  function handleTextSelection() {
    const sel = window.getSelection()?.toString().trim() ?? '';
    if (sel.length >= 4 && sel.length <= 400) {
      setSelectedQuote(sel);
      setRightRail('reviews');
    }
  }

  const projectMap = new Map(projects.map((p) => [p.id, p]));
  const activeSnap = reqDetail?.activeSnapshot ?? null;
  const isConfirmed =
    reqDetail !== null &&
    activeSnap !== null &&
    reqDetail.requirement.confirmedSnapshotId === activeSnap.id;
  const topComments = (reqDetail?.comments ?? []).filter((c) => !c.parentId);
  const repliesByParent = new Map<string, SectionComment[]>();
  for (const c of reqDetail?.comments ?? []) {
    if (c.parentId) {
      const list = repliesByParent.get(c.parentId) ?? [];
      list.push(c);
      repliesByParent.set(c.parentId, list);
    }
  }
  const visibleComments = topComments.filter((c) =>
    commentFilter === 'all' ? true : commentFilter === 'resolved' ? c.resolved : !c.resolved,
  );
  const activeDemo =
    reqDetail?.demos.find((d) => d.path === selectedDemoPath) ?? reqDetail?.demos[0] ?? null;
  const activeDefectCount = (reqDetail?.defects ?? []).filter(
    (d) => d.status === 'open' || d.status === 'in_progress',
  ).length;

  return (
    <div className="mx-auto max-w-[1460px] space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
            {isZh ? '产品与需求交付中心' : 'Products & Requirements'}
          </h1>
          <p className="mt-1 text-[13px] text-[var(--text-muted)]">
            {isZh
              ? '组织级多仓产品拓扑、不可变需求包（PRD / 方案 / AI 看板 / 交互原型）、章节划词评审、缺陷清单与 Skill 接入。'
              : 'Multi-repo product topology, immutable PRD / Solution / AI Context / HTML Demo snapshots, section reviews, bug checklist, and Skill guide.'}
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
            placeholder={isZh ? '业务线（可选）' : 'Business Line'}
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[14px] font-semibold text-[var(--text-primary)]">
              上传不可变需求包（支持直接导入 JSON 需求包或填写 PRD / 方案 / AI Context / HTML 原型）
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1 text-[12px] hover:bg-[var(--surface-hover)]">
              <Upload className="h-3.5 w-3.5" />
              导入 JSON 需求包
              <input
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => handleJsonFileImport(e.target.files?.[0])}
              />
            </label>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
            <input
              required
              placeholder="slug (e.g. checkout-v1-6)"
              value={uploadSlug}
              onChange={(e) => setUploadSlug(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
            />
            <input
              required
              placeholder="需求标题"
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
            />
            <input
              required
              placeholder="版本号 (如 v1.6)"
              value={uploadVersion}
              onChange={(e) => setUploadVersion(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
            />
            <input
              required
              placeholder="变更摘要（必填）"
              value={uploadSummary}
              onChange={(e) => setUploadSummary(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
            />
            <input
              required
              placeholder="变更原因（必填）"
              value={uploadReason}
              onChange={(e) => setUploadReason(e.target.value)}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[13px]"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            <textarea
              rows={5}
              value={uploadPrd}
              onChange={(e) => setUploadPrd(e.target.value)}
              placeholder="docs/prd.md (PRD Markdown)"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 font-mono text-[12px]"
            />
            <textarea
              rows={5}
              value={uploadAiContext}
              onChange={(e) => setUploadAiContext(e.target.value)}
              placeholder="docs/ai-context.md (结构化 AI Context，支持自动渲染看板)"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 font-mono text-[12px]"
            />
            <textarea
              rows={3}
              value={uploadSolution}
              onChange={(e) => setUploadSolution(e.target.value)}
              placeholder="可选：docs/solution.md (方案说明)"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 font-mono text-[12px]"
            />
            <textarea
              rows={3}
              value={uploadDemo}
              onChange={(e) => setUploadDemo(e.target.value)}
              placeholder="可选：demo/index.html (交互 HTML 原型源码)"
              className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 font-mono text-[12px]"
            />
          </div>
          {validateReport && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 text-[12px]">
              <div className={validateReport.ok ? 'font-semibold text-emerald-600' : 'font-semibold text-red-600'}>
                {validateReport.ok ? '✓ 预检通过' : '✕ 预检存在阻断错误'}
              </div>
              {validateReport.errors.map((e, i) => (
                <div key={i} className="text-red-500">• [错误] {e.message}</div>
              ))}
              {validateReport.fixes.map((f, i) => (
                <div key={i} className="text-blue-500">• [自动修复] {f.message}</div>
              ))}
              {validateReport.warnings.map((w, i) => (
                <div key={i} className="text-amber-500">• [待规范] {w.message}</div>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={handleValidatePackage}
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[13px]"
            >
              上传前预检
            </button>
            <button
              type="button"
              onClick={() => setShowUploadModal(false)}
              className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[13px]"
            >
              取消
            </button>
            <button
              type="submit"
              className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[13px] font-medium text-white"
            >
              发布不可变快照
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
                暂无产品，点击右上角「新建产品」开始。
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

          {/* Requirements list under selected product */}
          {topology && (
            <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索需求知识库..."
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] py-1.5 pl-8 pr-3 text-[12.5px]"
                />
              </div>
              {requirements.length === 0 ? (
                <p className="py-6 text-center text-[12px] text-[var(--text-muted)]">
                  暂无需求包，点击右上角「上传需求包」。
                </p>
              ) : (
                <div className="space-y-1.5">
                  {requirements.map((r) => {
                    const confirmed =
                      r.confirmedSnapshotId !== null && r.confirmedSnapshotId === r.latestSnapshotId;
                    return (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => {
                          setSelectedSlug(r.slug);
                          setSelectedSnapshotId(null);
                          setActiveTab('requirements');
                        }}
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
                            {confirmed ? '已签字确认' : '待确认'}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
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
                    {topology.members.length} 个关联代码仓 · {topology.waves.length} 个拓扑波次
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
                    需求交付工作台 ({requirements.length})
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
                    多仓拓扑与波次
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('guide')}
                    className={`inline-flex items-center gap-1 rounded-md px-3 py-1 text-[12.5px] font-medium ${
                      activeTab === 'guide'
                        ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    Skill 与指南
                  </button>
                </div>
              </div>

              {activeTab === 'guide' ? (
                <SkillGuidePanel productId={selectedProductId} />
              ) : activeTab === 'topology' ? (
                <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                      拓扑波次视图（Kahn 无环校验）
                    </div>
                    <form onSubmit={handleAttachRepo} className="flex flex-wrap items-center gap-2">
                      <select
                        value={attachProjectId}
                        onChange={(e) => setAttachProjectId(e.target.value)}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 text-[12.5px]"
                      >
                        <option value="">选择仓库...</option>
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
                        关联仓库
                      </button>
                    </form>
                  </div>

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
                                className="flex items-center justify-between rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2"
                              >
                                <span className="truncate font-mono text-[12px] text-[var(--text-primary)]">
                                  {proj?.forgeRepoId ?? pid.slice(0, 8)}
                                </span>
                                <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-blue-600 dark:text-blue-300">
                                  {member?.repoRole ?? 'repo'}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : reqDetail ? (
                <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-4">
                  {/* Requirement Header */}
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-[16px] font-semibold text-[var(--text-primary)]">
                          {reqDetail.requirement.notes || reqDetail.requirement.slug}
                        </h2>
                        <select
                          value={activeSnap?.id ?? ''}
                          onChange={(e) => setSelectedSnapshotId(e.target.value)}
                          className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-0.5 font-mono text-[11.5px]"
                        >
                          {reqDetail.snapshots.map((s, idx) => (
                            <option key={s.id} value={s.id}>
                              {s.versionLabel} ({s.id.slice(0, 6)}){idx === 0 ? ' · 最新' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                      {activeSnap && (
                        <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[var(--text-muted)]">
                          <span>SHA: {activeSnap.snapshotSha.slice(0, 16)}…</span>
                          <span>摘要: {activeSnap.changeSummary}</span>
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleCopyForAgent}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        {copiedAgent ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Bot className="h-3.5 w-3.5" />}
                        复制给 Agent
                      </button>
                      <button
                        type="button"
                        onClick={startOnlineEdit}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        在线编辑
                      </button>
                      {!isConfirmed ? (
                        <button
                          type="button"
                          onClick={handleConfirmLatest}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-[12px] font-medium text-emerald-600 dark:text-emerald-300"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          签字确认快照
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/10 px-2.5 py-1.5 text-[12px] font-medium text-emerald-600 dark:text-emerald-300">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          已锁定签字 ({reqDetail.confirmations.length})
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={handleCreateDeliveryPlan}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[12px] font-medium text-white"
                      >
                        <Rocket className="h-3.5 w-3.5" />
                        派发跨仓计划
                      </button>
                    </div>
                  </div>

                  {/* Online Editor Modal */}
                  {editing && (
                    <form
                      onSubmit={handleSaveOnlineEdit}
                      className="space-y-3 rounded-xl border border-blue-500/30 bg-blue-500/5 p-4"
                    >
                      <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        在线修订文档（{docKey === 'prd' ? 'PRD' : docKey === 'solution' ? '方案' : 'AI 上下文'}）— 提交后生成新不可变快照
                      </div>
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                        <input
                          value={editVersion}
                          onChange={(e) => setEditVersion(e.target.value)}
                          placeholder="版本号（默认保留）"
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[12.5px]"
                        />
                        <input
                          required
                          value={editSummary}
                          onChange={(e) => setEditSummary(e.target.value)}
                          placeholder="变更摘要（必填）"
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[12.5px]"
                        />
                        <input
                          required
                          value={editReason}
                          onChange={(e) => setEditReason(e.target.value)}
                          placeholder="变更原因（必填）"
                          className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[12.5px]"
                        />
                      </div>
                      <textarea
                        rows={10}
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 font-mono text-[12.5px]"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditing(false)}
                          className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12.5px]"
                        >
                          取消
                        </button>
                        <button
                          type="submit"
                          className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[12.5px] font-medium text-white"
                        >
                          提交生成新快照
                        </button>
                      </div>
                    </form>
                  )}

                  {/* 4 Main Requirement Detail Tabs */}
                  <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] pb-2 text-[12.5px]">
                    <button
                      type="button"
                      onClick={() => setDetailTab('docs')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 ${
                        detailTab === 'docs' ? 'bg-[var(--surface-hover)] font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      <FileText className="h-3.5 w-3.5" /> 文档与评审
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailTab('demo')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 ${
                        detailTab === 'demo' ? 'bg-[var(--surface-hover)] font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      <Eye className="h-3.5 w-3.5" /> 原型预览 ({reqDetail.demos.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailTab('defects')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 ${
                        detailTab === 'defects' ? 'bg-[var(--surface-hover)] font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      <Bug className="h-3.5 w-3.5" /> 缺陷清单 ({activeDefectCount}/{reqDetail.defects.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setDetailTab('history')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 ${
                        detailTab === 'history' ? 'bg-[var(--surface-hover)] font-semibold text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                      }`}
                    >
                      <History className="h-3.5 w-3.5" /> 版本历史与对比 ({reqDetail.snapshots.length})
                    </button>
                  </div>

                  {/* TAB 1: Docs + AI Context Board + Outline + Section Reviews */}
                  {detailTab === 'docs' && (
                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                      <div className="space-y-3 xl:col-span-8">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1 rounded-lg bg-[var(--surface-canvas)] p-1 text-[12px]">
                            {(['prd', 'solution', 'aiContext'] as DocKey[]).map((k) => (
                              <button
                                key={k}
                                type="button"
                                onClick={() => setDocKey(k)}
                                className={`rounded-md px-2.5 py-1 font-medium ${
                                  docKey === k
                                    ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-sm'
                                    : 'text-[var(--text-muted)]'
                                }`}
                              >
                                {k === 'prd' ? 'PRD' : k === 'solution' ? '方案' : 'AI 上下文'}
                              </button>
                            ))}
                          </div>
                          {docKey === 'aiContext' && parsedAiBoard && (
                            <div className="flex items-center gap-1 rounded-lg bg-[var(--surface-canvas)] p-1 text-[11.5px]">
                              <button
                                type="button"
                                onClick={() => setAiView('board')}
                                className={`rounded px-2 py-0.5 ${aiView === 'board' ? 'bg-[var(--surface-card)] font-medium' : 'text-[var(--text-muted)]'}`}
                              >
                                结构化看板
                              </button>
                              <button
                                type="button"
                                onClick={() => setAiView('source')}
                                className={`rounded px-2 py-0.5 ${aiView === 'source' ? 'bg-[var(--surface-card)] font-medium' : 'text-[var(--text-muted)]'}`}
                              >
                                Markdown 原文
                              </button>
                            </div>
                          )}
                        </div>

                        {docKey === 'aiContext' && aiView === 'board' && parsedAiBoard ? (
                          <AiContextBoardView
                            board={parsedAiBoard}
                            onOpenDemo={(demoPath) => {
                              setSelectedDemoPath(demoPath);
                              setDetailTab('demo');
                            }}
                          />
                        ) : (
                          <div
                            onMouseUp={handleTextSelection}
                            className="prose prose-sm max-h-[540px] max-w-none overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-5 text-[14px] leading-relaxed text-[var(--text-primary)] dark:prose-invert"
                          >
                            {activeDocText ? (
                              <ReactMarkdown remarkPlugins={[remarkGfm]}>{activeDocText}</ReactMarkdown>
                            ) : (
                              <p className="text-[var(--text-muted)]">
                                当前快照未包含该文档，可点击右上角「在线编辑」补充。
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Right Rail: Outline + Section Reviews */}
                      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 xl:col-span-4">
                        <div className="flex items-center gap-1 rounded-lg bg-[var(--surface-card)] p-1 text-[12px]">
                          <button
                            type="button"
                            onClick={() => setRightRail('reviews')}
                            className={`flex-1 inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium ${
                              rightRail === 'reviews' ? 'bg-[var(--surface-hover)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                            }`}
                          >
                            <MessageSquare className="h-3.5 w-3.5" /> 章节评审 ({topComments.length})
                          </button>
                          <button
                            type="button"
                            onClick={() => setRightRail('outline')}
                            className={`flex-1 inline-flex items-center justify-center gap-1 rounded-md py-1 font-medium ${
                              rightRail === 'outline' ? 'bg-[var(--surface-hover)] text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                            }`}
                          >
                            <List className="h-3.5 w-3.5" /> 文档目录 ({reqDetail.latestSections.length})
                          </button>
                        </div>

                        {rightRail === 'outline' ? (
                          <div className="space-y-1">
                            {reqDetail.latestSections.map((sec) => (
                              <button
                                key={sec.anchor}
                                type="button"
                                onClick={() => {
                                  setCommentSection(sec.title);
                                  setRightRail('reviews');
                                }}
                                className="block w-full truncate rounded-md px-2.5 py-1.5 text-left text-[12.5px] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                                style={{ paddingLeft: `${(sec.level - 1) * 12 + 10}px` }}
                              >
                                {sec.title}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <div className="space-y-3">
                            <div className="flex items-center justify-between text-[11.5px]">
                              <div className="flex gap-1">
                                {(['open', 'resolved', 'all'] as const).map((f) => (
                                  <button
                                    key={f}
                                    type="button"
                                    onClick={() => setCommentFilter(f)}
                                    className={`rounded px-2 py-0.5 ${
                                      commentFilter === f
                                        ? 'bg-[var(--surface-card)] font-medium text-[var(--text-primary)]'
                                        : 'text-[var(--text-muted)]'
                                    }`}
                                  >
                                    {f === 'open' ? '待处理' : f === 'resolved' ? '已解决' : '全部'}
                                  </button>
                                ))}
                              </div>
                              <button
                                type="button"
                                onClick={() => setCommentBody((b) => (b.startsWith('【采纳】') ? b : `【采纳】${b}`))}
                                className="text-[var(--accent-primary)] hover:underline"
                              >
                                + 插入【采纳】
                              </button>
                            </div>

                            <form onSubmit={handleAddComment} className="space-y-2">
                              {selectedQuote && (
                                <div className="flex items-start justify-between gap-2 rounded-md border-l-2 border-[var(--accent-primary)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-muted)]">
                                  <span className="line-clamp-2">“{selectedQuote}”</span>
                                  <button type="button" onClick={() => setSelectedQuote('')}>×</button>
                                </div>
                              )}
                              <select
                                value={commentSection}
                                onChange={(e) => setCommentSection(e.target.value)}
                                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1 text-[12px]"
                              >
                                <option value="">关联章节（默认首节，或划词自动引用）</option>
                                {reqDetail.latestSections.map((s) => (
                                  <option key={s.anchor} value={s.title}>
                                    § {s.title}
                                  </option>
                                ))}
                              </select>
                              <textarea
                                rows={2}
                                value={commentBody}
                                onChange={(e) => setCommentBody(e.target.value)}
                                placeholder="填写评审意见（划选正文可自动引用原文）..."
                                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2 text-[12.5px]"
                              />
                              <button
                                type="submit"
                                className="w-full rounded-lg bg-[var(--accent-primary)] py-1.5 text-[12px] font-medium text-white"
                              >
                                发表章节评审
                              </button>
                            </form>

                            <div className="max-h-[320px] space-y-2 overflow-auto">
                              {visibleComments.map((c) => {
                                const replies = repliesByParent.get(c.id) ?? [];
                                return (
                                  <div
                                    key={c.id}
                                    className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 text-[12.5px]"
                                  >
                                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                                      <span>§ {c.sectionTitle ?? 'General'}</span>
                                      <button
                                        type="button"
                                        onClick={() => handleToggleResolve(c)}
                                        className="text-[var(--accent-primary)] hover:underline"
                                      >
                                        {c.resolved ? '重新打开' : '标记解决'}
                                      </button>
                                    </div>
                                    {c.quote && (
                                      <blockquote className="border-l-2 border-[var(--border-subtle)] pl-2 text-[11.5px] italic text-[var(--text-muted)]">
                                        {c.quote}
                                      </blockquote>
                                    )}
                                    <div className="text-[var(--text-primary)]">{c.body}</div>
                                    {replies.length > 0 && (
                                      <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
                                        {replies.map((r) => (
                                          <div
                                            key={r.id}
                                            className="rounded bg-[var(--surface-canvas)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]"
                                          >
                                            ↳ {r.body}
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                    {replyTargetId === c.id ? (
                                      <div className="flex gap-1.5 pt-1">
                                        <input
                                          value={replyBody}
                                          onChange={(e) => setReplyBody(e.target.value)}
                                          placeholder="回复..."
                                          className="flex-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-1 text-[12px]"
                                        />
                                        <button
                                          type="button"
                                          onClick={() => handleReplyComment(c.id)}
                                          className="rounded bg-[var(--accent-primary)] px-2.5 py-1 text-[11.5px] text-white"
                                        >
                                          发送
                                        </button>
                                      </div>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setReplyTargetId(c.id)}
                                        className="text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                      >
                                        回复
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* TAB 2: Multi-Demo Prototype Viewer */}
                  {detailTab === 'demo' && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {reqDetail.demos.map((demo) => (
                            <button
                              key={demo.path}
                              type="button"
                              onClick={() => setSelectedDemoPath(demo.path)}
                              className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] ${
                                activeDemo?.path === demo.path
                                  ? 'bg-[var(--surface-card)] font-medium text-[var(--text-primary)] shadow-sm'
                                  : 'text-[var(--text-muted)]'
                              }`}
                            >
                              <span className="rounded bg-blue-500/10 px-1 text-[10px] uppercase text-blue-600 dark:text-blue-300">
                                {demo.kind === 'b_end' ? 'B端' : demo.kind === 'c_end' ? 'C端' : 'HTML'}
                              </span>
                              {demo.name}
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDemoViewport('desktop')}
                            className={`rounded p-1.5 ${demoViewport === 'desktop' ? 'bg-[var(--surface-card)] text-[var(--accent-primary)]' : 'text-[var(--text-muted)]'}`}
                            title="桌面 100%"
                          >
                            <Monitor className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDemoViewport('tablet')}
                            className={`rounded p-1.5 ${demoViewport === 'tablet' ? 'bg-[var(--surface-card)] text-[var(--accent-primary)]' : 'text-[var(--text-muted)]'}`}
                            title="平板 1024px"
                          >
                            <Tablet className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDemoViewport('mobile')}
                            className={`rounded p-1.5 ${demoViewport === 'mobile' ? 'bg-[var(--surface-card)] text-[var(--accent-primary)]' : 'text-[var(--text-muted)]'}`}
                            title="手机 390px"
                          >
                            <Smartphone className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDemoReloadKey((k) => k + 1)}
                            className="rounded p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            title="刷新原型"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                          </button>
                          {activeDemo?.previewUrl && (
                            <a
                              href={activeDemo.previewUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11.5px]"
                            >
                              <ExternalLink className="h-3 w-3" /> 新窗口全屏
                            </a>
                          )}
                        </div>
                      </div>

                      {activeDemo?.previewUrl ? (
                        <div className="flex justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3">
                          <iframe
                            key={`${activeDemo.previewUrl}-${demoReloadKey}`}
                            ref={iframeRef}
                            title={`Isolated Demo ${activeDemo.name}`}
                            sandbox="allow-scripts allow-forms"
                            referrerPolicy="no-referrer"
                            src={activeDemo.previewUrl}
                            style={{
                              width:
                                demoViewport === 'mobile'
                                  ? '390px'
                                  : demoViewport === 'tablet'
                                    ? '1024px'
                                    : '100%',
                            }}
                            className="h-[520px] rounded-lg border border-[var(--border-subtle)] bg-white shadow-sm transition-all"
                          />
                        </div>
                      ) : (
                        <p className="py-12 text-center text-[13px] text-[var(--text-muted)]">
                          当前快照未包含 HTML 原型，或 OIDC 模式下尚未配置独立 PREVIEW_ORIGIN。
                        </p>
                      )}
                    </div>
                  )}

                  {/* TAB 3: Full Bug / Defect Checklist */}
                  {detailTab === 'defects' && (
                    <DefectsWorkbench
                      slug={reqDetail.requirement.slug}
                      defects={reqDetail.defects}
                      onChanged={() =>
                        refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId)
                      }
                    />
                  )}

                  {/* TAB 4: Version History & Snapshot Diff */}
                  {detailTab === 'history' && (
                    <div className="space-y-4">
                      <div className="space-y-2">
                        {reqDetail.snapshots.map((snap, idx) => (
                          <div
                            key={snap.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3.5 py-2.5 text-[12.5px]"
                          >
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                  {snap.versionLabel}
                                </span>
                                <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                  {snap.snapshotSha.slice(0, 12)}
                                </span>
                                {idx === 0 && (
                                  <span className="rounded bg-blue-500/10 px-1.5 py-0.5 text-[10.5px] text-blue-600 dark:text-blue-300">
                                    最新
                                  </span>
                                )}
                                {reqDetail.requirement.confirmedSnapshotId === snap.id && (
                                  <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] text-emerald-600 dark:text-emerald-300">
                                    已确认
                                  </span>
                                )}
                                {snap.warnings.length > 0 && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10.5px] text-amber-600 dark:text-amber-300">
                                    待规范 ({snap.warnings.length})
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                                {snap.changeSummary} · 原因：{snap.changeReason}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedSnapshotId(snap.id);
                                setDetailTab('docs');
                              }}
                              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1 text-[11.5px]"
                            >
                              查看此快照
                            </button>
                          </div>
                        ))}
                      </div>

                      {reqDetail.snapshots.length >= 2 && (
                        <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                              <span className="font-semibold text-[var(--text-primary)]">版本差异对比：</span>
                              <select
                                value={compareFromId}
                                onChange={(e) => setCompareFromId(e.target.value)}
                                className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-1 font-mono text-[11.5px]"
                              >
                                {reqDetail.snapshots.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.versionLabel} ({s.id.slice(0, 6)})
                                  </option>
                                ))}
                              </select>
                              <span>→</span>
                              <select
                                value={compareToId}
                                onChange={(e) => setCompareToId(e.target.value)}
                                className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-1 font-mono text-[11.5px]"
                              >
                                {reqDetail.snapshots.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.versionLabel} ({s.id.slice(0, 6)})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="flex gap-1 text-[11.5px]">
                              {(['prd', 'solution', 'aiContext'] as DocKey[]).map((k) => (
                                <button
                                  key={k}
                                  type="button"
                                  onClick={() => setDiffDocKey(k)}
                                  className={`rounded px-2 py-0.5 ${diffDocKey === k ? 'bg-[var(--surface-hover)] font-medium' : 'text-[var(--text-muted)]'}`}
                                >
                                  {k === 'prd' ? 'PRD' : k === 'solution' ? '方案' : 'AI 上下文'}
                                </button>
                              ))}
                            </div>
                          </div>
                          {compareDocs && (
                            <DocumentDiffView
                              beforeLabel={
                                reqDetail.snapshots.find((s) => s.id === compareFromId)?.versionLabel ?? '旧版'
                              }
                              afterLabel={
                                reqDetail.snapshots.find((s) => s.id === compareToId)?.versionLabel ?? '新版'
                              }
                              beforeText={compareDocs.before[diffDocKey]}
                              afterText={compareDocs.after[diffDocKey]}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] py-16 text-[13px] text-[var(--text-muted)]">
                  <GitBranch className="mb-2 h-6 w-6 opacity-50" />
                  从左侧选择一条需求包，或点击右上角「上传需求包」开始。
                </div>
              )}
            </>
          ) : (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] py-16 text-center text-[13px] text-[var(--text-muted)]">
              请先在左侧选择或创建一个产品（Logical System）。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
