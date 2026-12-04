import React, { useMemo } from 'react';
import { diffLines } from 'diff';

export function DocumentDiffView({
  beforeLabel,
  afterLabel,
  beforeText,
  afterText,
}: {
  beforeLabel: string;
  afterLabel: string;
  beforeText: string;
  afterText: string;
}): React.ReactElement {
  const parts = useMemo(() => diffLines(beforeText || '', afterText || ''), [beforeText, afterText]);
  const hasChanges = parts.some((p) => p.added || p.removed);

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface-card)] px-3 py-2 text-[12px]">
        <span className="font-mono text-red-500">- {beforeLabel}</span>
        <span className="font-mono text-emerald-600 dark:text-emerald-400">+ {afterLabel}</span>
      </div>
      {!hasChanges ? (
        <div className="py-8 text-center text-[13px] text-[var(--text-muted)]">
          两个版本的当前文档内容完全一致。
        </div>
      ) : (
        <pre className="max-h-[420px] overflow-auto p-3 font-mono text-[12px] leading-relaxed">
          {parts.map((part, idx) => {
            const cls = part.added
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : part.removed
                ? 'bg-red-500/15 text-red-700 dark:text-red-300'
                : 'text-[var(--text-muted)]';
            const prefix = part.added ? '+ ' : part.removed ? '- ' : '  ';
            return (
              <div key={idx} className={cls}>
                {part.value
                  .replace(/\n$/, '')
                  .split('\n')
                  .map((line, li) => (
                    <div key={li} className="px-2">
                      {prefix}
                      {line}
                    </div>
                  ))}
              </div>
            );
          })}
        </pre>
      )}
    </div>
  );
}
