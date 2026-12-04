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
  Plus,
  Send,
  X,
} from 'lucide-react';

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

const PRIORITY_STYLE: Record<string, string> = {
  P0: 'bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/30',
  P1: 'bg-orange-500/15 text-orange-600 dark:text-orange-300 border-orange-500/30',
  P2: 'bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30',
  P3: 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/30',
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
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<'P0' | 'P1' | 'P2' | 'P3'>('P1');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [lightbox, setLightbox] = useState<{ url: string; filename: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeCount = defects.filter((d) => d.status === 'open' || d.status === 'in_progress').length;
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
    setError(null);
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
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交缺陷失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleStatusChange(defectId: string, nextStatus: string) {
    setError(null);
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
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新失败');
    }
  }

  async function handleUploadMoreImages(defectId: string, files: FileList | null) {
    if (!files || files.length === 0) return;
    setBusy(true);
    setError(null);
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
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传截图失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleAddComment(defectId: string) {
    const text = (commentDrafts[defectId] ?? '').trim();
    if (!text) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/requirements/${encodeURIComponent(slug)}/defects/${defectId}/comments`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ body: text }),
        },
      );
      if (!res.ok) throw new Error('评论失败');
      setCommentDrafts((prev) => ({ ...prev, [defectId]: '' }));
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : '评论失败');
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
      setTimeout(() => setCopiedId((curr) => (curr === defectId ? null : curr)), 2000);
    } catch {
      setError('复制 AI 上下文失败');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500/10 px-2.5 py-1 text-[12px] font-medium text-amber-600 dark:text-amber-300">
            <Bug className="h-3.5 w-3.5" />
            未关闭缺陷 {activeCount} / 总计 {defects.length}
          </span>
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 text-[12px]"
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
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 text-[12px]"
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
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[12.5px] font-medium text-white"
        >
          <Plus className="h-3.5 w-3.5" />
          登记缺陷
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[12.5px] text-red-600 dark:text-red-300">
          {error}
        </div>
      )}

      {formOpen && (
        <form
          onSubmit={handleCreateDefect}
          className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4"
        >
          <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
            <input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="缺陷标题（一句话描述问题）"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[13px] md:col-span-3"
            />
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as 'P0' | 'P1' | 'P2' | 'P3')}
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-1.5 text-[13px]"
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
            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] p-2.5 text-[13px]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]">
              <ImagePlus className="h-3.5 w-3.5" />
              上传截图（{selectedFiles.length}/8，PNG/JPG/WebP/GIF）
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
                className="rounded-lg border border-[var(--border-subtle)] px-3 py-1.5 text-[12.5px]"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[12.5px] font-medium text-white disabled:opacity-50"
              >
                {busy ? '提交中…' : '提交缺陷'}
              </button>
            </div>
          </div>
        </form>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-10 text-center text-[13px] text-[var(--text-muted)]">
          当前筛选条件下暂无缺陷记录。
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((defect) => {
            const isOpen = expanded.has(defect.id);
            const comments = defect.comments ?? [];
            return (
              <div
                key={defect.id}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleExpand(defect.id)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    {isOpen ? (
                      <ChevronUp className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    ) : (
                      <ChevronDown className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                    )}
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${PRIORITY_STYLE[defect.priority] ?? ''}`}
                    >
                      {defect.priority}
                    </span>
                    <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                      {defect.title}
                    </span>
                    {defect.attachments.length > 0 && (
                      <span className="text-[11px] text-[var(--text-muted)]">
                        🖼 {defect.attachments.length}
                      </span>
                    )}
                    {comments.length > 0 && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] text-[var(--text-muted)]">
                        <MessageSquare className="h-3 w-3" /> {comments.length}
                      </span>
                    )}
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopyForAi(defect.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--surface-hover)]"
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
                      className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-1 text-[11.5px]"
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
                  <div className="space-y-3 border-t border-[var(--border-subtle)] bg-[var(--surface-card)] px-4 py-3">
                    {defect.description && (
                      <div className="prose prose-sm max-w-none text-[13px] text-[var(--text-primary)] dark:prose-invert">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{defect.description}</ReactMarkdown>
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
                            className="group relative overflow-hidden rounded-lg border border-[var(--border-subtle)]"
                          >
                            <img
                              src={url}
                              alt={att.filename}
                              className="h-20 w-28 object-cover transition group-hover:scale-105"
                            />
                          </button>
                        );
                      })}
                      {defect.attachments.length < 8 && (
                        <label className="flex h-20 w-28 cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] hover:bg-[var(--surface-hover)]">
                          <ImagePlus className="mb-1 h-4 w-4" />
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
                      {comments.map((c) => (
                        <div
                          key={c.id}
                          className="rounded-lg bg-[var(--surface-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                        >
                          {c.body}
                        </div>
                      ))}
                      <div className="flex gap-2">
                        <input
                          value={commentDrafts[defect.id] ?? ''}
                          onChange={(e) =>
                            setCommentDrafts((prev) => ({ ...prev, [defect.id]: e.target.value }))
                          }
                          placeholder="补充排查记录或复测结果..."
                          className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-1.5 text-[12.5px]"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleAddComment(defect.id)}
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--accent-primary)] px-3 py-1.5 text-[12px] font-medium text-white"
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
