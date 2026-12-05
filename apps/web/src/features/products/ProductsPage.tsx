import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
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
  Search,
  Smartphone,
  Sparkles,
  StickyNote,
  Tablet,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { EmptyState } from '../../components/ui/EmptyState';
import { Modal } from '../../components/ui/Modal';
import { useToast } from '../../components/ui/Toast';
import { useI18n } from '../../lib/i18n';
import type {
  Product,
  ProductContractKind,
  ProductRepoEdgeInput,
  ProductRepoRole,
  ProductTopology,
  RequirementComment,
  RequirementDetail,
  RequirementPackageFileInput,
  RequirementPackageInput,
  RequirementRevisionInput,
  RequirementSummary,
  UpdateRequirementInput,
} from '../../lib/types';
import { useWorkspace } from '../../lib/workspace';
import { AiContextBoardView } from './AiContextBoardView';
import { AI_CONTEXT_TEMPLATE, parseAiContext } from './aiContextParser';
import { DefectsWorkbench, type DefectRecord } from './DefectsWorkbench';
import { DocumentDiffView } from './DocumentDiffView';
import { SkillGuidePanel } from './SkillGuidePanel';

type SectionComment = RequirementComment;

type DocKey = 'prd' | 'solution' | 'aiContext';
type UnifiedSurfaceTab = 'prd' | 'solution' | 'aiContext' | 'demo' | 'defects' | 'history';

interface SavedRequirementView {
  id: string;
  name: string;
  searchQuery: string;
  confirmFilter: 'all' | 'pending' | 'confirmed';
  showArchived: boolean;
}

const MAX_PROTO_STORAGE_KEYS = 100;
const MAX_PROTO_STORAGE_BYTES = 1024 * 1024;
const SAVED_VIEWS_STORAGE_KEY = 'aidevos_products_saved_views_v1';

const REQ_STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'draft', label: '草稿' },
  { value: 'in_review', label: '评审中' },
  { value: 'confirmed', label: '已确认' },
  { value: 'in_delivery', label: '交付中' },
  { value: 'delivered', label: '已交付' },
  { value: 'archived', label: '已归档' },
];

const FIELD_CLS =
  'rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-2.5 py-1.5 text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--border-focus)]';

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

export function parseContractPathsInput(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(',')
        .map((path) => path.trim())
        .filter(Boolean),
    ),
  );
}

export function buildProductRepoEdgePayload(
  edges: Array<Pick<ProductRepoEdgeInput, 'upstreamProjectId' | 'downstreamProjectId'> & {
    contractKind: string;
  }>,
): ProductRepoEdgeInput[] {
  const contractKinds = new Set<string>([
    'openapi',
    'protobuf',
    'ts-types',
    'schema',
    'sdk',
    'api',
    'infra',
  ]);
  return edges
    .filter(
      (edge) =>
        edge.upstreamProjectId.trim() &&
        edge.downstreamProjectId.trim() &&
        edge.upstreamProjectId.trim() !== edge.downstreamProjectId.trim() &&
        contractKinds.has(edge.contractKind),
    )
    .map((edge) => ({
      upstreamProjectId: edge.upstreamProjectId.trim(),
      downstreamProjectId: edge.downstreamProjectId.trim(),
      contractKind: edge.contractKind as ProductContractKind,
    }));
}

export function ProductsPage(): React.ReactElement {
  const { isZh } = useI18n();
  const { api, projects } = useWorkspace();
  const { pushToast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [products, setProducts] = useState<Product[]>([]);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(
    () => searchParams.get('productId'),
  );
  const selectedProductIdRef = useRef(selectedProductId);
  const [topology, setTopology] = useState<ProductTopology | null>(null);
  const [loadedTopologyProductId, setLoadedTopologyProductId] = useState<string | null>(null);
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
  const [surfaceTab, setSurfaceTab] = useState<UnifiedSurfaceTab>('prd');
  const [aiView, setAiView] = useState<'board' | 'source'>('board');
  const [commentFilter, setCommentFilter] = useState<'open' | 'resolved' | 'all'>('open');

  // List filters & Saved Views
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmFilter, setConfirmFilter] = useState<'all' | 'pending' | 'confirmed'>('all');
  const [showArchived, setShowArchived] = useState(false);
  const [savedViews, setSavedViews] = useState<SavedRequirementView[]>(loadSavedViews);
  const [savingView, setSavingView] = useState(false);
  const [newViewName, setNewViewName] = useState('');

  // Prototype viewer
  const [selectedDemoPath, setSelectedDemoPath] = useState<string | null>(null);
  const [demoViewport, setDemoViewport] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [demoReloadKey, setDemoReloadKey] = useState(0);

  // Version Diff
  const [compareFromId, setCompareFromId] = useState<string>('');
  const [compareToId, setCompareToId] = useState<string>('');
  const [compareDocs, setCompareDocs] = useState<{
    before: RequirementDetail['documents'];
    after: RequirementDetail['documents'];
  } | null>(null);
  const [diffDocKey, setDiffDocKey] = useState<DocKey>('prd');

  // Modals
  const [showNewProduct, setShowNewProduct] = useState(false);
  const [newProdSlug, setNewProdSlug] = useState('');
  const [newProdName, setNewProdName] = useState('');
  const [newProdLine, setNewProdLine] = useState('');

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

  const [editing, setEditing] = useState(false);
  const [editDocKey, setEditDocKey] = useState<DocKey>('prd');
  const [editDraft, setEditDraft] = useState('');
  const [editVersion, setEditVersion] = useState('');
  const [editSummary, setEditSummary] = useState('');
  const [editReason, setEditReason] = useState('');
  const [generatingAi, setGeneratingAi] = useState(false);

  const [notesOpen, setNotesOpen] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [warningsOpen, setWarningsOpen] = useState(false);
  const [highlightedHeading, setHighlightedHeading] = useState<string | null>(null);
  const [copiedAgent, setCopiedAgent] = useState(false);

  // Topology attach repo
  const [attachProjectId, setAttachProjectId] = useState('');
  const [attachRole, setAttachRole] = useState<ProductRepoRole>('backend');
  const [attachContractPaths, setAttachContractPaths] = useState('');
  const [edgeDrafts, setEdgeDrafts] = useState<ProductRepoEdgeInput[]>([]);
  const [showProductEditor, setShowProductEditor] = useState(false);
  const [productDraft, setProductDraft] = useState({
    slug: '',
    name: '',
    businessLine: '',
    archived: false,
  });

  // Comments & Replies
  const [selectedQuote, setSelectedQuote] = useState('');
  const [commentSection, setCommentSection] = useState('');
  const [commentBody, setCommentBody] = useState('');
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState('');

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const docContainerRef = useRef<HTMLDivElement | null>(null);
  const commentsBoxRef = useRef<HTMLDivElement | null>(null);
  const protoStoreRef = useRef<Map<string, Record<string, string>>>(new Map());
  const topologyRequestSequenceRef = useRef(0);

  const selectProductId = useCallback((productId: string | null) => {
    selectedProductIdRef.current = productId;
    setSelectedProductId(productId);
  }, []);

  const activeDocKey: DocKey =
    surfaceTab === 'solution' || surfaceTab === 'aiContext' ? surfaceTab : 'prd';

  // Sandboxed iframe storage shim host listener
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
      const items = await api.listProducts({ includeArchived: true });
      setProducts(items);
      if (!selectedProductId && items.length > 0) {
        selectProductId(items[0]!.id);
      }
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '加载产品列表失败');
    }
  }

  async function refreshProductDetail(productId: string) {
    const requestSequence = ++topologyRequestSequenceRef.current;
    setLoadedTopologyProductId(null);
    try {
      const [topo, reqs] = await Promise.all([
        api.getProduct(productId),
        api.listRequirements({
          productId,
          q: searchQuery,
          includeArchived: showArchived,
        }),
      ]);
      if (
        requestSequence !== topologyRequestSequenceRef.current ||
        selectedProductIdRef.current !== productId
      ) {
        return;
      }
      setTopology(topo);
      setRequirements(reqs);
      setLoadedTopologyProductId(productId);
    } catch (err) {
      if (
        requestSequence !== topologyRequestSequenceRef.current ||
        selectedProductIdRef.current !== productId
      ) {
        return;
      }
      pushToast('err', err instanceof Error ? err.message : '加载产品详情失败');
    }
  }

  async function refreshRequirementDetail(slug: string, snapshotId?: string | null) {
    try {
      const detail = await api.getRequirement(slug, snapshotId);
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
      setTopology(null);
      setRequirements([]);
      setEdgeDrafts([]);
      void refreshProductDetail(selectedProductId);
    } else {
      topologyRequestSequenceRef.current += 1;
      setTopology(null);
      setRequirements([]);
      setLoadedTopologyProductId(null);
      setEdgeDrafts([]);
    }
  }, [selectedProductId, searchQuery, showArchived]);

  useEffect(() => {
    setEdgeDrafts(
      (topology?.edges ?? []).map((edge) => ({
        upstreamProjectId: edge.upstreamProjectId,
        downstreamProjectId: edge.downstreamProjectId,
        contractKind: edge.contractKind,
      })),
    );
  }, [topology]);

  useEffect(() => {
    if (selectedSlug) {
      void refreshRequirementDetail(selectedSlug, selectedSnapshotId);
    } else {
      setReqDetail(null);
    }
  }, [selectedSlug, selectedSnapshotId]);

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

  useEffect(() => {
    if (surfaceTab !== 'history' || !selectedSlug || !compareFromId || !compareToId) return;
    Promise.all([
      api.getRequirement(selectedSlug, compareFromId),
      api.getRequirement(selectedSlug, compareToId),
    ])
      .then(([before, after]) =>
        setCompareDocs({ before: before.documents, after: after.documents }),
      )
      .catch(() => setCompareDocs(null));
  }, [surfaceTab, selectedSlug, compareFromId, compareToId]);

  const activeDocText = reqDetail?.documents[activeDocKey] ?? '';
  const parsedAiBoard = useMemo(
    () => (surfaceTab === 'aiContext' ? parseAiContext(activeDocText) : null),
    [surfaceTab, activeDocText],
  );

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

  function openRequirement(slug: string) {
    setSelectedSlug(slug);
    setSelectedSnapshotId(null);
    setSurfaceTab('prd');
    const next = new URLSearchParams(searchParams);
    next.set('slug', slug);
    next.delete('tab');
    setSearchParams(next, { replace: true });
  }

  function backToList() {
    setSelectedSlug(null);
    setSelectedSnapshotId(null);
    const next = new URLSearchParams(searchParams);
    next.delete('slug');
    setSearchParams(next, { replace: true });
  }

  function scrollToSection(sectionTitle: string | null) {
    if (!sectionTitle) return;
    if (surfaceTab !== 'prd' && surfaceTab !== 'solution' && surfaceTab !== 'aiContext') {
      setSurfaceTab('prd');
    }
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

  function buildUploadPayload(): RequirementPackageInput {
    if (!selectedProductId) throw new Error('请选择产品');
    const files: RequirementPackageFileInput[] = [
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
    } satisfies RequirementPackageInput;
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
      const report = await api.validateRequirementPackage(buildUploadPayload());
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
      await api.uploadRequirementPackage(payload);
      setShowUploadModal(false);
      setValidateReport(null);
      await refreshProductDetail(selectedProductId);
      openRequirement(payload.slug);
      pushToast('ok', isZh ? '不可变需求包快照已发布' : 'Requirement package snapshot published');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '上传需求包失败');
    }
  }

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await api.createProduct({
        slug: newProdSlug.trim().toLowerCase(),
        name: newProdName.trim(),
        businessLine: newProdLine.trim(),
      });
      setShowNewProduct(false);
      setNewProdSlug('');
      setNewProdName('');
      setNewProdLine('');
      await refreshProducts();
      selectProductId(created.id);
      backToList();
      pushToast('ok', isZh ? `已创建产品 ${created.name}` : `Created product ${created.name}`);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '创建产品失败');
    }
  }

  async function handleAttachRepo(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId || !attachProjectId) return;
    try {
      await api.upsertProductProject(selectedProductId, attachProjectId, {
        repoRole: attachRole,
        contractPaths: parseContractPathsInput(attachContractPaths),
      });
      await refreshProductDetail(selectedProductId);
      setAttachProjectId('');
      setAttachRole('backend');
      setAttachContractPaths('');
      pushToast('ok', isZh ? '已关联仓库至产品拓扑' : 'Attached repository to product topology');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '关联仓库失败');
    }
  }

  function editAttachedRepo(projectId: string) {
    const member = topology?.members.find((item) => item.projectId === projectId);
    if (!member) return;
    setAttachProjectId(member.projectId);
    setAttachRole(member.repoRole);
    setAttachContractPaths(member.contractPaths.join(', '));
  }

  function openProductEditor() {
    if (!topology) return;
    setProductDraft({
      slug: topology.product.slug,
      name: topology.product.name,
      businessLine: topology.product.businessLine,
      archived: topology.product.archived,
    });
    setShowProductEditor(true);
  }

  async function handleUpdateProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProductId) return;
    try {
      await api.updateProduct(selectedProductId, {
        slug: productDraft.slug.trim().toLowerCase(),
        name: productDraft.name.trim(),
        businessLine: productDraft.businessLine.trim(),
        archived: productDraft.archived,
      });
      setShowProductEditor(false);
      await Promise.all([refreshProducts(), refreshProductDetail(selectedProductId)]);
      pushToast('ok', '产品信息已更新');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '更新产品失败');
    }
  }

  async function handleDetachRepo(projectId: string) {
    if (!selectedProductId) return;
    try {
      await api.detachProductProject(selectedProductId, projectId);
      await refreshProductDetail(selectedProductId);
      pushToast('ok', '仓库已从产品拓扑移除');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '移除仓库失败');
    }
  }

  function handleEdgeChange(
    index: number,
    patch: Partial<ProductRepoEdgeInput>,
  ) {
    setEdgeDrafts((current) =>
      current.map((edge, edgeIndex) =>
        edgeIndex === index ? { ...edge, ...patch } : edge,
      ),
    );
  }

  function handleAddEdge() {
    setEdgeDrafts((current) => [
      ...current,
      {
        upstreamProjectId: topology?.members[0]?.projectId ?? '',
        downstreamProjectId: topology?.members[1]?.projectId ?? '',
        contractKind: 'api',
      },
    ]);
  }

  async function handleSaveEdges() {
    if (!selectedProductId || loadedTopologyProductId !== selectedProductId) return;
    const productId = selectedProductId;
    const nextEdges = buildProductRepoEdgePayload(edgeDrafts);
    try {
      await api.replaceProductEdges(productId, nextEdges);
      await refreshProductDetail(productId);
      pushToast('ok', '依赖边已保存，执行波次已重新计算');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '保存依赖边失败');
    }
  }

  async function handleRefreshPrototype() {
    if (!reqDetail || !reqDetail.activeSnapshot || !activeDemo) return;
    try {
      const minted = await api.mintDemoPreviewToken(
        reqDetail.requirement.slug,
        reqDetail.activeSnapshot.id,
      );
      const previewBase = minted.previewUrl
        ? new URL(minted.previewUrl, window.location.origin).origin
        : window.location.origin;
      const previewUrl =
        activeDemo.path === reqDetail.activeSnapshot.entryDemoPath && minted.previewUrl
          ? minted.previewUrl
          : `${previewBase}/preview/${encodeURIComponent(minted.token)}/files/${activeDemo.path}`;
      setReqDetail({
        ...reqDetail,
        demos: reqDetail.demos.map((demo) =>
          demo.path === activeDemo.path ? { ...demo, previewUrl } : demo,
        ),
      });
      setDemoReloadKey((key) => key + 1);
      pushToast('ok', '原型预览令牌已刷新');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '刷新原型失败');
    }
  }

  async function handleUpdateRequirementMeta(patch: UpdateRequirementInput) {
    if (!reqDetail) return;
    try {
      await api.updateRequirement(reqDetail.requirement.slug, patch);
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
      const draft = await api.generateRequirementAiContext(
        reqDetail.requirement.slug,
        reqDetail.activeSnapshot.id,
      );
      setSurfaceTab('aiContext');
      setEditDocKey('aiContext');
      setEditDraft(draft);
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
      await api.confirmRequirementSnapshot(
        reqDetail.requirement.slug,
        reqDetail.activeSnapshot.id,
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
      const minted = await api.mintRequirementContextToken(
        reqDetail.requirement.slug,
        reqDetail.activeSnapshot.id,
        900,
      );
      const fullUrl = `${window.location.origin}${minted.contextUrl ?? ''}`;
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
    setEditDocKey(activeDocKey);
    setEditDraft(reqDetail.documents[activeDocKey] ?? '');
    setEditVersion(reqDetail.activeSnapshot.versionLabel);
    setEditSummary('');
    setEditReason('');
    setEditing(true);
  }

  async function handleSaveOnlineEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!reqDetail || !reqDetail.activeSnapshot) return;
    try {
      const revision: RequirementRevisionInput = {
        baseSnapshotId: reqDetail.activeSnapshot.id,
        versionLabel: editVersion.trim() || reqDetail.activeSnapshot.versionLabel,
        changeSummary: editSummary.trim() || `在线更新 ${editDocKey}`,
        changeReason: editReason.trim() || '网页修订',
        edits: { [editDocKey]: editDraft },
      };
      await api.publishRequirementRevision(reqDetail.requirement.slug, revision);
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
      await api.createRequirementComment(reqDetail.requirement.slug, {
        targetKind: 'snapshot_section',
        snapshotId: reqDetail.activeSnapshot.id,
        sectionTitle: commentSection || reqDetail.latestSections[0]?.title || 'Overview',
        quote: selectedQuote.slice(0, 500),
        body: commentBody.trim(),
      });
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
      await api.createRequirementComment(reqDetail.requirement.slug, {
        targetKind: 'snapshot_section',
        snapshotId: reqDetail.activeSnapshot.id,
        parentId,
        body: replyBody.trim(),
      });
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
      await api.updateRequirementComment(reqDetail.requirement.slug, commentId, {
        body: editingCommentBody.trim(),
      });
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
      await api.deleteRequirementComment(reqDetail.requirement.slug, commentId);
      pushToast('ok', '评审已删除');
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '删除评审失败');
    }
  }

  async function handleToggleResolve(comment: SectionComment) {
    if (!reqDetail) return;
    try {
      await api.updateRequirementComment(reqDetail.requirement.slug, comment.id, {
        resolved: !comment.resolved,
      });
      await refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId);
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '更新状态失败');
    }
  }

  async function handleCreateDeliveryPlan() {
    if (!selectedProductId || !reqDetail || !reqDetail.activeSnapshot) return;
    try {
      await api.createDeliveryPlan({
        productId: selectedProductId,
        requirementId: reqDetail.requirement.id,
        snapshotId: reqDetail.activeSnapshot.id,
        unlockMode: 'on_pr_merged',
      });
      pushToast('ok', isZh ? '已生成跨仓 Delivery Plan' : 'Cross-repo Delivery Plan created');
      navigate('/plans');
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '派发跨仓计划失败');
    }
  }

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
      // ignore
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

  function handleTextSelection() {
    const sel = window.getSelection()?.toString().trim() ?? '';
    if (sel.length >= 4 && sel.length <= 400) {
      setSelectedQuote(sel);
      commentsBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
            style={
              isHighlighted
                ? {
                    backgroundColor: 'var(--status-warning-bg)',
                    borderRadius: '4px',
                    padding: '2px 6px',
                  }
                : undefined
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
    <div className="mx-auto max-w-[1360px] space-y-5 px-5 py-6">
      {/* Unified GitHub Page Header Bar (Matches /inbox, /plans, /specs, /runs!) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {products.length > 0 ? (
            <select
              value={selectedProductId ?? ''}
              onChange={(e) => {
                selectProductId(e.target.value);
                backToList();
              }}
              aria-label="选择产品"
              className="h-8 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 text-[13.5px] font-semibold text-[var(--text-primary)] outline-none focus:border-[var(--border-focus)]"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.memberCount ?? 0} repos)
                </option>
              ))}
            </select>
          ) : (
            <h1 className="text-[18px] font-semibold text-[var(--text-primary)]">产品与需求</h1>
          )}

          {topology && (
            <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-0.5 text-[12px]">
              {(
                [
                  ['requirements', `需求列表 (${requirements.length})`],
                  ['topology', `多仓拓扑 (${topology.waves.length}w)`],
                  ['guide', 'Skill 指南'],
                ] as const
              ).map(([tabId, label]) => (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setActiveTab(tabId)}
                  className={`rounded-[var(--radius-xs)] px-2.5 py-1 font-medium transition cursor-pointer ${
                    activeTab === tabId
                      ? 'bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          {selectedProductId && topology && (
            <Button variant="secondary" size="sm" onClick={openProductEditor}>
              <Pencil className="h-3.5 w-3.5" />
              {topology.product.archived ? '编辑已归档产品' : '编辑产品'}
            </Button>
          )}
          <Button variant="secondary" size="sm" onClick={() => setShowNewProduct(true)}>
            <Plus className="h-3.5 w-3.5" />
            {isZh ? '新建产品' : 'New Product'}
          </Button>
          {selectedProductId && (
            <Button
              variant={selectedSlug ? 'secondary' : 'primary'}
              size="sm"
              onClick={() => setShowUploadModal(true)}
            >
              <Upload className="h-3.5 w-3.5" />
              {isZh ? '上传需求包' : 'Upload Package'}
            </Button>
          )}
        </div>
      </div>

      {/* Main Content */}
      {!topology ? (
        <EmptyState
          icon={GitBranch}
          title="尚未创建产品"
          description="先创建一个组织级产品，关联多仓拓扑并发布不可变需求快照。"
          action={
            <Button variant="primary" size="sm" onClick={() => setShowNewProduct(true)}>
              <Plus className="h-3.5 w-3.5" />
              新建产品
            </Button>
          }
        />
      ) : activeTab === 'guide' ? (
        <SkillGuidePanel productId={selectedProductId} />
      ) : activeTab === 'topology' ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-[13px] text-[var(--text-secondary)]">
              {topology.product.name} · {topology.members.length} 个关联代码仓 ·{' '}
              {topology.waves.length} 个执行波次（Kahn 无环校验）
            </div>
            <form onSubmit={handleAttachRepo} className="flex flex-wrap items-center gap-2">
              <select
                value={attachProjectId}
                onChange={(e) => setAttachProjectId(e.target.value)}
                className={`h-8 ${FIELD_CLS}`}
              >
                <option value="">选择代码仓...</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.forgeRepoId}
                  </option>
                ))}
              </select>
              <select
                value={attachRole}
                onChange={(e) => setAttachRole(e.target.value as ProductRepoRole)}
                className={`h-8 ${FIELD_CLS}`}
              >
                <option value="api-contract">api-contract</option>
                <option value="backend">backend</option>
                <option value="frontend">frontend</option>
                <option value="mobile">mobile</option>
                <option value="shared-lib">shared-lib</option>
                <option value="infra">infra</option>
                <option value="monorepo">monorepo</option>
              </select>
              <input
                value={attachContractPaths}
                onChange={(e) => setAttachContractPaths(e.target.value)}
                placeholder="contractPaths（逗号分隔 glob，如 packages/api/**, docs/*.yaml）"
                className={`h-8 w-[300px] ${FIELD_CLS}`}
              />
              <Button type="submit" variant="primary" size="md">
                {attachProjectId && topology.members.some((m) => m.projectId === attachProjectId)
                  ? '更新仓库'
                  : '关联仓库'}
              </Button>
            </form>
          </div>

          <div className="surface-card space-y-3 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
                  <GitBranch className="h-4 w-4 text-[var(--text-muted)]" />
                  Dependency Edges
                </div>
                <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                  upstreamProjectId → downstreamProjectId，保存后重新计算 Kahn 波次
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" onClick={handleAddEdge}>
                  <Plus className="h-3.5 w-3.5" />
                  添加依赖
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={loadedTopologyProductId !== selectedProductId}
                  onClick={handleSaveEdges}
                >
                  保存依赖边
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              {edgeDrafts.map((edge, index) => (
                <div
                  key={`${edge.upstreamProjectId}-${edge.downstreamProjectId}-${index}`}
                  className="grid grid-cols-[1fr_auto_1fr_150px_auto] items-center gap-2"
                >
                  <select
                    value={edge.upstreamProjectId}
                    onChange={(e) =>
                      handleEdgeChange(index, { upstreamProjectId: e.target.value })
                    }
                    className={`h-8 min-w-0 ${FIELD_CLS}`}
                  >
                    <option value="">上游仓库...</option>
                    {topology.members.map((member) => (
                      <option key={member.projectId} value={member.projectId}>
                        {projectMap.get(member.projectId)?.forgeRepoId ?? member.projectId}
                      </option>
                    ))}
                  </select>
                  <span className="text-[var(--text-muted)]">→</span>
                  <select
                    value={edge.downstreamProjectId}
                    onChange={(e) =>
                      handleEdgeChange(index, { downstreamProjectId: e.target.value })
                    }
                    className={`h-8 min-w-0 ${FIELD_CLS}`}
                  >
                    <option value="">下游仓库...</option>
                    {topology.members.map((member) => (
                      <option key={member.projectId} value={member.projectId}>
                        {projectMap.get(member.projectId)?.forgeRepoId ?? member.projectId}
                      </option>
                    ))}
                  </select>
                  <select
                    value={edge.contractKind}
                    onChange={(e) =>
                      handleEdgeChange(index, {
                        contractKind: e.target.value as ProductContractKind,
                      })
                    }
                    className={`h-8 ${FIELD_CLS}`}
                  >
                    {(['openapi', 'protobuf', 'ts-types', 'schema', 'sdk', 'api', 'infra'] as const).map(
                      (kind) => (
                        <option key={kind} value={kind}>
                          {kind}
                        </option>
                      ),
                    )}
                  </select>
                  <Button
                    variant="ghost"
                    size="icon"
                    title="删除依赖边"
                    onClick={() =>
                      setEdgeDrafts((current) =>
                        current.filter((_, edgeIndex) => edgeIndex !== index),
                      )
                    }
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              {edgeDrafts.length === 0 && (
                <div className="rounded-[var(--radius-sm)] border border-dashed border-[var(--border-default)] px-3 py-4 text-center text-[12px] text-[var(--text-muted)]">
                  当前没有依赖边，所有仓库默认位于 Wave 1
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {topology.waves.map((wave, idx) => (
              <div key={idx} className="surface-card p-4">
                <div className="mb-3 flex items-center gap-1.5 font-mono-tabular text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  <Layers className="h-3.5 w-3.5" />
                  Wave {idx + 1}
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {wave.map((pid) => {
                    const member = topology.members.find((m) => m.projectId === pid);
                    const proj = projectMap.get(pid);
                    return (
                      <div key={pid} className="flex items-center justify-between gap-2 py-2.5">
                        <div className="min-w-0">
                          <div className="truncate font-mono-tabular text-[12.5px] text-[var(--text-primary)]">
                            {proj?.forgeRepoId ?? pid.slice(0, 8)}
                          </div>
                          {member && member.contractPaths.length > 0 && (
                            <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                              {member.contractPaths.join(', ')}
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="rounded-[var(--radius-xs)] bg-[var(--surface-recessed)] px-1.5 py-0.5 font-mono-tabular text-[10.5px] text-[var(--text-secondary)]">
                            {member?.repoRole ?? 'repo'}
                          </span>
                          <Button
                            variant="ghost"
                            size="icon"
                            title="编辑仓库契约路径"
                            onClick={() => editAttachedRepo(pid)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            title="移除仓库"
                            onClick={() => void handleDetachRepo(pid)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : !selectedSlug || !reqDetail ? (
        /* MODE A: GitHub Issues-Style Boxed Requirements List */
        <div className="space-y-3">
          {savedViews.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
              <span className="text-[var(--text-muted)]">已保存视图：</span>
              {savedViews.map((view) => (
                <span
                  key={view.id}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 py-0.5 text-[var(--text-secondary)]"
                >
                  <button
                    type="button"
                    onClick={() => applySavedView(view)}
                    className="hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    {view.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSavedView(view.id)}
                    className="text-[var(--text-muted)] hover:text-[var(--status-danger-fg)] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-elevated)] shadow-[var(--shadow-card)]">
            {/* GitHub Box Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)] px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                {(
                  [
                    ['all', `全部 (${requirements.length})`],
                    [
                      'pending',
                      `待确认 (${requirements.filter((r) => !(r.confirmedSnapshotId && r.confirmedSnapshotId === r.latestSnapshotId)).length})`,
                    ],
                    [
                      'confirmed',
                      `已确认 (${requirements.filter((r) => r.confirmedSnapshotId && r.confirmedSnapshotId === r.latestSnapshotId).length})`,
                    ],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setConfirmFilter(val)}
                    className={`rounded-[var(--radius-sm)] px-2 py-1 transition cursor-pointer ${
                      confirmFilter === val
                        ? 'font-semibold text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
                <span className="h-3.5 w-px bg-[var(--border-default)]" />
                <button
                  type="button"
                  onClick={() => setShowArchived((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 transition cursor-pointer ${
                    showArchived
                      ? 'font-semibold text-[var(--text-primary)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <Archive className="h-3.5 w-3.5" />
                  已归档
                </button>
              </div>

              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索需求标题或 slug..."
                    className="h-7 w-[220px] rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] pl-7 pr-2.5 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus:border-[var(--border-focus)]"
                  />
                </div>
                {savingView ? (
                  <form onSubmit={handleSaveCurrentView} className="flex items-center gap-1">
                    <input
                      autoFocus
                      value={newViewName}
                      onChange={(e) => setNewViewName(e.target.value)}
                      placeholder="视图名"
                      className="h-7 w-[100px] rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 text-[12px] outline-none"
                    />
                    <Button type="submit" variant="primary" size="xs">
                      保存
                    </Button>
                  </form>
                ) : (
                  <Button
                    variant="ghost"
                    size="xs"
                    title="保存当前筛选为视图"
                    onClick={() => setSavingView(true)}
                  >
                    <Bookmark className="h-3.5 w-3.5" />
                    保存视图
                  </Button>
                )}
              </div>
            </div>

            {/* GitHub Box Rows */}
            {filteredRequirements.length === 0 ? (
              <div className="p-10">
                <EmptyState
                  icon={FileText}
                  title="当前筛选下暂无需求包"
                  description="点击右上角「上传需求包」发布首个不可变需求快照。"
                  action={
                    <Button variant="primary" size="sm" onClick={() => setShowUploadModal(true)}>
                      <Upload className="h-3.5 w-3.5" />
                      上传需求包
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {filteredRequirements.map((r) => {
                  const confirmed =
                    r.confirmedSnapshotId !== null && r.confirmedSnapshotId === r.latestSnapshotId;
                  const dotColor =
                    r.status === 'archived'
                      ? 'var(--text-muted)'
                      : confirmed
                        ? 'var(--status-success-fg)'
                        : 'var(--status-warning-fg)';
                  return (
                    <div
                      key={r.id}
                      onClick={() => openRequirement(r.slug)}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition hover:bg-[var(--surface-hover)] cursor-pointer"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: dotColor }}
                          />
                          <span className="text-[14px] font-semibold text-[var(--text-primary)] hover:underline">
                            {r.notes || r.slug}
                          </span>
                          <span className="rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-1.5 py-0.2 font-mono-tabular text-[11px] text-[var(--text-secondary)]">
                            {r.latestVersionLabel ?? 'draft'}
                          </span>
                        </div>
                        <div className="pl-4 font-mono-tabular text-[11.5px] text-[var(--text-muted)]">
                          {r.slug} ·{' '}
                          {REQ_STATUS_OPTIONS.find((o) => o.value === r.status)?.label ?? r.status}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2 text-[12px]">
                        <span
                          className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium"
                          style={{
                            borderColor: confirmed
                              ? 'var(--status-success-border)'
                              : 'var(--status-warning-border)',
                            backgroundColor: confirmed
                              ? 'var(--status-success-bg)'
                              : 'var(--status-warning-bg)',
                            color: confirmed
                              ? 'var(--status-success-fg)'
                              : 'var(--status-warning-fg)',
                          }}
                        >
                          {confirmed ? '已签字确认' : '待确认'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* MODE B: Classic GitHub Issue / README Detail (72% Left Main + 28% Right Metadata Sidebar) */
        <div className="space-y-5">
          {/* GitHub Issue-Style Title Bar */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={backToList}
                  className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                  全部需求
                </button>
                <span className="text-[var(--border-strong)]">/</span>
                <span className="font-mono-tabular text-[12px] text-[var(--text-muted)]">
                  {reqDetail.requirement.slug}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-[22px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]">
                  {reqDetail.requirement.notes || reqDetail.requirement.slug}
                </h1>
                {activeSnap && (
                  <span className="font-mono-tabular text-[18px] font-normal text-[var(--text-muted)]">
                    {activeSnap.versionLabel}
                  </span>
                )}
                <span
                  className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[12px] font-medium"
                  style={{
                    borderColor: isConfirmed
                      ? 'var(--status-success-border)'
                      : 'var(--status-warning-border)',
                    backgroundColor: isConfirmed
                      ? 'var(--status-success-bg)'
                      : 'var(--status-warning-bg)',
                    color: isConfirmed ? 'var(--status-success-fg)' : 'var(--status-warning-fg)',
                  }}
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{
                      backgroundColor: isConfirmed
                        ? 'var(--status-success-fg)'
                        : 'var(--status-warning-fg)',
                    }}
                  />
                  {isConfirmed ? `已签字确认 (${reqDetail.confirmations.length})` : '待签字确认'}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <Button variant="secondary" size="sm" onClick={startOnlineEdit}>
                <Pencil className="h-3.5 w-3.5" />
                编辑
              </Button>
              {!isConfirmed ? (
                <Button variant="primary" size="sm" onClick={handleConfirmLatest}>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  签字确认快照
                </Button>
              ) : (
                <Button variant="primary" size="sm" onClick={handleCreateDeliveryPlan}>
                  <Rocket className="h-3.5 w-3.5" />
                  派发跨仓计划
                </Button>
              )}
            </div>
          </div>

          {/* Warnings Alert Banner */}
          {warningsOpen && activeSnap && activeSnap.warnings.length > 0 && (
            <div className="rounded-[var(--radius-md)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-4 py-3 text-[12.5px]">
              <div className="mb-1 flex items-center justify-between font-medium text-[var(--status-warning-fg)]">
                <span>快照规范化提示（不阻断发布，建议后续补齐）</span>
                <button
                  type="button"
                  onClick={() => setWarningsOpen(false)}
                  className="cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <ul className="space-y-0.5 text-[var(--text-secondary)]">
                {activeSnap.warnings.map((w, idx) => (
                  <li key={idx}>• {String(w.message ?? w.code ?? JSON.stringify(w))}</li>
                ))}
              </ul>
            </div>
          )}

          {/* Classic GitHub 2-Column Layout: 9 cols Main + 3 cols Metadata Sidebar */}
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            {/* LEFT 75% (9 cols): GitHub README/File Box + Discussion Timeline */}
            <div className="min-w-0 space-y-6 lg:col-span-9">
              {/* GitHub File / Surface Box */}
              <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-elevated)] shadow-[var(--shadow-card)]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)] px-4 py-2">
                  <div className="flex flex-wrap items-center gap-1 text-[12.5px]">
                    {(
                      [
                        ['prd', FileText, 'PRD'],
                        ['solution', BookOpen, '方案'],
                        ['aiContext', Sparkles, 'AI 上下文'],
                        ['demo', Eye, `原型 (${reqDetail.demos.length})`],
                        ['defects', Bug, `缺陷 (${activeDefectCount}/${reqDetail.defects.length})`],
                        ['history', History, `版本 (${reqDetail.snapshots.length})`],
                      ] as const
                    ).map(([key, Icon, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSurfaceTab(key)}
                        className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1 transition cursor-pointer ${
                          surfaceTab === key
                            ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {label}
                      </button>
                    ))}
                  </div>

                  {surfaceTab === 'aiContext' && (
                    <div className="flex items-center gap-2">
                      <Button
                        variant="ghost"
                        size="xs"
                        loading={generatingAi}
                        onClick={handleGenerateAiContext}
                      >
                        <Sparkles className="h-3 w-3 text-[var(--accent-primary-text)]" />
                        AI 生成草稿
                      </Button>
                      {parsedAiBoard && (
                        <div className="inline-flex rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-0.5 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setAiView('board')}
                            className={`rounded px-2 py-0.5 cursor-pointer ${
                              aiView === 'board'
                                ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)]'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            看板
                          </button>
                          <button
                            type="button"
                            onClick={() => setAiView('source')}
                            className={`rounded px-2 py-0.5 cursor-pointer ${
                              aiView === 'source'
                                ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)]'
                                : 'text-[var(--text-secondary)]'
                            }`}
                          >
                            原文
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Box Body */}
                <div className="p-6 lg:p-8">
                  {(surfaceTab === 'prd' || surfaceTab === 'solution' || surfaceTab === 'aiContext') &&
                    (surfaceTab === 'aiContext' && aiView === 'board' && parsedAiBoard ? (
                      <AiContextBoardView
                        board={parsedAiBoard}
                        onOpenDemo={(demoPath) => {
                          setSelectedDemoPath(demoPath);
                          setSurfaceTab('demo');
                        }}
                      />
                    ) : (
                      <article ref={docContainerRef} onMouseUp={handleTextSelection}>
                        {activeDocText ? (
                          <div className="md-editorial">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={markdownHeadingComponents}
                            >
                              {activeDocText}
                            </ReactMarkdown>
                          </div>
                        ) : (
                          <EmptyState
                            icon={FileText}
                            title="当前快照未包含该文档"
                            description="点击右上角「编辑」补充内容，或在 AI 上下文页一键生成草稿。"
                            action={
                              <Button variant="secondary" size="sm" onClick={startOnlineEdit}>
                                <Pencil className="h-3.5 w-3.5" />
                                补充文档
                              </Button>
                            }
                          />
                        )}
                      </article>
                    ))}

                  {surfaceTab === 'demo' && (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {reqDetail.demos.map((demo) => (
                            <button
                              key={demo.path}
                              type="button"
                              onClick={() => setSelectedDemoPath(demo.path)}
                              className={`inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border px-2.5 py-1 text-[12px] transition cursor-pointer ${
                                activeDemo?.path === demo.path
                                  ? 'border-[var(--border-strong)] bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                              }`}
                            >
                              <span className="font-mono-tabular text-[10.5px] uppercase text-[var(--text-muted)]">
                                {demo.kind === 'b_end'
                                  ? 'B端'
                                  : demo.kind === 'c_end'
                                    ? 'C端'
                                    : 'HTML'}
                              </span>
                              {demo.name}
                            </button>
                          ))}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-0.5">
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
                                className={`rounded-[var(--radius-xs)] p-1.5 cursor-pointer ${
                                  demoViewport === vp
                                    ? 'bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                                    : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                                }`}
                                title={title}
                              >
                                <Icon className="h-3.5 w-3.5" />
                              </button>
                            ))}
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            title="刷新原型"
                            onClick={() => void handleRefreshPrototype()}
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                          </Button>
                          {prototypeFullScreenUrl && (
                            <a
                              href={prototypeFullScreenUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex h-7 items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
                            >
                              <ExternalLink className="h-3.5 w-3.5" /> 全屏
                            </a>
                          )}
                        </div>
                      </div>

                      {activeDemo?.previewUrl ? (
                        <div className="flex justify-center rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] p-3">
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
                            className="h-[580px] rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-white shadow-[var(--shadow-card)] transition-all"
                          />
                        </div>
                      ) : (
                        <EmptyState
                          icon={Eye}
                          title="当前快照未包含 HTML 原型"
                          description="通过上传需求包附带 demo/*.html，即可在隔离沙箱中交互验收。"
                        />
                      )}
                    </div>
                  )}

                  {surfaceTab === 'defects' && (
                    <DefectsWorkbench
                      slug={reqDetail.requirement.slug}
                      defects={reqDetail.defects}
                      onChanged={() =>
                        refreshRequirementDetail(reqDetail.requirement.slug, selectedSnapshotId)
                      }
                    />
                  )}

                  {surfaceTab === 'history' && (
                    <div className="space-y-5">
                      <div className="divide-y divide-[var(--border-subtle)] rounded-[var(--radius-md)] border border-[var(--border-subtle)]">
                        {reqDetail.snapshots.map((snap, idx) => (
                          <div
                            key={snap.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[12.5px]"
                          >
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono-tabular font-semibold text-[var(--text-primary)]">
                                  {snap.versionLabel}
                                </span>
                                <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                                  {snap.snapshotSha.slice(0, 12)}
                                </span>
                                {idx === 0 && (
                                  <span className="rounded-[var(--radius-xs)] bg-[var(--surface-recessed)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                                    最新
                                  </span>
                                )}
                                {reqDetail.requirement.confirmedSnapshotId === snap.id && (
                                  <span className="text-[11px] font-medium text-[var(--status-success-fg)]">
                                    ● 已确认
                                  </span>
                                )}
                              </div>
                              <div className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
                                {snap.changeSummary} · 原因：{snap.changeReason}
                              </div>
                            </div>
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => {
                                setSelectedSnapshotId(snap.id);
                                setSurfaceTab('prd');
                              }}
                            >
                              查看快照
                            </Button>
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
                                className={`h-7 font-mono-tabular text-[11.5px] ${FIELD_CLS}`}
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
                                className={`h-7 font-mono-tabular text-[11.5px] ${FIELD_CLS}`}
                              >
                                {reqDetail.snapshots.map((s) => (
                                  <option key={s.id} value={s.id}>
                                    {s.versionLabel} ({s.id.slice(0, 6)})
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="inline-flex rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-0.5 text-[11.5px]">
                              {(['prd', 'solution', 'aiContext'] as DocKey[]).map((k) => (
                                <button
                                  key={k}
                                  type="button"
                                  onClick={() => setDiffDocKey(k)}
                                  className={`rounded-[var(--radius-xs)] px-2 py-0.5 cursor-pointer ${
                                    diffDocKey === k
                                      ? 'bg-[var(--surface-elevated)] font-medium text-[var(--text-primary)] shadow-[var(--shadow-control)]'
                                      : 'text-[var(--text-secondary)]'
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
                                reqDetail.snapshots.find((s) => s.id === compareToId)
                                  ?.versionLabel ?? '新版'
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
              </div>

              {/* GitHub Issue-Style Discussion Timeline (Natural top-to-bottom review thread!) */}
              <div ref={commentsBoxRef} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                    <MessageSquare className="h-4 w-4 text-[var(--text-muted)]" />
                    章节评审讨论 ({topComments.length})
                  </h3>
                  <div className="flex items-center gap-1 text-[12px]">
                    {(['open', 'resolved', 'all'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setCommentFilter(f)}
                        className={`rounded-[var(--radius-xs)] px-2 py-0.5 cursor-pointer ${
                          commentFilter === f
                            ? 'bg-[var(--surface-active)] font-medium text-[var(--text-primary)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        {f === 'open' ? '待处理' : f === 'resolved' ? '已解决' : '全部'}
                      </button>
                    ))}
                  </div>
                </div>

                {visibleComments.map((c) => {
                  const replies = repliesByParent.get(c.id) ?? [];
                  const isEditing = editingCommentId === c.id;
                  return (
                    <div
                      key={c.id}
                      className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-elevated)]"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)] px-4 py-2 text-[12px]">
                        <button
                          type="button"
                          onClick={() => scrollToSection(c.sectionTitle)}
                          className="font-medium text-[var(--text-primary)] hover:underline cursor-pointer"
                        >
                          § {c.sectionTitle ?? 'General'}
                        </button>
                        <div className="flex items-center gap-2.5 text-[var(--text-muted)]">
                          <button
                            type="button"
                            onClick={() => handleToggleResolve(c)}
                            className="hover:text-[var(--text-primary)] hover:underline cursor-pointer"
                          >
                            {c.resolved ? '重新打开' : '标记已解决'}
                          </button>
                          <button
                            type="button"
                            title="编辑"
                            onClick={() => {
                              setEditingCommentId(c.id);
                              setEditingCommentBody(c.body);
                            }}
                            className="hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            title="删除"
                            onClick={() => handleDeleteComment(c.id)}
                            className="hover:text-[var(--status-danger-fg)] cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="space-y-3 p-4 text-[13px]">
                        {c.quote && (
                          <button
                            type="button"
                            onClick={() => scrollToSection(c.sectionTitle)}
                            className="block w-full border-l-2 border-[var(--border-strong)] pl-3 text-left text-[12px] italic text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            {c.quote}
                          </button>
                        )}
                        {isEditing ? (
                          <div className="space-y-2">
                            <textarea
                              rows={2}
                              value={editingCommentBody}
                              onChange={(e) => setEditingCommentBody(e.target.value)}
                              className={`w-full ${FIELD_CLS}`}
                            />
                            <div className="flex justify-end gap-2">
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => setEditingCommentId(null)}
                              >
                                取消
                              </Button>
                              <Button
                                variant="primary"
                                size="xs"
                                onClick={() => handleSaveCommentEdit(c.id)}
                              >
                                保存
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="whitespace-pre-wrap leading-relaxed text-[var(--text-primary)]">
                            {c.body}
                          </div>
                        )}

                        {replies.length > 0 && (
                          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                            {replies.map((r) => (
                              <div
                                key={r.id}
                                className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] bg-[var(--surface-recessed)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                              >
                                <span>↳ {r.body}</span>
                                <button
                                  type="button"
                                  title="删除回复"
                                  onClick={() => handleDeleteComment(r.id)}
                                  className="shrink-0 text-[var(--text-muted)] hover:text-[var(--status-danger-fg)] cursor-pointer"
                                >
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {replyTargetId === c.id ? (
                          <div className="flex gap-2 pt-1">
                            <input
                              value={replyBody}
                              onChange={(e) => setReplyBody(e.target.value)}
                              placeholder="回复此条评审..."
                              className={`h-8 flex-1 ${FIELD_CLS}`}
                            />
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleReplyComment(c.id)}
                            >
                              发送
                            </Button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setReplyTargetId(c.id)}
                            className="text-[12px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            回复
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {/* GitHub Comment Composer Box */}
                <form
                  onSubmit={handleAddComment}
                  className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-elevated)]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-sidebar)] px-4 py-2 text-[12px]">
                    <select
                      value={commentSection}
                      onChange={(e) => setCommentSection(e.target.value)}
                      className="h-7 rounded-[var(--radius-xs)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2 text-[12px] text-[var(--text-primary)] outline-none"
                    >
                      <option value="">关联章节（划选正文可自动引用）</option>
                      {reqDetail.latestSections.map((s) => (
                        <option key={s.anchor} value={s.title}>
                          § {s.title}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() =>
                        setCommentBody((b) => (b.startsWith('【采纳】') ? b : `【采纳】${b}`))
                      }
                      className="text-[12px] font-medium text-[var(--accent-primary-text)] hover:underline cursor-pointer"
                    >
                      + 插入【采纳】标记
                    </button>
                  </div>
                  <div className="space-y-2.5 p-3.5">
                    {selectedQuote && (
                      <div className="flex items-start justify-between gap-2 rounded-[var(--radius-sm)] border-l-2 border-[var(--border-strong)] bg-[var(--surface-recessed)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)]">
                        <span className="line-clamp-2">“{selectedQuote}”</span>
                        <button
                          type="button"
                          onClick={() => setSelectedQuote('')}
                          className="cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                    <textarea
                      rows={3}
                      value={commentBody}
                      onChange={(e) => setCommentBody(e.target.value)}
                      placeholder="填写章节评审意见..."
                      className={`w-full ${FIELD_CLS}`}
                    />
                    <div className="flex justify-end">
                      <Button
                        type="submit"
                        variant="secondary"
                        size="sm"
                        disabled={!commentBody.trim()}
                      >
                        发表章节评审
                      </Button>
                    </div>
                  </div>
                </form>
              </div>
            </div>

            {/* RIGHT 25% (3 cols): Classic GitHub Metadata Sidebar (Hairline sections, zero boxes!) */}
            <aside className="space-y-5 text-[12.5px] lg:col-span-3">
              {/* Section 1: Snapshot Version */}
              <div className="space-y-2 border-b border-[var(--border-subtle)] pb-4">
                <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  快照版本
                </div>
                <select
                  value={activeSnap?.id ?? ''}
                  onChange={(e) => setSelectedSnapshotId(e.target.value)}
                  className={`h-8 w-full font-mono-tabular text-[12px] ${FIELD_CLS}`}
                >
                  {reqDetail.snapshots.map((s, idx) => (
                    <option key={s.id} value={s.id}>
                      {s.versionLabel} ({s.id.slice(0, 6)}){idx === 0 ? ' · 最新' : ''}
                    </option>
                  ))}
                </select>
                {activeSnap && (
                  <div className="space-y-1 text-[11.5px] text-[var(--text-muted)]">
                    <div className="font-mono-tabular">SHA {activeSnap.snapshotSha.slice(0, 12)}</div>
                    <div className="leading-snug text-[var(--text-secondary)]">
                      {activeSnap.changeSummary}
                    </div>
                  </div>
                )}
                {activeSnap && activeSnap.warnings.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setWarningsOpen((v) => !v)}
                    className="inline-flex items-center gap-1 rounded-[var(--radius-xs)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--status-warning-fg)] cursor-pointer"
                  >
                    <AlertTriangle className="h-3 w-3" />
                    待规范 ({activeSnap.warnings.length})
                  </button>
                )}
              </div>

              {/* Section 2: Status & Notes */}
              <div className="space-y-2 border-b border-[var(--border-subtle)] pb-4">
                <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  需求状态
                </div>
                <select
                  value={reqDetail.requirement.status}
                  onChange={(e) =>
                    void handleUpdateRequirementMeta({
                      status: e.target.value as NonNullable<UpdateRequirementInput['status']>,
                    })
                  }
                  className={`h-8 w-full ${FIELD_CLS}`}
                >
                  {REQ_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start px-2"
                  onClick={() => setNotesOpen(true)}
                >
                  <StickyNote className="h-3.5 w-3.5" />
                  编辑备注与归档
                </Button>
              </div>

              {/* Section 3: Delivery Actions */}
              <div className="space-y-2 border-b border-[var(--border-subtle)] pb-4">
                <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  AI 交付协同
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full justify-start"
                  onClick={handleCopyForAgent}
                >
                  {copiedAgent ? (
                    <Check className="h-3.5 w-3.5 text-[var(--status-success-fg)]" />
                  ) : (
                    <Bot className="h-3.5 w-3.5" />
                  )}
                  复制给 Agent (15m)
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  className="w-full justify-start"
                  onClick={handleCreateDeliveryPlan}
                >
                  <Rocket className="h-3.5 w-3.5" />
                  派发跨仓交付计划
                </Button>
              </div>

              {/* Section 4: Linked Repos Topology */}
              <div className="space-y-2 border-b border-[var(--border-subtle)] pb-4">
                <div className="flex items-center justify-between text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  <span>多仓拓扑 ({topology.members.length})</span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('topology')}
                    className="font-normal text-[var(--accent-primary-text)] hover:underline cursor-pointer"
                  >
                    管理
                  </button>
                </div>
                <div className="space-y-1.5">
                  {topology.waves.map((wave, idx) => (
                    <div key={idx} className="space-y-1">
                      <div className="font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                        Wave {idx + 1}
                      </div>
                      {wave.map((pid) => {
                        const member = topology.members.find((m) => m.projectId === pid);
                        const proj = projectMap.get(pid);
                        return (
                          <div
                            key={pid}
                            className="flex items-center justify-between gap-1 text-[12px]"
                          >
                            <span className="truncate font-mono-tabular text-[var(--text-primary)]">
                              {proj?.forgeRepoId ?? pid.slice(0, 8)}
                            </span>
                            <span className="shrink-0 font-mono-tabular text-[10.5px] text-[var(--text-muted)]">
                              {member?.repoRole ?? 'repo'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>

              {/* Section 5: Document Outline */}
              {reqDetail.latestSections.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                    <List className="h-3.5 w-3.5" />
                    文档目录
                  </div>
                  <div className="space-y-0.5">
                    {reqDetail.latestSections.map((sec) => (
                      <button
                        key={sec.anchor}
                        type="button"
                        onClick={() => {
                          setCommentSection(sec.title);
                          scrollToSection(sec.title);
                        }}
                        className="block w-full truncate rounded-[var(--radius-xs)] px-1.5 py-1 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] cursor-pointer"
                        style={{ paddingLeft: `${(sec.level - 1) * 10 + 6}px` }}
                      >
                        {sec.title}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </aside>
          </div>
        </div>
      )}

      {/* MODAL 1: Create Product */}
      <Modal
        open={showNewProduct}
        onOpenChange={setShowNewProduct}
        title={isZh ? '新建产品' : 'New Product'}
        description="创建一个组织级产品（Logical System），用于编排多个关联代码仓与需求快照。"
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setShowNewProduct(false)}>
              取消
            </Button>
            <Button type="submit" form="create-product-form" variant="primary" size="sm">
              保存产品
            </Button>
          </>
        }
      >
        <form id="create-product-form" onSubmit={handleCreateProduct} className="space-y-3">
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              产品标识（Slug）
            </label>
            <input
              required
              autoFocus
              placeholder="e.g. checkout-suite"
              value={newProdSlug}
              onChange={(e) => setNewProdSlug(e.target.value)}
              className={`h-8 w-full ${FIELD_CLS}`}
            />
          </div>
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              产品名称
            </label>
            <input
              required
              placeholder="如：AI DevOps Delivery Suite"
              value={newProdName}
              onChange={(e) => setNewProdName(e.target.value)}
              className={`h-8 w-full ${FIELD_CLS}`}
            />
          </div>
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              业务线（可选）
            </label>
            <input
              placeholder="如：Platform Engineering"
              value={newProdLine}
              onChange={(e) => setNewProdLine(e.target.value)}
              className={`h-8 w-full ${FIELD_CLS}`}
            />
          </div>
        </form>
      </Modal>

      {/* Product edit and archive */}
      <Modal
        open={showProductEditor}
        onOpenChange={setShowProductEditor}
        title="编辑产品"
        description="更新产品身份与业务归属，或归档不再交付的产品。"
        size="sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setShowProductEditor(false)}>
              取消
            </Button>
            <Button type="submit" form="edit-product-form" variant="primary" size="sm">
              保存产品
            </Button>
          </>
        }
      >
        <form id="edit-product-form" onSubmit={handleUpdateProduct} className="space-y-3">
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              产品标识（Slug）
            </label>
            <input
              required
              value={productDraft.slug}
              onChange={(e) =>
                setProductDraft((current) => ({ ...current, slug: e.target.value }))
              }
              className={`h-8 w-full ${FIELD_CLS}`}
            />
          </div>
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              产品名称
            </label>
            <input
              required
              value={productDraft.name}
              onChange={(e) =>
                setProductDraft((current) => ({ ...current, name: e.target.value }))
              }
              className={`h-8 w-full ${FIELD_CLS}`}
            />
          </div>
          <div className="space-y-1">
            <label className="text-[12px] font-medium text-[var(--text-secondary)]">
              业务线
            </label>
            <input
              value={productDraft.businessLine}
              onChange={(e) =>
                setProductDraft((current) => ({
                  ...current,
                  businessLine: e.target.value,
                }))
              }
              className={`h-8 w-full ${FIELD_CLS}`}
            />
          </div>
          <label className="flex items-center gap-2 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] px-3 py-2 text-[12px] text-[var(--text-primary)]">
            <input
              type="checkbox"
              checked={productDraft.archived}
              onChange={(e) =>
                setProductDraft((current) => ({
                  ...current,
                  archived: e.target.checked,
                }))
              }
            />
            归档产品（保留历史需求与交付计划）
          </label>
        </form>
      </Modal>

      {/* MODAL 2: Upload Requirement Package */}
      <Modal
        open={showUploadModal}
        onOpenChange={setShowUploadModal}
        title="上传不可变需求包"
        description="支持直接导入 JSON 需求包或在线填写 PRD / 方案 / AI Context / HTML 原型。"
        size="xl"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setShowUploadModal(false)}>
              取消
            </Button>
            <Button variant="secondary" size="sm" onClick={handleValidatePackage}>
              上传前预检
            </Button>
            <Button type="submit" form="upload-package-form" variant="primary" size="sm">
              发布不可变快照
            </Button>
          </>
        }
      >
        <form id="upload-package-form" onSubmit={handleUploadPackage} className="space-y-3">
          <div className="flex justify-end">
            <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-2.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]">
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
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            <input
              required
              placeholder="slug (e.g. checkout-v1-6)"
              value={uploadSlug}
              onChange={(e) => setUploadSlug(e.target.value)}
              className={`h-8 ${FIELD_CLS}`}
            />
            <input
              required
              placeholder="需求标题"
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              className={`h-8 ${FIELD_CLS}`}
            />
            <input
              required
              placeholder="版本号 (如 v1.6)"
              value={uploadVersion}
              onChange={(e) => setUploadVersion(e.target.value)}
              className={`h-8 ${FIELD_CLS}`}
            />
          </div>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <input
              required
              placeholder="变更摘要（必填）"
              value={uploadSummary}
              onChange={(e) => setUploadSummary(e.target.value)}
              className={`h-8 ${FIELD_CLS}`}
            />
            <input
              required
              placeholder="变更原因（必填）"
              value={uploadReason}
              onChange={(e) => setUploadReason(e.target.value)}
              className={`h-8 ${FIELD_CLS}`}
            />
          </div>
          <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
            <textarea
              rows={6}
              value={uploadPrd}
              onChange={(e) => setUploadPrd(e.target.value)}
              placeholder="docs/prd.md (PRD Markdown)"
              className={`w-full font-mono text-[12px] ${FIELD_CLS}`}
            />
            <textarea
              rows={6}
              value={uploadAiContext}
              onChange={(e) => setUploadAiContext(e.target.value)}
              placeholder="docs/ai-context.md (结构化 AI Context)"
              className={`w-full font-mono text-[12px] ${FIELD_CLS}`}
            />
            <textarea
              rows={4}
              value={uploadSolution}
              onChange={(e) => setUploadSolution(e.target.value)}
              placeholder="可选：docs/solution.md (方案说明)"
              className={`w-full font-mono text-[12px] ${FIELD_CLS}`}
            />
            <textarea
              rows={4}
              value={uploadDemo}
              onChange={(e) => setUploadDemo(e.target.value)}
              placeholder="可选：demo/index.html (交互 HTML 原型源码)"
              className={`w-full font-mono text-[12px] ${FIELD_CLS}`}
            />
          </div>
          {validateReport && (
            <div className="rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-recessed)] p-3 text-[12px]">
              <div
                className={
                  validateReport.ok
                    ? 'font-semibold text-[var(--status-success-fg)]'
                    : 'font-semibold text-[var(--status-danger-fg)]'
                }
              >
                {validateReport.ok ? '✓ 预检通过' : '✕ 预检存在阻断错误'}
              </div>
              {validateReport.errors.map((e, i) => (
                <div key={i} className="text-[var(--status-danger-fg)]">
                  • [错误] {e.message}
                </div>
              ))}
              {validateReport.fixes.map((f, i) => (
                <div key={i} className="text-[var(--status-info-fg)]">
                  • [自动修复] {f.message}
                </div>
              ))}
              {validateReport.warnings.map((w, i) => (
                <div key={i} className="text-[var(--status-warning-fg)]">
                  • [待规范] {w.message}
                </div>
              ))}
            </div>
          )}
        </form>
      </Modal>

      {/* MODAL 3: Online Document Revision */}
      <Modal
        open={editing}
        onOpenChange={setEditing}
        title={`在线修订（${editDocKey === 'prd' ? 'PRD' : editDocKey === 'solution' ? '方案' : 'AI 上下文'}）`}
        description="提交后将生成新的不可变快照，历史快照保持只读。"
        size="xl"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              取消
            </Button>
            <Button type="submit" form="online-edit-form" variant="primary" size="sm">
              提交生成新快照
            </Button>
          </>
        }
      >
        <form id="online-edit-form" onSubmit={handleSaveOnlineEdit} className="space-y-3">
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            <input
              value={editVersion}
              onChange={(e) => setEditVersion(e.target.value)}
              placeholder="版本号（默认保留）"
              className={`h-8 ${FIELD_CLS}`}
            />
            <input
              required
              value={editSummary}
              onChange={(e) => setEditSummary(e.target.value)}
              placeholder="变更摘要（必填）"
              className={`h-8 ${FIELD_CLS}`}
            />
            <input
              required
              value={editReason}
              onChange={(e) => setEditReason(e.target.value)}
              placeholder="变更原因（必填）"
              className={`h-8 ${FIELD_CLS}`}
            />
          </div>
          <textarea
            rows={14}
            value={editDraft}
            onChange={(e) => setEditDraft(e.target.value)}
            className={`w-full font-mono text-[12.5px] leading-relaxed ${FIELD_CLS}`}
          />
        </form>
      </Modal>

      {/* MODAL 4: Notes & Archive */}
      <Modal
        open={notesOpen}
        onOpenChange={setNotesOpen}
        title="需求标题备注与归档"
        size="sm"
        footer={
          reqDetail && (
            <>
              <Button
                variant="danger"
                size="sm"
                onClick={() =>
                  void handleUpdateRequirementMeta({
                    status: reqDetail.requirement.status === 'archived' ? 'in_review' : 'archived',
                  })
                }
              >
                <Archive className="h-3.5 w-3.5" />
                {reqDetail.requirement.status === 'archived' ? '取消归档' : '归档需求'}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void handleUpdateRequirementMeta({ notes: notesDraft })}
              >
                保存备注
              </Button>
            </>
          )
        }
      >
        <div className="space-y-1.5">
          <label className="text-[12px] font-medium text-[var(--text-secondary)]">
            需求显示名称 / 交付备注
          </label>
          <input
            value={notesDraft}
            onChange={(e) => setNotesDraft(e.target.value)}
            placeholder="输入需求标题或交付备注..."
            className={`h-8 w-full ${FIELD_CLS}`}
          />
        </div>
      </Modal>
    </div>
  );
}
