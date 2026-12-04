import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Bug,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ImagePlus,
  MessageSquare,
  Pencil,
  Plus,
  Rocket,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { useToast } from '../../components/ui/Toast';

export interface DefectAttachment {
  id: string;
  sha256: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export interface DefectComment {
  id: string;
  body: string;
  authorUserId: string;
  attachments?: DefectAttachment[];
  createdAt: string;
}

export interface DefectRecord {
  id: string;
  title: string;
  description: string;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  attachments: DefectAttachment[];
  comments?: DefectComment[];
  createdAt: string;
}

const PRIORITY_DOT: Record<string, string> = {
  P0: 'bg-rose-500',
  P1: 'bg-amber-500',
  P2: 'bg-sky-500',
  P3: 'bg-zinc-400',
};

const PRIORITY_TEXT: Record<string, string> = {
  P0: 'text-rose-600 dark:text-rose-400',
  P1: 'text-amber-600 dark:text-amber-400',
  P2: 'text-sky-600 dark:text-sky-400',
  P3: 'text-[var(--text-muted)]',
};

const STATUS_LABELS: Record<string, string> = {
  open: '待处理',
  in_progress: '处理中',
  resolved: '已解决',
  closed: '已关闭',
};

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.includes(',') ? result.split(',')[1]! : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function DefectsWorkbench({
  slug,
  defects,
  onChanged,
}: {
  slug: string;
  defects: DefectRecord[];
  onChanged: () => Promise<void>;
}): React.ReactElement {
  const { pushToast } = useToast();
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'P0' | 'P1' | 'P2' | 'P3'>('P1');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentFiles, setCommentFiles] = useState<Record<string, File[]>>({});
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingCommentBody, setEditingCommentBody] = useState('');
  const [lightbox, setLightbox] = useState<{ url: string; filename: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [dispatchingId, setDispatchingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeCount = defects.filter(
    (d) => d.status === 'open' || d.status === 'in_progress',
  ).length;
  const filtered = defects.filter((d) => {
    if (priorityFilter !== 'all' && d.priority !== priorityFilter) return false;
    if (statusFilter !== 'all' && d.status !== statusFilter) return false;
    return true;
  });

  function toggleExpand(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleCreateDefect(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/requirements/${encodeURIComponent(slug)}/defects`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), description: description.trim(), priority }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建缺陷失败');
      const defectId = data.defect.id as string;

      for (const file of selectedFiles.slice(0, 8)) {
        const contentBase64 = await fileToBase64(file);
        await fetch(
          `/api/v1/requirements/${encodeURIComponent(slug)}/defects/${defectId}/attachments`,
          {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ filename: file.name, contentBase64 }),
          },
        );
      }

      setTitle('');
      setDescription('');
      setSelectedFiles([]);
      setFormOpen(false);
      pushToast('ok', '缺陷已登记');
      await onChanged();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '提交缺陷失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleStatusChange(defectId: string, nextStatus: string) {
    try {
      const res = await fetch(
        `/api/v1/requirements/${encodeURIComponent(slug)}/defects/${defectId}`,
        {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      if (!res.ok) throw new Error('更新状态失败');
      pushToast('ok', `状态已更新为「${STATUS_LABELS[nextStatus] ?? nextStatus}」`);
      await onChanged();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '更新失败');
    }
  }

  async function handleUploadMoreImages(defectId: string, files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    try {
      for (const file of Array.from(files).slice(0, 8)) {
        const contentBase64 = await fileToBase64(file);
        const res = await fetch(
          `/api/v1/requirements/${encodeURIComponent(slug)}/defects/${defectId}/attachments`,
          {
            method: 'POST',
            credentials: 'include',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ filename: file.name, contentBase64 }),
          },
        );
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || '上传截图失败（限 PNG/JPEG/WebP/GIF 且最多 8 张）');
        }
      }
      pushToast('ok', '缺陷截图已上传');
      await onChanged();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '上传截图失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleAddComment(defectId: string) {
    const text = (commentDrafts[defectId] ?? '').trim();
    const files = commentFiles[defectId] ?? [];
    if (!text && files.length === 0) return;
    setBusy(true);
    try {
      const attachments = await Promise.all(
        files.slice(0, 4).map(async (file) => ({
          filename: file.name,
          contentBase64: await fileToBase64(file),
        })),
      );
      const res = await fetch(
        `/api/v1/requirements/${encodeURIComponent(slug)}/defects/${defectId}/comments`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            body: text || '（附截图）',
            ...(attachments.length > 0 ? { attachments } : {}),
          }),
        },
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || '评论失败');
      }
      setCommentDrafts((prev) => ({ ...prev, [defectId]: '' }));
      setCommentFiles((prev) => ({ ...prev, [defectId]: [] }));
      pushToast('ok', '排查记录已添加');
      await onChanged();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '评论失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCommentEdit(commentId: string) {
    const trimmed = editingCommentBody.trim();
    if (!trimmed) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/requirements/${encodeURIComponent(slug)}/comments/${commentId}`,
        {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ body: trimmed }),
        },
      );
      if (!res.ok) throw new Error('更新评论失败');
      setEditingCommentId(null);
      setEditingCommentBody('');
      pushToast('ok', '评论已更新');
      await onChanged();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '更新评论失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteComment(commentId: string) {
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/requirements/${encodeURIComponent(slug)}/comments/${commentId}`,
        { method: 'DELETE', credentials: 'include' },
      );
      if (!res.ok) throw new Error('删除评论失败');
      pushToast('ok', '评论已删除');
      await onChanged();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '删除评论失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyForAi(defectId: string) {
    try {
      const res = await fetch(
        `/api/v1/requirements/${encodeURIComponent(slug)}/defects/${defectId}/context`,
        { credentials: 'include' },
      );
      const md = await res.text();
      await navigator.clipboard.writeText(md);
      setCopiedId(defectId);
      pushToast('ok', '已复制缺陷上下文（Markdown）');
      setTimeout(() => setCopiedId((curr) => (curr === defectId ? null : curr)), 2000);
    } catch {
      pushToast('err', '复制 AI 上下文失败');
    }
  }

  async function handleDispatchBugfix(defectId: string) {
    setDispatchingId(defectId);
    try {
      const res = await fetch(
        `/api/v1/requirements/${encodeURIComponent(slug)}/defects/${defectId}/dispatch-bugfix`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '派发修复计划失败');
      pushToast('ok', `已一键派发 Bugfix 交付计划（目标角色 ${data.targetMember?.repoRole ?? 'repo'}），缺陷已流转为处理中`);
      await onChanged();
    } catch (err) {
      pushToast('err', err instanceof Error ? err.message : '派发修复失败');
    } finally {
      setDispatchingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-secondary)]">
            <Bug className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            未关闭 <strong className="font-mono text-[var(--text-primary)]">{activeCount}</strong>
            <span className="text-[var(--text-muted)]">/ {defects.length}</span>
          </span>
          <span className="h-3.5 w-px bg-[var(--border-subtle)]" />
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="rounded-md border border-[var(--border-subtle)] bg-transparent px-2 py-1 text-[12px] text-[var(--text-secondary)] outline-none hover:border-[var(--border-default)]"
          >
            <option value="all">全部优先级</option>
            <option value="P0">P0 阻断</option>
            <option value="P1">P1 严重</option>
            <option value="P2">P2 一般</option>
            <option value="P3">P3 轻微</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-md border border-[var(--border-subtle)] bg-transparent px-2 py-1 text-[12px] text-[var(--text-secondary)] outline-none hover:border-[var(--border-default)]"
          >
            <option value="all">全部状态</option>
            <option value="open">待处理</option>
            <option value="in_progress">处理中</option>
            <option value="resolved">已解决</option>
            <option value="closed">已关闭</option>
          </select>
        </div>
        <button
          type="button"
          onClick={() => setFormOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
        >
          <Plus className="h-3.5 w-3.5" />
          登记缺陷
        </button>
      </div>

      {formOpen && (
        <form
          onSubmit={handleCreateDefect}
          className="space-y-3 rounded-lg border border-[var(--border-default)] bg-[var(--surface-canvas)] p-4"
        >
          <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="缺陷标题（一句话描述问题）"
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[13px] outline-none focus:border-[var(--border-strong)] md:col-span-3"
            />
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as 'P0' | 'P1' | 'P2' | 'P3')}
              className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[13px] outline-none"
            >
              <option value="P0">P0 阻断</option>
              <option value="P1">P1 严重</option>
              <option value="P2">P2 一般</option>
              <option value="P3">P3 轻微</option>
            </select>
          </div>
          <textarea
            rows={3}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="复现步骤、实际现象与期望表现（支持 Markdown）"
            className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2.5 text-[13px] outline-none focus:border-[var(--border-strong)]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]">
              <ImagePlus className="h-3.5 w-3.5" />
              上传截图（{selectedFiles.length}/8）
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                multiple
                className="hidden"
                onChange={(e) => setSelectedFiles(Array.from(e.target.files ?? []).slice(0, 8))}
              />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-md bg-zinc-900 px-3 py-1 text-[12px] font-medium text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
              >
                {busy ? '提交中…' : '提交缺陷'}
              </button>
            </div>
          </div>
        </form>
      )}

      {filtered.length === 0 ? (
        <div className="py-12 text-center text-[13px] text-[var(--text-muted)]">
          当前筛选条件下暂无缺陷记录。
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)]">
          {filtered.map((defect) => {
            const isOpen = expanded.has(defect.id);
            const comments = defect.comments ?? [];
            const pendingFiles = commentFiles[defect.id] ?? [];
            return (
              <div key={defect.id}>
                <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 hover:bg-[var(--surface-hover)]/40">
                  <button
                    type="button"
                    onClick={() => toggleExpand(defect.id)}
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  >
                    {isOpen ? (
                      <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span className="inline-flex items-center gap-1.5 font-mono text-[11.5px] font-medium">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[defect.priority] ?? 'bg-zinc-400'}`}
                      />
                      <span className={PRIORITY_TEXT[defect.priority] ?? ''}>{defect.priority}</span>
                    </span>
                    <span className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                      {defect.title}
                    </span>
                    {defect.attachments.length > 0 && (
                      <span className="font-mono text-[11px] text-[var(--text-muted)]">
                        [{defect.attachments.length} 图]
                      </span>
                    )}
                    {comments.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        <MessageSquare className="h-3 w-3" /> {comments.length}
                      </span>
                    )}
                  </button>

                  <div className="flex items-center gap-1.5">
                    {defect.status !== 'resolved' && defect.status !== 'closed' && (
                      <button
                        type="button"
                        disabled={dispatchingId === defect.id}
                        onClick={() => handleDispatchBugfix(defect.id)}
                        title="一键派发 Bugfix 交付计划"
                        className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--action-primary-bg)] px-2 py-1 text-[11.5px] font-medium text-[var(--action-primary-fg)] hover:bg-[var(--action-primary-bg-hover)] disabled:opacity-50 cursor-pointer"
                      >
                        <Rocket className="h-3 w-3" />
                        {dispatchingId === defect.id ? '派发中…' : '派发修复'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleCopyForAi(defect.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] px-2 py-1 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                    >
                      {copiedId === defect.id ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-500" /> 已复制
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> 复制给 AI
                        </>
                      )}
                    </button>
                    <select
                      value={defect.status}
                      onChange={(e) => handleStatusChange(defect.id, e.target.value)}
                      className="rounded-md border border-[var(--border-subtle)] bg-transparent px-2 py-1 text-[11.5px] text-[var(--text-secondary)] outline-none hover:border-[var(--border-default)]"
                    >
                      {Object.entries(STATUS_LABELS).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {isOpen && (
                  <div className="space-y-3 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)]/60 px-4 py-3.5">
                    {defect.description && (
                      <div className="md-editorial text-[13px]">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>
                          {defect.description}
                        </ReactMarkdown>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {defect.attachments.map((att) => {
                        const url = `/api/v1/requirements/${encodeURIComponent(slug)}/defects/${defect.id}/attachments/${att.id}`;
                        return (
                          <button
                            key={att.id}
                            type="button"
                            onClick={() => setLightbox({ url, filename: att.filename })}
                            className="group relative overflow-hidden rounded-md border border-[var(--border-subtle)]"
                          >
                            <img
                              src={url}
                              alt={att.filename}
                              className="h-18 w-26 object-cover transition group-hover:scale-105"
                            />
                          </button>
                        );
                      })}
                      {defect.attachments.length < 8 && (
                        <label className="flex h-18 w-26 cursor-pointer flex-col items-center justify-center rounded-md border border-dashed border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]">
                          <ImagePlus className="mb-1 h-3.5 w-3.5" />
                          追加截图
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            multiple
                            className="hidden"
                            onChange={(e) => handleUploadMoreImages(defect.id, e.target.files)}
                          />
                        </label>
                      )}
                    </div>

                    <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                      {comments.map((c) => {
                        const isEditing = editingCommentId === c.id;
                        const commentAtts = c.attachments ?? [];
                        return (
                          <div
                            key={c.id}
                            className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                          >
                            {isEditing ? (
                              <div className="space-y-2">
                                <textarea
                                  rows={2}
                                  value={editingCommentBody}
                                  onChange={(e) => setEditingCommentBody(e.target.value)}
                                  className="w-full rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2 text-[12.5px] outline-none"
                                />
                                <div className="flex justify-end gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingCommentId(null)}
                                    className="rounded px-2 py-1 text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                  >
                                    取消
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => handleSaveCommentEdit(c.id)}
                                    className="rounded bg-zinc-900 px-2.5 py-1 text-[11.5px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-950"
                                  >
                                    保存
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div className="flex items-start justify-between gap-2">
                                  <div className="whitespace-pre-wrap leading-relaxed">{c.body}</div>
                                  <div className="flex shrink-0 items-center gap-1 text-[var(--text-muted)]">
                                    <button
                                      type="button"
                                      title="编辑评论"
                                      onClick={() => {
                                        setEditingCommentId(c.id);
                                        setEditingCommentBody(c.body);
                                      }}
                                      className="rounded p-1 hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]"
                                    >
                                      <Pencil className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      title="删除评论"
                                      onClick={() => handleDeleteComment(c.id)}
                                      className="rounded p-1 hover:bg-[var(--surface-hover)] hover:text-rose-500"
                                    >
                                      <Trash2 className="h-3 w-3" />
                                    </button>
                                  </div>
                                </div>
                                {commentAtts.length > 0 && (
                                  <div className="mt-2 flex flex-wrap gap-2">
                                    {commentAtts.map((att) => {
                                      const url = `/api/v1/requirements/${encodeURIComponent(slug)}/comments/${c.id}/attachments/${att.id}`;
                                      return (
                                        <button
                                          key={att.id}
                                          type="button"
                                          onClick={() =>
                                            setLightbox({ url, filename: att.filename })
                                          }
                                          className="overflow-hidden rounded border border-[var(--border-subtle)]"
                                        >
                                          <img
                                            src={url}
                                            alt={att.filename}
                                            className="h-14 w-20 object-cover"
                                          />
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}

                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          value={commentDrafts[defect.id] ?? ''}
                          onChange={(e) =>
                            setCommentDrafts((prev) => ({ ...prev, [defect.id]: e.target.value }))
                          }
                          placeholder="补充排查记录或复测结果..."
                          className="min-w-[200px] flex-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[12.5px] outline-none focus:border-[var(--border-strong)]"
                        />
                        <label
                          title="为评论附加截图（最多 4 张）"
                          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[12px] text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                        >
                          <ImagePlus className="h-3.5 w-3.5" />
                          {pendingFiles.length > 0 ? `${pendingFiles.length} 图` : '附图'}
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp,image/gif"
                            multiple
                            className="hidden"
                            onChange={(e) =>
                              setCommentFiles((prev) => ({
                                ...prev,
                                [defect.id]: Array.from(e.target.files ?? []).slice(0, 4),
                              }))
                            }
                          />
                        </label>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleAddComment(defect.id)}
                          className="inline-flex items-center gap-1 rounded-[var(--radius-sm)] border border-[var(--border-default)] bg-[var(--surface-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover)] disabled:opacity-50 cursor-pointer"
                        >
                          <Send className="h-3 w-3" /> 回复
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-6"
          onClick={() => setLightbox(null)}
        >
          <div
            className="relative max-h-[90vh] max-w-[90vw] overflow-hidden rounded-xl bg-[var(--surface-card)] p-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-2 flex items-center justify-between text-[12.5px] text-[var(--text-primary)]">
              <span className="font-mono">{lightbox.filename}</span>
              <button type="button" onClick={() => setLightbox(null)}>
                <X className="h-4 w-4" />
              </button>
            </div>
            <img
              src={lightbox.url}
              alt={lightbox.filename}
              className="max-h-[80vh] max-w-[85vw] rounded-lg object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
