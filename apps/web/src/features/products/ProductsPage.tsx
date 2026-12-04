import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Archive,
  Bookmark,
  BookOpen,
  Bot,
  Bug,
  Check,
  CheckCircle2,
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
  Rows3,
  Search,
  Smartphone,
  Sparkles,
  StickyNote,
  Tablet,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useToast } from '../../components/ui/Toast';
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

const REQ_STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'draft', label: '草稿' },
  { value: 'in_review', label: '评审中' },
  { value: 'confirmed', label: '已确认' },
  { value: 'in_delivery', label: '交付中' },
  { value: 'delivered', label: '已交付' },
  { value: 'archived', label: '已归档' },
];

const CARBON_BTN_PRIMARY =
  'inline-flex items-center gap-1.5 rounded-md bg-zinc-900 px-3 py-1.5 text-[12.5px] font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200';
const CARBON_BTN_GHOST =
  'inline-flex items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] disabled:opacity-50';

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

function extractNodeText(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join('');
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return '';
}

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

interface SavedRequirementView {
  id: string;
  name: string;
  searchQuery: string;
  confirmFilter: 'all' | 'pending' | 'confirmed';
  showArchived: boolean;
}

const SAVED_VIEWS_STORAGE_KEY = 'aidevos_products_saved_views_v1';

function loadSavedViews(): SavedRequirementView[] {
  try {
    const raw = window.localStorage.getItem(SAVED_VIEWS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedRequirementView[]) : [];
  } catch {
    return [];
  }
}

export function ProductsPage(): React.ReactElement {
  const { isZh } = useI18n();
  const { projects } = useWorkspace();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [products, setProducts] = useState<ProductItem[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [topology, setTopology] = useState<ProductTopology | null>(null);
  const [requirements, setRequirements] = useState<RequirementSummary[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(
    () => searchParams.get('slug') || null,
  );
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [reqDetail, setReqDetail] = useState<RequirementDetail | null>(null);

  const [activeTab, setActiveTab] = useState<'requirements' | 'topology' | 'guide'>(() => {
    const t = searchParams.get('tab');
    return t === 'topology' || t === 'guide' ? t : 'requirements';
  });
  const [detailTab, setDetailTab] = useState<'docs' | 'demo' | 'defects' | 'history'>('docs');
  const [docKey, setDocKey] = useState<DocKey>('prd');
  const [aiView, setAiView] = useState<'board' | 'source'>('board');
  const [rightRail, setRightRail] = useState<'outline' | 'reviews'>('reviews');
  const [commentFilter, setCommentFilter] = useState<'open' | 'resolved' | 'all'>('open');

  // Requirement list filters, Saved Views & Compact density (Linear-style)
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmFilter, setConfirmFilter] = useState<'all' | 'pending' | 'confirmed'>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [compactList, setCompactList] = useState(false);
  const [savedViews, setSavedViews] = useState<SavedRequirementView[]>(loadSavedViews);
  const [savingView, setSavingView] = useState(false);
  const [newViewName, setNewViewName] = useState('');

  // Prototype viewer state
  const [selectedDemoPath, setSelectedDemoPath] = useState<string | null>(null);
  const [demoViewport, setDemoViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [demoReloadKey, setDemoReloadKey] = useState(0);

  // Version Diff state
  const [compareFromId, setCompareFromId] = useState<string>('');
  const [compareToId, setCompareToId] = useState<string>('');
  const [compareDocs, setCompareDocs] = useState<{
    before: RequirementDetail['documents'];
    after: RequirementDetail['documents'];
  } | null>(null);
  const [diffDocKey, setDiffDocKey] = useState<DocKey>('prd');

  // Online Editor & AI Context Generator state (Gap #1)
  const [editing, setEditing] = useState(false);
  const [editDocKey, setEditDocKey] = useState<DocKey>('prd');
  const [editDraft, setEditDraft] = useState('');
  const [editVersion, setEditVersion] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editReason, setEditReason] = useState('');
  const [generatingAi, setGeneratingAi] = useState(false);

  // Requirement Notes / Warnings Drawer (Gap #2 & #6)
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [warningsOpen, setWarningsOpen] = useState(false);
  const [highlightedHeading, setHighlightedHeading] = useState<string | null>(null);

  // Copy feedback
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
  const [uploadPrd, setUploadPrd] = useState(
    '# 1. 背景与目标\n描述本次迭代目标与业务价值。\n\n## 2. 功能范围\n- 核心能力一\n\n## 3. 验收标准\n- 端到端测试通过',
  );
  const [uploadSolution, setUploadSolution] = useState('');
  const [uploadAiContext, setUploadAiContext] = useState(AI_CONTEXT_TEMPLATE);
  const [uploadDemo, setUploadDemo] = useState('');
  const [validateReport, setValidateReport] = useState<{
    ok: boolean;
    errors: Array<{ message: string }>;
    fixes: Array<{ message: string }>;
    warnings: Array<{ message: string }>;
  } | null>(null);

  // Section comments, replies, edit/delete (Gap #3)
  const [selectedQuote, setSelectedQuote] = useState('');
  const [commentSection, setCommentSection] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState('');

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const docContainerRef = useRef<HTMLDivElement | null>(null);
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
      pushToast('err', err instanceof Error ? err.message : '加载产品列表失败');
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
      pushToast('err', err instanceof Error ? err.message : '加载产品详情失败');
    }
  }

  async function refreshRequirementDetail(slug: string, snapshotId?: string | null) {
    try {
      const qs = snapshotId ? `?snapshotId=${encodeURIComponent(snapshotId)}` : '';
      const detail = await apiJson<RequirementDetail>(
        `/api/v1/requirements/${encodeURIComponent(slug)}${qs}`,
      );
      setReqDetail(detail);
      setNotesDraft(detail.requirement.notes ?? '');
      if (detail.demos.length > 0 && !detail.demos.some((d) => d.path === selectedDemoPath)) {
        setSelectedDemoPath(detail.demos[0]!.path);
      }
      if (detail.snapshots.length >= 2 && !compareFromId) {
        setCompareFromId(detail.snapshots[1]!.id);
        setCompareToId(detail.snapshots[0]!.id);
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '加载需求详情失败');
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

  // Filtered requirements list (Gap #7)
  const filteredRequirements = useMemo(() => {
    return requirements.filter((r) => {
      if (!showArchived && r.status === 'archived') return false;
      const confirmed =
        r.confirmedSnapshotId !== null && r.confirmedSnapshotId === r.latestSnapshotId;
      if (confirmFilter === 'confirmed' && !confirmed) return false;
      if (confirmFilter === 'pending' && confirmed) return false;
      return true;
    });
  }, [requirements, showArchived, confirmFilter]);

  function scrollToSection(sectionTitle: string | null) {
    if (!sectionTitle) return;
    setDetailTab('docs');
    const targetSlug = slugifyHeading(sectionTitle);
    requestAnimationFrame(() => {
      const container = docContainerRef.current;
      if (!container) return;
      const headings = Array.from(container.querySelectorAll('h1, h2, h3, h4'));
      const matched = headings.find((el) => {
        const text = (el.textContent ?? '').trim();
        return (
          text === sectionTitle ||
          text.includes(sectionTitle) ||
          slugifyHeading(text) === targetSlug
        );
      });
      if (matched) {
        matched.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setHighlightedHeading(matched.id || targetSlug);
        setTimeout(() => setHighlightedHeading(null), 2200);
      }
    });
  }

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
      pushToast('ok', `已解析 JSON 需求包 ${file.name}，请点击预检或发布`);
    } catch {
      pushToast('err', 'JSON 需求包解析失败，请检查文件格式');
    }
  }

  async function handleValidatePackage() {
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
      pushToast(report.ok ? 'ok' : 'err', report.ok ? '需求包预检通过' : '预检发现阻断错误');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '预检失败');
    }
  }

  async function handleUploadPackage(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId) return;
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
      pushToast('ok', isZh ? '不可变需求包快照已发布' : 'Requirement package snapshot published');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '上传需求包失败');
    }
  }

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await apiJson<{ product?: ProductItem } & Partial<ProductItem>>(
        '/api/v1/products',
        {
          method: 'POST',
          body: JSON.stringify({
            slug: newProdSlug.trim().toLowerCase(),
            name: newProdName.trim(),
            businessLine: newProdLine.trim(),
          }),
        },
      );
      const created = res.product ?? (res as ProductItem);
      setShowNewProduct(false);
      setNewProdSlug('');
      setNewProdName('');
      setNewProdLine('');
      await refreshProducts();
      setSelectedProductId(created.id);
      pushToast('ok', isZh ? `已创建产品 ${created.name}` : `Created product ${created.name}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '创建产品失败');
    }
  }

  async function handleAttachRepo(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId || !attachProjectId) return;
    try {
      await apiJson(`/api/v1/products/${selectedProductId}/projects/${attachProjectId}`, {
        method: 'PUT',
        body: JSON.stringify({ repoRole: attachRole, contractPaths: [] }),
      });
      await refreshProductDetail(selectedProductId);
      pushToast('ok', isZh ? '已关联仓库至产品拓扑' : 'Attached repository to product topology');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '关联仓库失败');
    }
  }

  async function handleUpdateRequirementMeta(patch: { status?: string; notes?: string }) {
    if (!reqDetail) return;
    try {
      await apiJson(`/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setNotesOpen(false);
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
      if (selectedProductId) await refreshProductDetail(selectedProductId);
      pushToast('ok', patch.status === 'archived' ? '需求已归档' : '需求信息已更新');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '更新需求失败');
    }
  }

  async function handleGenerateAiContext() {
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    setGeneratingAi(true);
    try {
      const res = await apiJson<{ draftMarkdown: string }>(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/snapshots/${reqDetail.activeSnapshot.id}/generate-ai-context`,
        { method: 'POST', body: '{}' },
      );
      setDocKey('aiContext');
      setEditDocKey('aiContext');
      setEditDraft(res.draftMarkdown);
      setEditVersion(reqDetail.activeSnapshot.versionLabel);
      setEditSummary('生成结构化 AI 上下文草稿');
      setEditReason('基于 PRD 与方案自动提炼');
      setEditing(true);
      pushToast('ok', '已根据当前 PRD 与方案生成 AI 上下文草稿，确认后可发布新快照');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '生成 AI 上下文失败');
    } finally {
      setGeneratingAi(false);
    }
  }

  async function handleConfirmLatest() {
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/snapshots/${reqDetail.activeSnapshot.id}/confirm`,
        { method: 'POST', body: '{}' },
      );
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
      if (selectedProductId) await refreshProductDetail(selectedProductId);
      pushToast('ok', isZh ? '已签字确认当前不可变快照' : 'Snapshot confirmed');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '签字确认失败');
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
      pushToast('ok', '已复制 Agent 15 分钟只读上下文链接（含 PRD + AI Context + 【采纳】评审摘要）');
      setTimeout(() => setCopiedAgent(false), 2500);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '生成 Agent 上下文链接失败');
    }
  }

  function startOnlineEdit() {
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    setEditDocKey(docKey);
    setEditDraft(reqDetail.documents[docKey] ?? '');
    setEditVersion(reqDetail.activeSnapshot.versionLabel);
    setEditSummary('');
    setEditReason('');
    setEditing(true);
  }

  async function handleSaveOnlineEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/revisions`,
        {
          method: 'POST',
          body: JSON.stringify({
            baseSnapshotId: reqDetail.activeSnapshot.id,
            versionLabel: editVersion.trim() || reqDetail.activeSnapshot.versionLabel,
            changeSummary: editSummary.trim() || `在线更新 ${editDocKey}`,
            changeReason: editReason.trim() || '网页修订',
            edits: { [editDocKey]: editDraft },
          }),
        },
      );
      setEditing(false);
      setSelectedSnapshotId(null);
      await refreshRequirementDetail(reqDetail.requirement.slug, null);
      if (selectedProductId) await refreshProductDetail(selectedProductId);
      pushToast('ok', '已生成新不可变快照（历史版本保持只读，需重新签字确认）');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '提交修订失败');
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!reqDetail || !reqDetail.activeSnapshot || !commentBody.trim()) return;
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({
            targetKind: 'snapshot_section',
            snapshotId: reqDetail.activeSnapshot.id,
            sectionTitle: commentSection || reqDetail.latestSections[0]?.title || 'Overview',
            quote: selectedQuote.slice(0, 500),
            body: commentBody.trim(),
          }),
        },
      );
      setCommentBody('');
      setSelectedQuote('');
      pushToast('ok', '章节评审已发表');
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '发表评审失败');
    }
  }

  async function handleReplyComment(parentId: string) {
    if (!reqDetail || !reqDetail.activeSnapshot || !replyBody.trim()) return;
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/comments`,
        {
          method: 'POST',
          body: JSON.stringify({
            targetKind: 'snapshot_section',
            snapshotId: reqDetail.activeSnapshot.id,
            parentId,
            body: replyBody.trim(),
          }),
        },
      );
      setReplyTargetId(null);
      setReplyBody('');
      pushToast('ok', '已回复评审');
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '回复失败');
    }
  }

  async function handleSaveCommentEdit(commentId: string) {
    if (!reqDetail || !editingCommentBody.trim()) return;
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/comments/${commentId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ body: editingCommentBody.trim() }),
        },
      );
      setEditingCommentId(null);
      setEditingCommentBody('');
      pushToast('ok', '评审内容已更新');
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '更新评审失败');
    }
  }

  async function handleDeleteComment(commentId: string) {
    if (!reqDetail) return;
    try {
      await apiJson(
        `/api/v1/requirements/${encodeURIComponent(reqDetail.requirement.slug)}/comments/${commentId}`,
        { method: 'DELETE' },
      );
      pushToast('ok', '评审已删除');
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '删除评审失败');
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
      pushToast('err', err instanceof Error ? err.message : '更新状态失败');
    }
  }

  async function handleCreateDeliveryPlan() {
    if (!selectedProductId || !reqDetail || !reqDetail.activeSnapshot) return;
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
      pushToast('ok', isZh ? '已生成跨仓 Delivery Plan' : 'Cross-repo Delivery Plan created');
      navigate('/plans');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '派发跨仓计划失败');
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

  // Sync URL query params (?slug=...&tab=...) when navigating from Cmd+K
  useEffect(() => {
    const paramSlug = searchParams.get('slug');
    const paramTab = searchParams.get('tab');
    if (paramSlug && paramSlug !== selectedSlug) {
      setSelectedSlug(paramSlug);
      setSelectedSnapshotId(null);
      setActiveTab('requirements');
    }
    if (paramTab === 'topology' || paramTab === 'guide' || paramTab === 'requirements') {
      setActiveTab(paramTab);
    }
  }, [searchParams]);

  // Linear-style J/K list navigation and 1-4 detail tab switching
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        Boolean(target?.isContentEditable);
      if (isEditable || event.metaKey || event.ctrlKey || event.altKey) return;

      const key = event.key.toLowerCase();
      if ((key === 'j' || key === 'k') && activeTab === 'requirements' && filteredRequirements.length > 0) {
        event.preventDefault();
        const idx = filteredRequirements.findIndex((r) => r.slug === selectedSlug);
        const nextIdx =
          key === 'j'
            ? (idx + 1) % filteredRequirements.length
            : (idx - 1 + filteredRequirements.length) % filteredRequirements.length;
        const nextReq = filteredRequirements[nextIdx];
        if (nextReq) {
          setSelectedSlug(nextReq.slug);
          setSelectedSnapshotId(null);
        }
        return;
      }

      if (activeTab === 'requirements' && reqDetail) {
        if (key === '1') setDetailTab('docs');
        else if (key === '2') setDetailTab('demo');
        else if (key === '3') setDetailTab('defects');
        else if (key === '4') setDetailTab('history');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, filteredRequirements, selectedSlug, reqDetail]);

  function handleSaveCurrentView(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newViewName.trim();
    if (!trimmed) return;
    const next: SavedRequirementView = {
      id: `v-${Date.now()}`,
      name: trimmed,
      searchQuery,
      confirmFilter,
      showArchived,
    };
    const updated = [...savedViews, next];
    setSavedViews(updated);
    try {
      window.localStorage.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // ignore storage quota errors
    }
    setNewViewName('');
    setSavingView(false);
    pushToast('ok', `已保存视图「${trimmed}」`);
  }

  function handleDeleteSavedView(id: string) {
    const updated = savedViews.filter((v) => v.id !== id);
    setSavedViews(updated);
    try {
      window.localStorage.setItem(SAVED_VIEWS_STORAGE_KEY, JSON.stringify(updated));
    } catch {
      // ignore
    }
  }

  function applySavedView(view: SavedRequirementView) {
    setSearchQuery(view.searchQuery);
    setConfirmFilter(view.confirmFilter);
    setShowArchived(view.showArchived);
    pushToast('info', `已切换视图「${view.name}」`);
  }
  const activeDefectCount = (reqDetail?.defects ?? []).filter(
    (d) => d.status === 'open' || d.status === 'in_progress',
  ).length;

  const prototypeFullScreenUrl =
    reqDetail && activeSnap && activeDemo
      ? `/prototype?slug=${encodeURIComponent(reqDetail.requirement.slug)}&snapshotId=${encodeURIComponent(activeSnap.id)}&demo=${encodeURIComponent(activeDemo.path)}`
      : null;

  const markdownHeadingComponents = useMemo(() => {
    const makeHeading = (Tag: 'h1' | 'h2' | 'h3' | 'h4') => {
      return ({ children }: { children?: React.ReactNode }) => {
        const text = extractNodeText(children);
        const id = slugifyHeading(text);
        const isHighlighted = highlightedHeading === id;
        return (
          <Tag
            id={id}
            className={
              isHighlighted
                ? 'rounded bg-amber-500/15 px-1.5 py-0.5 transition-colors duration-300'
                : 'transition-colors duration-300'
            }
          >
            {children}
          </Tag>
        );
      };
    };
    return {
      h1: makeHeading('h1'),
      h2: makeHeading('h2'),
      h3: makeHeading('h3'),
      h4: makeHeading('h4'),
    };
  }, [highlightedHeading]);

  return (
    <div className="mx-auto max-w-[1520px] space-y-4">
      {/* Row 1: Calm Carbon Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <h1 className="text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
            {isZh ? '产品与需求' : 'Products & Requirements'}
          </h1>
          {topology && (
            <span className="font-mono text-[12px] text-[var(--text-muted)]">
              {topology.members.length} repos · {topology.waves.length} waves
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowNewProduct((v) => !v)}
            className={CARBON_BTN_GHOST}
          >
            <Plus className="h-3.5 w-3.5" />
            {isZh ? '新建产品' : 'New Product'}
          </button>
          {selectedProductId && (
            <button
              type="button"
              onClick={() => setShowUploadModal((v) => !v)}
              className={CARBON_BTN_PRIMARY}
            >
              <Upload className="h-3.5 w-3.5" />
              {isZh ? '上传需求包' : 'Upload Package'}
            </button>
          )}
        </div>
      </div>

      {/* Collapsible New Product Form */}
      {showNewProduct && (
        <form
          onSubmit={handleCreateProduct}
          className="grid grid-cols-1 gap-2.5 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] p-3.5 md:grid-cols-4"
        >
          <input
            required
            placeholder="slug (e.g. checkout-suite)"
            value={newProdSlug}
            onChange={(e) => setNewProdSlug(e.target.value)}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] outline-none focus:border-[var(--border-strong)]"
          />
          <input
            required
            placeholder={isZh ? '产品名称' : 'Product Name'}
            value={newProdName}
            onChange={(e) => setNewProdName(e.target.value)}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] outline-none focus:border-[var(--border-strong)]"
          />
          <input
            placeholder={isZh ? '业务线（可选）' : 'Business Line'}
            value={newProdLine}
            onChange={(e) => setNewProdLine(e.target.value)}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] outline-none focus:border-[var(--border-strong)]"
          />
          <div className="flex gap-2">
            <button type="submit" className={`${CARBON_BTN_PRIMARY} flex-1 justify-center`}>
              {isZh ? '保存产品' : 'Create'}
            </button>
            <button
              type="button"
              onClick={() => setShowNewProduct(false)}
              className={CARBON_BTN_GHOST}
            >
              取消
            </button>
          </div>
        </form>
      )}

      {/* Collapsible Upload Package Form */}
      {showUploadModal && (
        <form
          onSubmit={handleUploadPackage}
          className="space-y-3 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
            <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              上传不可变需求包（支持导入 JSON 或在线填写 PRD / 方案 / AI Context / HTML 原型）
            </div>
            <label className={`${CARBON_BTN_GHOST} cursor-pointer`}>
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
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-5">
            <input
              required
              placeholder="slug (e.g. checkout-v1-6)"
              value={uploadSlug}
              onChange={(e) => setUploadSlug(e.target.value)}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] outline-none"
            />
            <input
              required
              placeholder="需求标题"
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] outline-none"
            />
            <input
              required
              placeholder="版本号 (如 v1.6)"
              value={uploadVersion}
              onChange={(e) => setUploadVersion(e.target.value)}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] outline-none"
            />
            <input
              required
              placeholder="变更摘要（必填）"
              value={uploadSummary}
              onChange={(e) => setUploadSummary(e.target.value)}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] outline-none"
            />
            <input
              required
              placeholder="变更原因（必填）"
              value={uploadReason}
              onChange={(e) => setUploadReason(e.target.value)}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px] outline-none"
            />
          </div>
          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
            <textarea
              rows={5}
              value={uploadPrd}
              onChange={(e) => setUploadPrd(e.target.value)}
              placeholder="docs/prd.md (PRD Markdown)"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5 font-mono text-[12px] outline-none"
            />
            <textarea
              rows={5}
              value={uploadAiContext}
              onChange={(e) => setUploadAiContext(e.target.value)}
              placeholder="docs/ai-context.md (结构化 AI Context，支持自动渲染看板)"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5 font-mono text-[12px] outline-none"
            />
            <textarea
              rows={3}
              value={uploadSolution}
              onChange={(e) => setUploadSolution(e.target.value)}
              placeholder="可选：docs/solution.md (方案说明)"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5 font-mono text-[12px] outline-none"
            />
            <textarea
              rows={3}
              value={uploadDemo}
              onChange={(e) => setUploadDemo(e.target.value)}
              placeholder="可选：demo/index.html (交互 HTML 原型源码)"
              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5 font-mono text-[12px] outline-none"
            />
          </div>
          {validateReport && (
            <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 text-[12px]">
              <div
                className={
                  validateReport.ok
                    ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                    : 'font-semibold text-rose-600 dark:text-rose-400'
                }
              >
                {validateReport.ok ? '✓ 预检通过' : '✕ 预检存在阻断错误'}
              </div>
              {validateReport.errors.map((e, i) => (
                <div key={i} className="text-rose-500">
                  • [错误] {e.message}
                </div>
              ))}
              {validateReport.fixes.map((f, i) => (
                <div key={i} className="text-sky-500">
                  • [自动修复] {f.message}
                </div>
              ))}
              {validateReport.warnings.map((w, i) => (
                <div key={i} className="text-amber-500">
                  • [待规范] {w.message}
                </div>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={handleValidatePackage} className={CARBON_BTN_GHOST}>
              上传前预检
            </button>
            <button
              type="button"
              onClick={() => setShowUploadModal(false)}
              className={CARBON_BTN_GHOST}
            >
              取消
            </button>
            <button type="submit" className={CARBON_BTN_PRIMARY}>
              发布不可变快照
            </button>
          </div>
        </form>
      )}

      {/* Row 2: Horizontal Product Switcher Strip + View Mode Tabs (Hairline Bottom Border) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {products.length === 0 ? (
            <span className="text-[12.5px] text-[var(--text-muted)]">
              暂无产品，请点击右上角「新建产品」。
            </span>
          ) : (
            products.map((p) => {
              const active = selectedProductId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedProductId(p.id)}
                  className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-[12.5px] transition ${
                    active
                      ? 'bg-[var(--surface-card)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-default)] shadow-xs'
                      : 'text-[var(--text-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span>{p.name}</span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">
                    {p.memberCount ?? 0}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {topology && (
          <div className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-0.5 text-[12px]">
            <button
              type="button"
              onClick={() => setActiveTab('requirements')}
              className={`rounded px-2.5 py-1 font-medium transition ${
                activeTab === 'requirements'
                  ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              需求工作台 ({requirements.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('topology')}
              className={`rounded px-2.5 py-1 font-medium transition ${
                activeTab === 'topology'
                  ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              多仓拓扑
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('guide')}
              className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-medium transition ${
                activeTab === 'guide'
                  ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              Skill 指南
            </button>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {!topology ? (
        <div className="py-20 text-center text-[13px] text-[var(--text-muted)]">
          请先在上方选择或创建一个产品。
        </div>
      ) : activeTab === 'guide' ? (
        <SkillGuidePanel productId={selectedProductId} />
      ) : activeTab === 'topology' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13.5px] font-semibold text-[var(--text-primary)]">
              拓扑波次视图（Kahn 无环校验）
            </div>
            <form onSubmit={handleAttachRepo} className="flex flex-wrap items-center gap-2">
              <select
                value={attachProjectId}
                onChange={(e) => setAttachProjectId(e.target.value)}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[12px] outline-none"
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
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[12px] outline-none"
              >
                <option value="api-contract">api-contract</option>
                <option value="backend">backend</option>
                <option value="frontend">frontend</option>
                <option value="shared-lib">shared-lib</option>
                <option value="infra">infra</option>
                <option value="monorepo">monorepo</option>
              </select>
              <button type="submit" className={CARBON_BTN_PRIMARY}>
                关联仓库
              </button>
            </form>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {topology.waves.map((wave, idx) => (
              <div
                key={idx}
                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5"
              >
                <div className="mb-2.5 flex items-center gap-1.5 font-mono text-[11.5px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  <Layers className="h-3.5 w-3.5" />
                  Wave {idx + 1}
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {wave.map((pid) => {
                    const member = topology.members.find((m) => m.projectId === pid);
                    const proj = projectMap.get(pid);
                    return (
                      <div key={pid} className="flex items-center justify-between py-2">
                        <span className="truncate font-mono text-[12.5px] text-[var(--text-primary)]">
                          {proj?.forgeRepoId ?? pid.slice(0, 8)}
                        </span>
                        <span className="rounded bg-[var(--surface-canvas)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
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
      ) : (
        /* Flat Carbon Master-Detail Split: 260px Left Rail + 78%+ Right Canvas */
        <div className="flex flex-col overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] lg:min-h-[680px] lg:flex-row">
          {/* Left Rail: Flat Master List */}
          <aside className="flex w-full shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/40 lg:w-[260px] lg:border-b-0 lg:border-r">
            <div className="space-y-2 border-b border-[var(--border-subtle)] p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索需求..."
                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] py-1.5 pl-8 pr-2.5 text-[12px] outline-none focus:border-[var(--border-strong)]"
                />
              </div>
              <div className="flex items-center justify-between gap-1 text-[11px]">
                <div className="inline-flex rounded bg-[var(--surface-card)] p-0.5 ring-1 ring-[var(--border-subtle)]">
                  {(
                    [
                      ['all', '全部'],
                      ['pending', '待确认'],
                      ['confirmed', '已确认'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setConfirmFilter(val)}
                      className={`rounded px-1.5 py-0.5 transition ${
                        confirmFilter === val
                          ? 'bg-[var(--surface-hover)] font-medium text-[var(--text-primary)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => setShowArchived((v) => !v)}
                    title="显示已归档需求"
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                      showArchived
                        ? 'bg-[var(--surface-hover)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Archive className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompactList((v) => !v)}
                    title={compactList ? '切换为标准密度' : '切换为紧凑列表'}
                    className={`inline-flex items-center rounded px-1.5 py-0.5 transition ${
                      compactList
                        ? 'bg-[var(--surface-hover)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Rows3 className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setSavingView((v) => !v)}
                    title="保存当前筛选为自定义视图"
                    className={`inline-flex items-center rounded px-1.5 py-0.5 transition ${
                      savingView
                        ? 'bg-[var(--surface-hover)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Bookmark className="h-3 w-3" />
                  </button>
                </div>
              </div>

              {savingView && (
                <form onSubmit={handleSaveCurrentView} className="flex items-center gap-1 pt-0.5">
                  <input
                    autoFocus
                    value={newViewName}
                    onChange={(e) => setNewViewName(e.target.value)}
                    placeholder="视图名称（如：待签字）"
                    className="min-w-0 flex-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11.5px] outline-none focus:border-[var(--border-strong)]"
                  />
                  <button
                    type="submit"
                    className="rounded bg-zinc-900 px-2 py-1 text-[11px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    保存
                  </button>
                </form>
              )}

              {savedViews.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {savedViews.map((view) => (
                    <span
                      key={view.id}
                      className="group inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-card)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
                    >
                      <button
                        type="button"
                        onClick={() => applySavedView(view)}
                        className="hover:text-[var(--text-primary)]"
                      >
                        {view.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteSavedView(view.id)}
                        title="删除视图"
                        className="text-[var(--text-muted)] opacity-60 hover:text-rose-500 hover:opacity-100"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex-1 divide-y divide-[var(--border-subtle)] overflow-auto">
              {filteredRequirements.length === 0 ? (
                <div className="px-4 py-10 text-center text-[12px] text-[var(--text-muted)]">
                  当前筛选下暂无需求包。
                </div>
              ) : (
                filteredRequirements.map((r) => {
                  const confirmed =
                    r.confirmedSnapshotId !== null && r.confirmedSnapshotId === r.latestSnapshotId;
                  const active = selectedSlug === r.slug;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setSelectedSlug(r.slug);
                        setSelectedSnapshotId(null);
                      }}
                      className={`w-full text-left transition ${
                        compactList ? 'px-3 py-2' : 'px-3.5 py-3'
                      } ${
                        active
                          ? 'bg-[var(--surface-card)] shadow-[inset_2px_0_0_0_var(--text-primary)]'
                          : 'hover:bg-[var(--surface-hover)]/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          {compactList && (
                            <span
                              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                r.status === 'archived'
                                  ? 'bg-zinc-400'
                                  : confirmed
                                    ? 'bg-emerald-500'
                                    : 'bg-amber-500'
                              }`}
                            />
                          )}
                          <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                            {r.notes || r.slug}
                          </span>
                        </span>
                        <span className="shrink-0 font-mono text-[11px] text-[var(--text-muted)]">
                          {r.latestVersionLabel ?? 'draft'}
                        </span>
                      </div>
                      {!compactList && (
                        <div className="mt-1.5 flex items-center justify-between text-[11px]">
                          <span className="truncate font-mono text-[var(--text-muted)]">
                            {r.slug}
                          </span>
                          <span className="inline-flex shrink-0 items-center gap-1 text-[var(--text-muted)]">
                            <span
                              className={`h-1.5 w-1.5 rounded-full ${
                                r.status === 'archived'
                                  ? 'bg-zinc-400'
                                  : confirmed
                                    ? 'bg-emerald-500'
                                    : 'bg-amber-500'
                              }`}
                            />
                            {r.status === 'archived'
                              ? '已归档'
                              : confirmed
                                ? '已确认'
                                : '待确认'}
                          </span>
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* Right Main Workbench Canvas (78%+ width) */}
          <section className="flex min-w-0 flex-1 flex-col">
            {reqDetail ? (
              <>
                {/* Flat Requirement Header */}
                <div className="space-y-2.5 border-b border-[var(--border-subtle)] px-5 py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                          {reqDetail.requirement.notes || reqDetail.requirement.slug}
                        </h2>
                        <select
                          value={activeSnap?.id ?? ''}
                          onChange={(e) => setSelectedSnapshotId(e.target.value)}
                          className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-0.5 font-mono text-[11.5px] text-[var(--text-primary)] outline-none"
                        >
                          {reqDetail.snapshots.map((s, idx) => (
                            <option key={s.id} value={s.id}>
                              {s.versionLabel} ({s.id.slice(0, 6)})
                              {idx === 0 ? ' · 最新' : ''}
                            </option>
                          ))}
                        </select>
                        <select
                          value={reqDetail.requirement.status}
                          onChange={(e) =>
                            void handleUpdateRequirementMeta({ status: e.target.value })
                          }
                          title="更新需求状态"
                          className="rounded-md border border-[var(--border-subtle)] bg-transparent px-2 py-0.5 text-[11.5px] text-[var(--text-secondary)] outline-none hover:border-[var(--border-default)]"
                        >
                          {REQ_STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {activeSnap && activeSnap.warnings.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setWarningsOpen((v) => !v)}
                            className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            待规范 ({activeSnap.warnings.length})
                          </button>
                        )}
                      </div>
                      {activeSnap && (
                        <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[11px] text-[var(--text-muted)]">
                          <span>SHA {activeSnap.snapshotSha.slice(0, 12)}</span>
                          <span className="font-sans">{activeSnap.changeSummary}</span>
                        </div>
                      )}
                    </div>

                    {/* Action Bar: 1 Carbon Primary CTA + Calm Ghost Secondary Actions */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setNotesOpen((v) => !v)}
                        title="编辑需求备注"
                        className={CARBON_BTN_GHOST}
                      >
                        <StickyNote className="h-3.5 w-3.5" />
                        备注
                      </button>
                      <button
                        type="button"
                        onClick={handleCopyForAgent}
                        className={CARBON_BTN_GHOST}
                      >
                        {copiedAgent ? (
                          <Check className="h-3.5 w-3.5 text-emerald-500" />
                        ) : (
                          <Bot className="h-3.5 w-3.5" />
                        )}
                        复制给 Agent
                      </button>
                      <button
                        type="button"
                        onClick={startOnlineEdit}
                        className={CARBON_BTN_GHOST}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                        在线编辑
                      </button>
                      {!isConfirmed ? (
                        <button
                          type="button"
                          onClick={handleConfirmLatest}
                          className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/35 bg-emerald-500/8 px-2.5 py-1.5 text-[12px] font-medium text-emerald-700 transition hover:bg-emerald-500/15 dark:text-emerald-300"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          签字确认
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1.5 text-[12px] font-medium text-emerald-700 dark:text-emerald-300">
                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                          已确认 ({reqDetail.confirmations.length})
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={handleCreateDeliveryPlan}
                        className={CARBON_BTN_PRIMARY}
                      >
                        <Rocket className="h-3.5 w-3.5" />
                        派发跨仓计划
                      </button>
                    </div>
                  </div>

                  {/* Expandable Warnings Drawer (Gap #6) */}
                  {warningsOpen && activeSnap && activeSnap.warnings.length > 0 && (
                    <div className="rounded-md border border-amber-500/25 bg-amber-500/5 px-3.5 py-2.5 text-[12px]">
                      <div className="mb-1 flex items-center justify-between font-medium text-amber-700 dark:text-amber-300">
                        <span>快照规范化提示（不阻断发布，建议后续补齐）</span>
                        <button type="button" onClick={() => setWarningsOpen(false)}>
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <ul className="space-y-0.5 text-[var(--text-secondary)]">
                        {activeSnap.warnings.map((w, idx) => (
                          <li key={idx}>
                            • {String(w.message ?? w.code ?? JSON.stringify(w))}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Inline Notes / Archive Editor (Gap #2) */}
                  {notesOpen && (
                    <div className="flex flex-wrap items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2.5">
                      <input
                        value={notesDraft}
                        onChange={(e) => setNotesDraft(e.target.value)}
                        placeholder="输入需求标题或交付备注..."
                        className="min-w-[240px] flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1 text-[12.5px] outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handleUpdateRequirementMeta({ notes: notesDraft })}
                        className={CARBON_BTN_PRIMARY}
                      >
                        保存备注
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleUpdateRequirementMeta({
                            status:
                              reqDetail.requirement.status === 'archived' ? 'in_review' : 'archived',
                          })
                        }
                        className={CARBON_BTN_GHOST}
                      >
                        <Archive className="h-3.5 w-3.5" />
                        {reqDetail.requirement.status === 'archived' ? '取消归档' : '归档需求'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Underline Detail Tab Bar */}
                <div className="flex items-center gap-5 border-b border-[var(--border-subtle)] px-5 text-[12.5px]">
                  {(
                    [
                      ['docs', FileText, '文档与评审'],
                      ['demo', Eye, `原型预览 (${reqDetail.demos.length})`],
                      ['defects', Bug, `缺陷清单 (${activeDefectCount}/${reqDetail.defects.length})`],
                      ['history', History, `版本历史与对比 (${reqDetail.snapshots.length})`],
                    ] as const
                  ).map(([key, Icon, label]) => {
                    const active = detailTab === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setDetailTab(key)}
                        className={`inline-flex items-center gap-1.5 border-b-2 py-2.5 transition ${
                          active
                            ? 'border-[var(--text-primary)] font-medium text-[var(--text-primary)]'
                            : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {label}
                      </button>
                    );
                  })}
                </div>

                {/* Online Editor Panel */}
                {editing && (
                  <form
                    onSubmit={handleSaveOnlineEdit}
                    className="space-y-3 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]/70 px-5 py-4"
                  >
                    <div className="flex items-center justify-between text-[13px] font-semibold text-[var(--text-primary)]">
                      <span>
                        在线修订（
                        {editDocKey === 'prd'
                          ? 'PRD'
                          : editDocKey === 'solution'
                            ? '方案'
                            : 'AI 上下文'}
                        ）— 提交后生成新不可变快照
                      </span>
                      <button
                        type="button"
                        onClick={() => setEditing(false)}
                        className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                      <input
                        value={editVersion}
                        onChange={(e) => setEditVersion(e.target.value)}
                        placeholder="版本号（默认保留）"
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[12.5px] outline-none"
                      />
                      <input
                        required
                        value={editSummary}
                        onChange={(e) => setEditSummary(e.target.value)}
                        placeholder="变更摘要（必填）"
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[12.5px] outline-none"
                      />
                      <input
                        required
                        value={editReason}
                        onChange={(e) => setEditReason(e.target.value)}
                        placeholder="变更原因（必填）"
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[12.5px] outline-none"
                      />
                    </div>
                    <textarea
                      rows={10}
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3 font-mono text-[12px] outline-none"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditing(false)}
                        className={CARBON_BTN_GHOST}
                      >
                        取消
                      </button>
                      <button type="submit" className={CARBON_BTN_PRIMARY}>
                        提交生成新快照
                      </button>
                    </div>
                  </form>
                )}

                {/* TAB 1: Docs + AI Context Board + Outline + Section Reviews */}
                {detailTab === 'docs' && (
                  <div className="flex flex-1 flex-col xl:flex-row">
                    {/* Document Reading Canvas */}
                    <div className="flex min-w-0 flex-1 flex-col p-5">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-0.5 text-[12px]">
                          {(['prd', 'solution', 'aiContext'] as DocKey[]).map((k) => (
                            <button
                              key={k}
                              type="button"
                              onClick={() => setDocKey(k)}
                              className={`rounded px-2.5 py-1 font-medium transition ${
                                docKey === k
                                  ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs'
                                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              {k === 'prd' ? 'PRD' : k === 'solution' ? '方案' : 'AI 上下文'}
                            </button>
                          ))}
                        </div>

                        <div className="flex items-center gap-2">
                          {docKey === 'aiContext' && (
                            <button
                              type="button"
                              disabled={generatingAi}
                              onClick={handleGenerateAiContext}
                              className={CARBON_BTN_GHOST}
                            >
                              <Sparkles className="h-3.5 w-3.5" />
                              {generatingAi ? '生成中…' : 'AI 生成草稿'}
                            </button>
                          )}
                          {docKey === 'aiContext' && parsedAiBoard && (
                            <div className="inline-flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-0.5 text-[11.5px]">
                              <button
                                type="button"
                                onClick={() => setAiView('board')}
                                className={`rounded px-2 py-0.5 ${
                                  aiView === 'board'
                                    ? 'bg-[var(--surface-card)] font-medium text-[var(--text-primary)]'
                                    : 'text-[var(--text-muted)]'
                                }`}
                              >
                                结构化看板
                              </button>
                              <button
                                type="button"
                                onClick={() => setAiView('source')}
                                className={`rounded px-2 py-0.5 ${
                                  aiView === 'source'
                                    ? 'bg-[var(--surface-card)] font-medium text-[var(--text-primary)]'
                                    : 'text-[var(--text-muted)]'
                                }`}
                              >
                                Markdown 原文
                              </button>
                            </div>
                          )}
                        </div>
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
                          ref={docContainerRef}
                          onMouseUp={handleTextSelection}
                          className="prose prose-sm max-h-[580px] max-w-none flex-1 overflow-auto rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)]/40 px-6 py-5 text-[13.5px] leading-relaxed text-[var(--text-primary)] dark:prose-invert"
                        >
                          {activeDocText ? (
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={markdownHeadingComponents}
                            >
                              {activeDocText}
                            </ReactMarkdown>
                          ) : (
                            <p className="text-[var(--text-muted)]">
                              当前快照未包含该文档，可点击右上角「在线编辑」或「AI 生成草稿」补充。
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Right Rail: Section Reviews & Document Outline */}
                    <aside className="flex w-full shrink-0 flex-col border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/30 p-4 xl:w-[320px] xl:border-l xl:border-t-0">
                      <div className="mb-3 inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] p-0.5 text-[12px]">
                        <button
                          type="button"
                          onClick={() => setRightRail('reviews')}
                          className={`flex-1 inline-flex items-center justify-center gap-1 rounded py-1 font-medium ${
                            rightRail === 'reviews'
                              ? 'bg-[var(--surface-hover)] text-[var(--text-primary)]'
                              : 'text-[var(--text-muted)]'
                          }`}
                        >
                          <MessageSquare className="h-3.5 w-3.5" /> 评审 ({topComments.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setRightRail('outline')}
                          className={`flex-1 inline-flex items-center justify-center gap-1 rounded py-1 font-medium ${
                            rightRail === 'outline'
                              ? 'bg-[var(--surface-hover)] text-[var(--text-primary)]'
                              : 'text-[var(--text-muted)]'
                          }`}
                        >
                          <List className="h-3.5 w-3.5" /> 目录 ({reqDetail.latestSections.length})
                        </button>
                      </div>

                      {rightRail === 'outline' ? (
                        <div className="space-y-0.5 overflow-auto">
                          {reqDetail.latestSections.map((sec) => (
                            <button
                              key={sec.anchor}
                              type="button"
                              onClick={() => {
                                setCommentSection(sec.title);
                                scrollToSection(sec.title);
                              }}
                              className="block w-full truncate rounded px-2.5 py-1.5 text-left text-[12.5px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                              style={{ paddingLeft: `${(sec.level - 1) * 12 + 10}px` }}
                            >
                              {sec.title}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="flex flex-1 flex-col space-y-3">
                          <div className="flex items-center justify-between text-[11.5px]">
                            <div className="flex gap-1">
                              {(['open', 'resolved', 'all'] as const).map((f) => (
                                <button
                                  key={f}
                                  type="button"
                                  onClick={() => setCommentFilter(f)}
                                  className={`rounded px-2 py-0.5 ${
                                    commentFilter === f
                                      ? 'bg-[var(--surface-card)] font-medium text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
                                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                  }`}
                                >
                                  {f === 'open' ? '待处理' : f === 'resolved' ? '已解决' : '全部'}
                                </button>
                              ))}
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setCommentBody((b) => (b.startsWith('【采纳】') ? b : `【采纳】${b}`))
                              }
                              className="text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                            >
                              + 【采纳】
                            </button>
                          </div>

                          <form onSubmit={handleAddComment} className="space-y-2">
                            {selectedQuote && (
                              <div className="flex items-start justify-between gap-2 rounded border-l-2 border-[var(--text-primary)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[11.5px] text-[var(--text-muted)]">
                                <span className="line-clamp-2">“{selectedQuote}”</span>
                                <button type="button" onClick={() => setSelectedQuote('')}>
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            )}
                            <select
                              value={commentSection}
                              onChange={(e) => setCommentSection(e.target.value)}
                              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[12px] outline-none"
                            >
                              <option value="">关联章节（划词自动引用）</option>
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
                              placeholder="填写评审意见（划选正文可自动引用）..."
                              className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2 text-[12px] outline-none focus:border-[var(--border-strong)]"
                            />
                            <button
                              type="submit"
                              className={`${CARBON_BTN_PRIMARY} w-full justify-center`}
                            >
                              发表章节评审
                            </button>
                          </form>

                          <div className="max-h-[360px] space-y-2 overflow-auto">
                            {visibleComments.map((c) => {
                              const replies = repliesByParent.get(c.id) ?? [];
                              const isEditing = editingCommentId === c.id;
                              return (
                                <div
                                  key={c.id}
                                  className="space-y-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2.5 text-[12px]"
                                >
                                  <div className="flex items-center justify-between gap-1 text-[11px] text-[var(--text-muted)]">
                                    <button
                                      type="button"
                                      onClick={() => scrollToSection(c.sectionTitle)}
                                      title="点击定位到对应章节"
                                      className="truncate text-left font-medium hover:text-[var(--text-primary)] hover:underline"
                                    >
                                      § {c.sectionTitle ?? 'General'}
                                    </button>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => handleToggleResolve(c)}
                                        className="hover:text-[var(--text-primary)] hover:underline"
                                      >
                                        {c.resolved ? '重开' : '解决'}
                                      </button>
                                      <button
                                        type="button"
                                        title="编辑"
                                        onClick={() => {
                                          setEditingCommentId(c.id);
                                          setEditingCommentBody(c.body);
                                        }}
                                        className="hover:text-[var(--text-primary)]"
                                      >
                                        <Pencil className="h-3 w-3" />
                                      </button>
                                      <button
                                        type="button"
                                        title="删除"
                                        onClick={() => handleDeleteComment(c.id)}
                                        className="hover:text-rose-500"
                                      >
                                        <Trash2 className="h-3 w-3" />
                                      </button>
                                    </div>
                                  </div>
                                  {c.quote && (
                                    <button
                                      type="button"
                                      onClick={() => scrollToSection(c.sectionTitle)}
                                      className="block w-full border-l-2 border-[var(--border-default)] pl-2 text-left text-[11.5px] italic text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    >
                                      {c.quote}
                                    </button>
                                  )}
                                  {isEditing ? (
                                    <div className="space-y-1.5">
                                      <textarea
                                        rows={2}
                                        value={editingCommentBody}
                                        onChange={(e) => setEditingCommentBody(e.target.value)}
                                        className="w-full rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-1.5 text-[12px] outline-none"
                                      />
                                      <div className="flex justify-end gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => setEditingCommentId(null)}
                                          className="text-[11px] text-[var(--text-muted)]"
                                        >
                                          取消
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleSaveCommentEdit(c.id)}
                                          className="rounded bg-zinc-900 px-2 py-0.5 text-[11px] text-white dark:bg-zinc-100 dark:text-zinc-950"
                                        >
                                          保存
                                        </button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className="whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">
                                      {c.body}
                                    </div>
                                  )}

                                  {replies.length > 0 && (
                                    <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2">
                                      {replies.map((r) => (
                                        <div
                                          key={r.id}
                                          className="flex items-start justify-between gap-2 rounded bg-[var(--surface-canvas)] px-2 py-1.5 text-[11.5px] text-[var(--text-primary)]"
                                        >
                                          <span>↳ {r.body}</span>
                                          <button
                                            type="button"
                                            title="删除回复"
                                            onClick={() => handleDeleteComment(r.id)}
                                            className="shrink-0 text-[var(--text-muted)] hover:text-rose-500"
                                          >
                                            <Trash2 className="h-3 w-3" />
                                          </button>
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
                                        className="flex-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-1 text-[11.5px] outline-none"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => handleReplyComment(c.id)}
                                        className="rounded bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-950"
                                      >
                                        发送
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setReplyTargetId(c.id)}
                                      className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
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
                    </aside>
                  </div>
                )}

                {/* TAB 2: Multi-Demo Prototype Viewer */}
                {detailTab === 'demo' && (
                  <div className="space-y-3 p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {reqDetail.demos.map((demo) => (
                          <button
                            key={demo.path}
                            type="button"
                            onClick={() => setSelectedDemoPath(demo.path)}
                            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] transition ${
                              activeDemo?.path === demo.path
                                ? 'bg-[var(--surface-hover)] font-medium text-[var(--text-primary)]'
                                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            <span className="rounded bg-[var(--surface-canvas)] px-1 font-mono text-[10px] uppercase text-[var(--text-muted)]">
                              {demo.kind === 'b_end' ? 'B端' : demo.kind === 'c_end' ? 'C端' : 'HTML'}
                            </span>
                            {demo.name}
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-0.5">
                          {(
                            [
                              ['desktop', Monitor, '桌面 100%'],
                              ['tablet', Tablet, '平板 1024px'],
                              ['mobile', Smartphone, '手机 390px'],
                            ] as const
                          ).map(([vp, Icon, title]) => (
                            <button
                              key={vp}
                              type="button"
                              onClick={() => setDemoViewport(vp)}
                              className={`rounded p-1.5 ${
                                demoViewport === vp
                                  ? 'bg-[var(--surface-card)] text-[var(--text-primary)] shadow-xs'
                                  : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                              }`}
                              title={title}
                            >
                              <Icon className="h-3.5 w-3.5" />
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setDemoReloadKey((k) => k + 1)}
                          className={CARBON_BTN_GHOST}
                          title="刷新原型"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        {prototypeFullScreenUrl && (
                          <a
                            href={prototypeFullScreenUrl}
                            target="_blank"
                            rel="noreferrer"
                            className={CARBON_BTN_GHOST}
                          >
                            <ExternalLink className="h-3.5 w-3.5" /> 新窗口全屏
                          </a>
                        )}
                      </div>
                    </div>

                    {activeDemo?.previewUrl ? (
                      <div className="flex justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3">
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
                          className="h-[560px] rounded-md border border-[var(--border-subtle)] bg-white shadow-xs transition-all"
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
                  <div className="p-5">
                    <DefectsWorkbench
                      slug={reqDetail.requirement.slug}
                      defects={reqDetail.defects}
                      onChanged={() =>
                        refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId)
                      }
                    />
                  </div>
                )}

                {/* TAB 4: Version History & Snapshot Diff */}
                {detailTab === 'history' && (
                  <div className="space-y-5 p-5">
                    <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)]">
                      {reqDetail.snapshots.map((snap, idx) => (
                        <div
                          key={snap.id}
                          className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[12.5px]"
                        >
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-semibold text-[var(--text-primary)]">
                                {snap.versionLabel}
                              </span>
                              <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                {snap.snapshotSha.slice(0, 12)}
                              </span>
                              {idx === 0 && (
                                <span className="rounded bg-[var(--surface-canvas)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                                  最新
                                </span>
                              )}
                              {reqDetail.requirement.confirmedSnapshotId === snap.id && (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                                  已确认
                                </span>
                              )}
                              {snap.warnings.length > 0 && (
                                <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] text-amber-600 dark:text-amber-400">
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
                            className={CARBON_BTN_GHOST}
                          >
                            查看快照
                          </button>
                        </div>
                      ))}
                    </div>

                    {reqDetail.snapshots.length >= 2 && (
                      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                            <span className="font-medium text-[var(--text-primary)]">版本对比</span>
                            <select
                              value={compareFromId}
                              onChange={(e) => setCompareFromId(e.target.value)}
                              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-1 font-mono text-[11.5px] outline-none"
                            >
                              {reqDetail.snapshots.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.versionLabel} ({s.id.slice(0, 6)})
                                </option>
                              ))}
                            </select>
                            <span className="text-[var(--text-muted)]">→</span>
                            <select
                              value={compareToId}
                              onChange={(e) => setCompareToId(e.target.value)}
                              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2 py-1 font-mono text-[11.5px] outline-none"
                            >
                              {reqDetail.snapshots.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.versionLabel} ({s.id.slice(0, 6)})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-0.5 text-[11.5px]">
                            {(['prd', 'solution', 'aiContext'] as DocKey[]).map((k) => (
                              <button
                                key={k}
                                type="button"
                                onClick={() => setDiffDocKey(k)}
                                className={`rounded px-2 py-0.5 ${
                                  diffDocKey === k
                                    ? 'bg-[var(--surface-card)] font-medium text-[var(--text-primary)]'
                                    : 'text-[var(--text-muted)]'
                                }`}
                              >
                                {k === 'prd' ? 'PRD' : k === 'solution' ? '方案' : 'AI 上下文'}
                              </button>
                            ))}
                          </div>
                        </div>
                        {compareDocs && (
                          <DocumentDiffView
                            beforeLabel={
                              reqDetail.snapshots.find((s) => s.id === compareFromId)
                                ?.versionLabel ?? '旧版'
                            }
                            afterLabel={
                              reqDetail.snapshots.find((s) => s.id === compareToId)?.versionLabel ??
                              '新版'
                            }
                            beforeText={compareDocs.before[diffDocKey]}
                            afterText={compareDocs.after[diffDocKey]}
                          />
                        )}
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center py-20 text-[13px] text-[var(--text-muted)]">
                <GitBranch className="mb-2 h-5 w-5 opacity-40" />
                从左侧选择一条需求包，或点击右上角「上传需求包」开始。
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
