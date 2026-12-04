import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileCode2, FileDiff, MessageSquarePlus, Plus } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useI18n } from '../../lib/i18n';
import type { DiffLine, ParsedDiffFile, ReviewComment } from '../../lib/types';
import { Button } from '../ui/Button';
import { Textarea } from '../ui/Input';
import { ShaPill } from './ShaPill';

export interface ReviewCommentAnchorInput {
  filePath: string;
  lineNumber: number;
  body: string;
}

export interface UnifiedDiffViewerProps {
  files: ParsedDiffFile[];
  diffSha: string | null | undefined;
  comments?: ReviewComment[];
  onAddComment?: (input: ReviewCommentAnchorInput) => Promise<void> | void;
  canComment?: boolean;
  className?: string;
}

type DiffReviewGroup = 'contracts' | 'core' | 'tests' | 'docs_config';

const DIFF_GROUP_ORDER: readonly DiffReviewGroup[] = [
  'contracts',
  'core',
  'tests',
  'docs_config',
];

const DIFF_GROUP_LABELS: Record<DiffReviewGroup, { zh: string; en: string }> = {
  contracts: { zh: '1. 契约与 Schema', en: '1. Contracts & Schema' },
  core: { zh: '2. 核心实现', en: '2. Core Implementation' },
  tests: { zh: '3. 测试验证', en: '3. Tests' },
  docs_config: { zh: '4. 文档与配置', en: '4. Docs & Config' },
};

export function classifyDiffFile(filePath: string): DiffReviewGroup {
  const lower = filePath.toLowerCase();
  if (
    lower.endsWith('.test.ts') ||
    lower.endsWith('.test.tsx') ||
    lower.endsWith('.spec.ts') ||
    lower.endsWith('.spec.tsx') ||
    lower.includes('/__tests__/')
  ) {
    return 'tests';
  }
  if (
    lower.endsWith('.sql') ||
    lower.includes('contracts/') ||
    lower.includes('migrations/') ||
    lower.includes('openapi') ||
    lower.includes('openspec/') ||
    lower.endsWith('types.ts')
  ) {
    return 'contracts';
  }
  if (
    lower.endsWith('.md') ||
    lower.endsWith('.json') ||
    lower.endsWith('.yml') ||
    lower.endsWith('.yaml') ||
    lower.includes('dockerfile')
  ) {
    return 'docs_config';
  }
  return 'core';
}

interface DiffLineAnchor {
  filePath: string;
  lineNumber: number;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

const LARGE_FILE_LINE_THRESHOLD = 350;

export function reviewCommentKey(filePath: string, lineNumber: number): string {
  return `${filePath}:${lineNumber}`;
}

export function groupReviewComments(
  comments: readonly ReviewComment[],
): Record<string, ReviewComment[]> {
  return comments.reduce<Record<string, ReviewComment[]>>((groups, comment) => {
    const key = reviewCommentKey(comment.filePath, comment.lineNumber);
    groups[key] = [...(groups[key] ?? []), comment];
    return groups;
  }, {});
}

function lineKind(rawLine: DiffLine | string): DiffLine['kind'] {
  if (typeof rawLine !== 'string') return rawLine.kind;
  if (rawLine.startsWith('+')) return 'add';
  if (rawLine.startsWith('-')) return 'del';
  return 'context';
}

function lineText(rawLine: DiffLine | string): string {
  if (typeof rawLine !== 'string') {
    const prefix = rawLine.kind === 'add' ? '+' : rawLine.kind === 'del' ? '-' : ' ';
    return `${prefix}${rawLine.content}`;
  }
  return rawLine;
}

export function getDiffLineAnchors(file: ParsedDiffFile): DiffLineAnchor[] {
  const filePath = file.newPath === '/dev/null' ? file.oldPath : file.newPath;
  const anchors: DiffLineAnchor[] = [];
  let oldLineNumber = 0;
  let newLineNumber = 0;

  for (const hunk of file.hunks) {
    const match = hunk.header.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    oldLineNumber = match?.[1] ? Number(match[1]) : oldLineNumber;
    newLineNumber = match?.[2] ? Number(match[2]) : newLineNumber;

    for (const rawLine of hunk.lines) {
      const kind = lineKind(rawLine);
      const oldAvailable = kind !== 'add' && oldLineNumber > 0;
      const newAvailable = kind !== 'del' && newLineNumber > 0;
      anchors.push({
        filePath,
        lineNumber: newAvailable ? newLineNumber : oldLineNumber,
        oldLineNumber: oldAvailable ? oldLineNumber : null,
        newLineNumber: newAvailable ? newLineNumber : null,
      });
      if (kind !== 'add') oldLineNumber += 1;
      if (kind !== 'del') newLineNumber += 1;
    }
  }

  return anchors;
}

export function UnifiedDiffViewer({
  files,
  diffSha,
  comments = [],
  onAddComment,
  canComment = false,
  className,
}: UnifiedDiffViewerProps): React.ReactElement {
  const { isZh, t } = useI18n();
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [selectedGroup, setSelectedGroup] = useState<DiffReviewGroup | 'all'>('all');
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [composerKey, setComposerKey] = useState<string | null>(null);
  const [commentDraft, setCommentDraft] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);

  const commentsByLine = useMemo(() => groupReviewComments(comments), [comments]);
  const guidedFiles = useMemo(() => {
    return [...files].sort((a, b) => {
      const ga = DIFF_GROUP_ORDER.indexOf(classifyDiffFile(a.newPath));
      const gb = DIFF_GROUP_ORDER.indexOf(classifyDiffFile(b.newPath));
      return ga !== gb ? ga - gb : a.newPath.localeCompare(b.newPath);
    });
  }, [files]);
  const groupCounts = useMemo(() => {
    const counts: Record<DiffReviewGroup, number> = {
      contracts: 0,
      core: 0,
      tests: 0,
      docs_config: 0,
    };
    for (const file of guidedFiles) {
      counts[classifyDiffFile(file.newPath)] += 1;
    }
    return counts;
  }, [guidedFiles]);
  const totals = useMemo(
    () =>
      files.reduce(
        (acc, file) => ({
          additions: acc.additions + file.additions,
          deletions: acc.deletions + file.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );

  async function submitComment(anchor: DiffLineAnchor): Promise<void> {
    const body = commentDraft.trim();
    if (!onAddComment || !body) return;
    setSubmittingComment(true);
    try {
      await onAddComment({ filePath: anchor.filePath, lineNumber: anchor.lineNumber, body });
      setCommentDraft('');
      setComposerKey(null);
    } finally {
      setSubmittingComment(false);
    }
  }

  if (files.length === 0) {
    return (
      <div
        className={cn(
          'rounded-[var(--radius-md)] border border-dashed border-[var(--border-default)] bg-[var(--surface-recessed)]/40 py-10 text-center text-[13px] text-[var(--text-muted)]',
          className,
        )}
      >
        {t('diff.empty')}
      </div>
    );
  }

  const groupFilteredFiles =
    selectedGroup === 'all'
      ? guidedFiles
      : guidedFiles.filter((file) => classifyDiffFile(file.newPath) === selectedGroup);
  const visibleFiles = selectedPath
    ? groupFilteredFiles.filter((file) => file.newPath === selectedPath)
    : groupFilteredFiles;

  return (
    <div className={cn('space-y-3', className)}>
      <div className="flex items-center justify-between gap-3 flex-wrap rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-3 py-2">
        <div className="flex items-center gap-2.5 text-[12.5px]">
          <FileDiff className="h-4 w-4 text-[var(--text-secondary)]" />
          <span className="font-medium text-[var(--text-primary)] font-mono-tabular">
            {t('diff.fileSummary', { count: files.length })}
          </span>
          <span className="font-mono-tabular text-[var(--diff-add-fg)]">+{totals.additions}</span>
          <span className="font-mono-tabular text-[var(--diff-del-fg)]">-{totals.deletions}</span>
          <span className="text-[var(--text-muted)]">
            {t('diff.commentSummary', { count: comments.length })}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {(selectedPath || selectedGroup !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSelectedPath(null);
                setSelectedGroup('all');
              }}
              className="text-[11.5px] text-[var(--accent-primary-text)] hover:underline cursor-pointer"
            >
              {t('diff.showAllFiles')}
            </button>
          )}
          <ShaPill label={t('common.diffSha')} sha={diffSha} length={16} />
        </div>
      </div>

      {/* Linear-style Guided Review Tour (Contracts -> Core -> Tests -> Docs/Config) */}
      {guidedFiles.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          <button
            type="button"
            onClick={() => {
              setSelectedGroup('all');
              setSelectedPath(null);
            }}
            className={cn(
              'rounded-md border px-2 py-0.5 font-medium transition cursor-pointer',
              selectedGroup === 'all'
                ? 'border-[var(--border-strong)] bg-[var(--surface-active)] text-[var(--text-primary)]'
                : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]',
            )}
          >
            {isZh ? '引导审阅 · 全部' : 'Guided · All'} ({guidedFiles.length})
          </button>
          {DIFF_GROUP_ORDER.filter((g) => groupCounts[g] > 0).map((group) => (
            <button
              key={group}
              type="button"
              onClick={() => {
                setSelectedGroup(group);
                setSelectedPath(null);
              }}
              className={cn(
                'rounded-md border px-2 py-0.5 font-medium transition cursor-pointer',
                selectedGroup === group
                  ? 'border-[var(--border-strong)] bg-[var(--surface-active)] text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]',
              )}
            >
              {isZh ? DIFF_GROUP_LABELS[group].zh : DIFF_GROUP_LABELS[group].en} ({groupCounts[group]})
            </button>
          ))}
        </div>
      )}

      {groupFilteredFiles.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {groupFilteredFiles.map((file) => {
            const active = selectedPath === file.newPath;
            return (
              <button
                key={file.newPath}
                type="button"
                onClick={() => setSelectedPath(active ? null : file.newPath)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-[var(--radius-xs)] border px-2 py-1 text-[11.5px] font-mono-tabular cursor-pointer transition-colors',
                  active
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-muted)] text-[var(--text-primary)]'
                    : 'border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]',
                )}
              >
                <FileCode2 className="h-3 w-3 shrink-0 opacity-75" />
                <span className="truncate max-w-[260px]">{file.newPath}</span>
                <span className="text-[var(--diff-add-fg)]">+{file.additions}</span>
                <span className="text-[var(--diff-del-fg)]">-{file.deletions}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="space-y-3">
        {visibleFiles.map((file) => {
          const anchors = getDiffLineAnchors(file);
          const totalLines = file.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
          const isCollapsed =
            expandedOverrides[file.newPath] !== undefined
              ? !expandedOverrides[file.newPath]
              : totalLines > LARGE_FILE_LINE_THRESHOLD;

          return (
            <div
              key={file.newPath}
              className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-recessed)] overflow-hidden"
            >
              <button
                type="button"
                onClick={() =>
                  setExpandedOverrides((prev) => ({ ...prev, [file.newPath]: isCollapsed }))
                }
                className="flex w-full items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-2 text-left cursor-pointer hover:bg-[var(--surface-hover)]"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" />
                  )}
                  <span className="font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)] truncate">
                    {file.newPath}
                  </span>
                </div>
                <div className="flex items-center gap-2 font-mono-tabular text-[11.5px] shrink-0">
                  <span className="text-[var(--diff-add-fg)]">+{file.additions}</span>
                  <span className="text-[var(--diff-del-fg)]">-{file.deletions}</span>
                </div>
              </button>

              {isCollapsed ? (
                <div className="px-4 py-3 text-[12px] text-[var(--text-muted)]">
                  {t('diff.collapsed', { count: totalLines })}
                </div>
              ) : (
                <div className="overflow-x-auto py-1 font-mono-tabular text-[12px] leading-[1.55]">
                  {file.hunks.map((hunk, hunkIndex) => {
                    const hunkOffset = file.hunks
                      .slice(0, hunkIndex)
                      .reduce((sum, previous) => sum + previous.lines.length, 0);
                    return (
                      <div key={`${hunk.header}:${hunkIndex}`}>
                        <div className="px-3 py-0.5 bg-[var(--diff-hunk-bg)] text-[var(--diff-hunk-fg)] select-none">
                          {hunk.header}
                        </div>
                        {hunk.lines.map((rawLine, lineIndex) => {
                          const lineAnchor = anchors[hunkOffset + lineIndex];
                          if (!lineAnchor) return null;
                          const key = reviewCommentKey(lineAnchor.filePath, lineAnchor.lineNumber);
                          const lineComments = commentsByLine[key] ?? [];
                          const kind = lineKind(rawLine);
                          return (
                            <React.Fragment key={`${key}:${lineIndex}`}>
                              <div
                                className={cn(
                                  'group flex min-w-max items-stretch whitespace-pre',
                                  kind === 'add' && 'bg-[var(--diff-add-bg)] text-[var(--diff-add-fg)]',
                                  kind === 'del' && 'bg-[var(--diff-del-bg)] text-[var(--diff-del-fg)]',
                                  kind === 'context' && 'text-[var(--text-secondary)]',
                                )}
                              >
                                <span className="w-12 shrink-0 select-none border-r border-[var(--border-subtle)] px-2 text-right text-[10.5px] text-[var(--text-muted)]">
                                  {lineAnchor.oldLineNumber ?? ''}
                                </span>
                                <span className="w-12 shrink-0 select-none border-r border-[var(--border-subtle)] px-2 text-right text-[10.5px] text-[var(--text-muted)]">
                                  {lineAnchor.newLineNumber ?? ''}
                                </span>
                                <span className="px-2">{lineText(rawLine)}</span>
                                {canComment && onAddComment && (
                                  <button
                                    type="button"
                                    title={t('diff.addComment')}
                                    aria-label={`${t('diff.addComment')} ${lineAnchor.filePath}:${lineAnchor.lineNumber}`}
                                    onClick={() => {
                                      setComposerKey(composerKey === key ? null : key);
                                      setCommentDraft('');
                                    }}
                                    className="ml-2 mr-1 hidden h-5 w-5 shrink-0 items-center justify-center rounded-[var(--radius-xs)] bg-[var(--surface-elevated)] text-[var(--text-secondary)] opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100 sm:flex"
                                  >
                                    <Plus className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                              {lineComments.length > 0 && (
                                <div className="border-y border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-14 py-2">
                                  <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                                    <MessageSquarePlus className="h-3 w-3" />
                                    {t('diff.commentThread')}
                                  </div>
                                  <div className="space-y-1.5">
                                    {lineComments.map((comment) => (
                                      <div
                                        key={comment.id}
                                        className="rounded-[var(--radius-xs)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-2.5 py-2"
                                      >
                                        <div className="mb-1 flex items-center justify-between gap-3 text-[10.5px] text-[var(--text-muted)]">
                                          <span className="truncate">{comment.authorSubject}</span>
                                          <time>{new Date(comment.createdAt).toLocaleString()}</time>
                                        </div>
                                        <div className="whitespace-pre-wrap text-[11.5px] text-[var(--text-secondary)]">
                                          {comment.body}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                              {composerKey === key && (
                                <div className="border-y border-[var(--accent-primary)] bg-[var(--surface-elevated)] px-14 py-2.5">
                                  <label className="mb-1.5 block text-[11px] font-medium text-[var(--text-secondary)]">
                                    {t('diff.commentPlaceholder')}
                                  </label>
                                  <Textarea
                                    rows={3}
                                    autoFocus
                                    value={commentDraft}
                                    onChange={(event) => setCommentDraft(event.target.value)}
                                  />
                                  <div className="mt-2 flex justify-end gap-2">
                                    <Button
                                      variant="ghost"
                                      size="xs"
                                      onClick={() => setComposerKey(null)}
                                    >
                                      {t('common.cancel')}
                                    </Button>
                                    <Button
                                      variant="primary"
                                      size="xs"
                                      loading={submittingComment}
                                      disabled={!commentDraft.trim()}
                                      onClick={() => void submitComment(lineAnchor)}
                                    >
                                      {t('diff.submitComment')}
                                    </Button>
                                  </div>
                                </div>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
