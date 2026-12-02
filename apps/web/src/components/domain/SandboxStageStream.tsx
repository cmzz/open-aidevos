import React, { useMemo, useState } from 'react';
import { Lock, Shield, Terminal, WifiOff } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { LiveLogEntry } from '../../lib/types';
import { formatSandboxStageLabel, formatStepDurationMs, isRedundantMilestoneChunk, stripAnsiCodes } from '../../log-format';
import { Badge } from '../ui/Badge';

interface SandboxStageStreamProps {
  logs: LiveLogEntry[];
  runState: string;
  className?: string;
}

export function SandboxStageStream({
  logs,
  runState,
  className,
}: SandboxStageStreamProps): React.ReactElement {
  const [stageFilter, setStageFilter] = useState<'all' | 'hydrate' | 'agent' | 'verifier'>('all');

  const activePhase = useMemo(() => {
    const lastStage = logs[logs.length - 1]?.stage ?? '';
    if (lastStage.includes('verifier')) return 'verifier';
    if (lastStage.includes('agent')) return 'agent';
    if (lastStage.includes('hydrate')) return 'hydrate';
    return null;
  }, [logs]);

  const filteredLogs = useMemo(() => {
    if (stageFilter === 'all') return logs;
    return logs.filter((entry) => entry.stage.toLowerCase().includes(stageFilter));
  }, [logs, stageFilter]);

  const airlockStages = [
    {
      id: 'hydrate' as const,
      title: '1. Hydrate',
      policy: 'mirror-only · --ignore-scripts',
      icon: Shield,
    },
    {
      id: 'agent' as const,
      title: '2. Agent',
      policy: 'network=gateway-only · zero-secret',
      icon: Lock,
    },
    {
      id: 'verifier' as const,
      title: '3. Verifier',
      policy: 'network=none · read-only bundle',
      icon: WifiOff,
    },
  ];

  return (
    <div className={cn('space-y-3', className)}>
      {/* Three-Stage Airlock Posture Bar */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
        {airlockStages.map((stage) => {
          const Icon = stage.icon;
          const isActive = activePhase === stage.id && runState === 'running';
          const isSelected = stageFilter === stage.id;
          return (
            <button
              key={stage.id}
              type="button"
              onClick={() => setStageFilter(isSelected ? 'all' : stage.id)}
              className={cn(
                'flex items-center gap-2.5 rounded-[var(--radius-sm)] border px-3 py-2 text-left cursor-pointer transition-colors',
                isSelected
                  ? 'border-[var(--accent-primary)] bg-[var(--accent-primary-muted)]'
                  : isActive
                    ? 'border-[var(--status-info-border)] bg-[var(--status-info-bg)]'
                    : 'border-[var(--border-default)] bg-[var(--surface-recessed)] hover:bg-[var(--surface-hover)]',
              )}
            >
              <Icon className="h-4 w-4 text-[var(--text-secondary)] shrink-0" />
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <span>{stage.title}</span>
                  {isActive && <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-info-fg)] animate-pulse" />}
                </div>
                <div className="text-[10.5px] font-mono-tabular text-[var(--text-muted)] truncate">
                  {stage.policy}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Stream Output */}
      <div className="rounded-[var(--radius-md)] border border-[var(--border-default)] bg-[var(--surface-recessed)] overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
          <div className="flex items-center gap-2 text-[12px] font-medium text-[var(--text-secondary)]">
            <Terminal className="h-3.5 w-3.5" />
            <span>Sandbox Telemetry Stream ({filteredLogs.length} events)</span>
          </div>
          {stageFilter !== 'all' && (
            <button
              type="button"
              onClick={() => setStageFilter('all')}
              className="text-[11.5px] text-[var(--accent-primary-text)] hover:underline cursor-pointer"
            >
              Show all stages
            </button>
          )}
        </div>

        <div className="max-h-[420px] overflow-y-auto divide-y divide-[var(--border-subtle)]">
          {filteredLogs.length === 0 ? (
            <div className="px-4 py-8 text-center text-[12.5px] text-[var(--text-muted)]">
              {runState === 'running'
                ? 'Waiting for live sandbox telemetry chunks...'
                : 'No live sandbox logs captured in this browser session.'}
            </div>
          ) : (
            filteredLogs.map((entry, idx) => {
              const duration = formatStepDurationMs(
                idx > 0 ? filteredLogs[idx - 1]?.timestamp : undefined,
                entry.timestamp,
              );
              const cleaned = stripAnsiCodes(entry.chunk);
              return (
                <div key={`${entry.timestamp}-${idx}`} className="px-3.5 py-2.5 text-[12px]">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge variant="success">{formatSandboxStageLabel(entry.stage)}</Badge>
                    <time
                      className="font-mono-tabular text-[11px] text-[var(--text-muted)]"
                      dateTime={entry.timestamp}
                    >
                      {new Date(entry.timestamp).toLocaleTimeString()}
                    </time>
                    {duration && (
                      <Badge variant="info" className="font-mono-tabular">
                        {duration}
                      </Badge>
                    )}
                  </div>
                  {!isRedundantMilestoneChunk(entry.stage, entry.chunk) && (
                    <pre className="mt-2 whitespace-pre-wrap break-words rounded-[var(--radius-xs)] bg-[var(--surface-canvas)] border border-[var(--border-subtle)] p-2.5 font-mono-tabular text-[12px] leading-relaxed text-[var(--text-primary)]">
                      {cleaned}
                    </pre>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
