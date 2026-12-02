import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileCode2, FileDiff } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { DiffLine, ParsedDiffFile } from '../../lib/types';
import { ShaPill } from './ShaPill';

interface UnifiedDiffViewerProps {
  files: ParsedDiffFile[];
  diffSha: string | null | undefined;
  className?: string;
}

const LARGE_FILE_LINE_THRESHOLD = 350;

export function UnifiedDiffViewer({
  files,
  diffSha,
  className,
}: UnifiedDiffViewerProps): React.ReactElement {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});

  const totals = useMemo(
    () =>
      files.reduce(
        (acc, f) => ({ additions: acc.additions + f.additions, deletions: acc.deletions + f.deletions }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );

  if (files.length === 0) {
    return (
      <div
        className={cn(
          'rounded-[var(--radius-md)] border border-dashed border-[var(--border-default)] bg-[var(--surface-recessed)]/40 py-10 text-center text-[13px] text-[var(--text-muted)]',
          className,
        )}
      >
        No candidate diff uploaded yet.
      </div>
    );
  }

  const visibleFiles = selectedPath ? files.filter((f) => f.newPath === selectedPath) : files;

  return (
    <div className={cn('space-y-3', className)}>
      {/* Summary Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--surface-recessed)] px-3 py-2">
        <div className="flex items-center gap-2.5 text-[12.5px]">
          <FileDiff className="h-4 w-4 text-[var(--text-secondary)]" />
          <span className="font-medium text-[var(--text-primary)] font-mono-tabular">
            {files.length} file{files.length === 1 ? '' : 's'}
          </span>
          <span className="font-mono-tabular text-[var(--diff-add-fg)]">+{totals.additions}</span>
          <span className="font-mono-tabular text-[var(--diff-del-fg)]">-{totals.deletions}</span>
        </div>
        <div className="flex items-center gap-2">
          {selectedPath && (
            <button
              type="button"
              onClick={() => setSelectedPath(null)}
              className="text-[11.5px] text-[var(--accent-primary-text)] hover:underline cursor-pointer"
            >
              Show all files
            </button>
          )}
          <ShaPill label="DIFF" sha={diffSha} length={16} />
        </div>
      </div>

      {/* Compact File Tree Pills */}
      {files.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {files.map((file) => {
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

      {/* Per-File Hunks */}
      <div className="space-y-3">
        {visibleFiles.map((file) => {
          const totalLines = file.hunks.reduce((sum, h) => sum + h.lines.length, 0);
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
                  Large diff collapsed ({totalLines} lines). Click header to expand.
                </div>
              ) : (
                <div className="overflow-x-auto py-1 font-mono-tabular text-[12px] leading-[1.55]">
                  {file.hunks.map((hunk, hIdx) => (
                    <div key={hIdx}>
                      <div className="px-3 py-0.5 bg-[var(--diff-hunk-bg)] text-[var(--diff-hunk-fg)] select-none">
                        {hunk.header}
                      </div>
                      {hunk.lines.map((rawLine: DiffLine | string, lIdx: number) => {
                        const kind =
                          typeof rawLine === 'string'
                            ? rawLine.startsWith('+')
                              ? 'add'
                              : rawLine.startsWith('-')
                                ? 'del'
                                : 'context'
                            : rawLine.kind;
                        const text =
                          typeof rawLine === 'string'
                            ? rawLine
                            : `${kind === 'add' ? '+' : kind === 'del' ? '-' : ' '}${rawLine.content}`;
                        return (
                          <div
                            key={lIdx}
                            className={cn(
                              'px-3 whitespace-pre',
                              kind === 'add' && 'bg-[var(--diff-add-bg)] text-[var(--diff-add-fg)]',
                              kind === 'del' && 'bg-[var(--diff-del-bg)] text-[var(--diff-del-fg)]',
                              kind === 'context' && 'text-[var(--text-secondary)]',
                            )}
                          >
                            {text}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
