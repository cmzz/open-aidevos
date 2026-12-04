import React from 'react';
import { CheckCircle2, Eye, HelpCircle, ShieldAlert, Sparkles, XCircle } from 'lucide-react';
import type { AiContextBoard } from './aiContextParser';

export function AiContextBoardView({
  board,
  onOpenDemo,
}: {
  board: AiContextBoard;
  onOpenDemo?: (demoPath: string) => void;
}): React.ReactElement {
  return (
    <div className="space-y-4">
      {board.conclusions.length > 0 && (
        <div className="rounded-xl border border-blue-500/25 bg-blue-500/5 p-4">
          <div className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-300">
            <Sparkles className="h-3.5 w-3.5" />
            核心结论
          </div>
          <ul className="space-y-1.5 text-[13.5px] text-[var(--text-primary)]">
            {board.conclusions.map((c, idx) => (
              <li key={idx} className="flex items-start gap-2">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
                <span>{c.replace(/\*\*/g, '')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {board.features.map((feat) => (
          <div
            key={feat.id}
            className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-4"
          >
            <div className="space-y-3">
              <div className="flex items-start gap-2.5">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--accent-primary)] text-[11.5px] font-bold text-white">
                  {feat.id}
                </span>
                <div>
                  <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                    {feat.title}
                  </div>
                  {feat.summary && (
                    <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">{feat.summary}</p>
                  )}
                </div>
              </div>

              {feat.rules.length > 0 && (
                <div>
                  <div className="mb-1 text-[11px] font-semibold uppercase text-[var(--text-muted)]">
                    规则
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {feat.rules.map((r, i) => (
                      <span
                        key={i}
                        className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-0.5 text-[12px] text-[var(--text-primary)]"
                      >
                        {r}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {feat.exclusions.length > 0 && (
                <div>
                  <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold uppercase text-red-500">
                    <XCircle className="h-3 w-3" /> 不做
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {feat.exclusions.map((x, i) => (
                      <span
                        key={i}
                        className="rounded-md border border-red-500/20 bg-red-500/5 px-2 py-0.5 text-[12px] text-red-600 dark:text-red-300"
                      >
                        {x}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {feat.acceptance.length > 0 && (
                <div>
                  <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold uppercase text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3 w-3" /> 验收
                  </div>
                  <ul className="space-y-1 text-[12px] text-[var(--text-primary)]">
                    {feat.acceptance.map((a, i) => (
                      <li key={i}>• {a}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {feat.demos.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--border-subtle)] pt-2.5">
                {feat.demos.map((demoPath) => (
                  <button
                    key={demoPath}
                    type="button"
                    onClick={() => onOpenDemo?.(demoPath)}
                    className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-card)] px-2 py-1 font-mono text-[11.5px] text-[var(--accent-primary)] ring-1 ring-[var(--border-subtle)] hover:bg-[var(--surface-hover)]"
                  >
                    <Eye className="h-3 w-3" />
                    {demoPath}
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        {board.constraints.length > 0 && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5">
            <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
              <ShieldAlert className="h-3.5 w-3.5 text-amber-500" /> 全局约束
            </div>
            <ul className="space-y-1 text-[12px] text-[var(--text-muted)]">
              {board.constraints.map((c, i) => (
                <li key={i}>• {c}</li>
              ))}
            </ul>
          </div>
        )}

        {board.pending.length > 0 && (
          <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-3.5">
            <div className="mb-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-amber-600 dark:text-amber-300">
              <HelpCircle className="h-3.5 w-3.5" /> 待验证
            </div>
            <ul className="space-y-1 text-[12px] text-[var(--text-primary)]">
              {board.pending.map((p, i) => (
                <li key={i}>• {p}</li>
              ))}
            </ul>
          </div>
        )}

        {board.dev.length > 0 && (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5">
            <div className="mb-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
              开发元信息
            </div>
            <dl className="space-y-1 text-[12px]">
              {board.dev.map((item, i) => (
                <div key={i} className="flex justify-between gap-2">
                  <dt className="text-[var(--text-muted)]">{item.key}</dt>
                  <dd className="font-mono text-[var(--text-primary)]">{item.value}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </div>
  );
}
