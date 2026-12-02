import React from 'react';
import { CheckCircle2, Lock, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { EvidenceResponse } from '../../lib/types';
import { Badge } from '../ui/Badge';
import { GenerationBadge } from './GenerationBadge';
import { ShaPill } from './ShaPill';

interface AttestationSealProps {
  evidenceView: EvidenceResponse;
  className?: string;
}

export function AttestationSeal({ evidenceView, className }: AttestationSealProps): React.ReactElement {
  const { run, evidence, tasks } = evidenceView;
  const attestation = evidence.find((e) => e.kind === 'attestation');
  const hasEnvelope = Boolean(attestation?.envelope?.signature);
  const headMatched = Boolean(run.headSha && (!attestation?.headSha || attestation.headSha === run.headSha));
  const diffMatched = Boolean(run.diffSha && (!attestation?.diffSha || attestation.diffSha === run.diffSha));
  const verifierPassed = tasks
    .filter((t) => t.kind === 'script')
    .every((t) => t.state === 'succeeded');
  const hasVerifier = tasks.some((t) => t.kind === 'script');
  const isStale = evidenceView.pullRequest?.state === 'stale';

  const isFullyAttested = hasEnvelope && headMatched && diffMatched && !isStale;

  const checks = [
    { label: 'Exact HEAD SHA bound', ok: Boolean(run.headSha) && headMatched },
    { label: 'Canonical binary DIFF_SHA bound', ok: Boolean(run.diffSha) && diffMatched },
    {
      label: hasVerifier ? 'Offline verifier (network=none) passed' : 'Verification tasks recorded',
      ok: hasVerifier ? verifierPassed : evidence.some((e) => e.kind === 'verification'),
    },
    {
      label: hasEnvelope ? `Attested by ${attestation?.envelope?.keyId}` : 'HMAC / KMS Attestation envelope',
      ok: hasEnvelope,
    },
  ];

  return (
    <div
      className={cn(
        'rounded-[var(--radius-md)] border p-4 space-y-3',
        isStale
          ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)]'
          : isFullyAttested
            ? 'border-[var(--status-attested-border)] bg-[var(--surface-elevated)]'
            : 'border-[var(--status-warning-border)] bg-[var(--surface-elevated)]',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {isFullyAttested ? (
            <ShieldCheck className="h-4.5 w-4.5 text-[var(--status-attested-fg)] shrink-0" />
          ) : (
            <ShieldAlert className="h-4.5 w-4.5 text-[var(--status-warning-fg)] shrink-0" />
          )}
          <span className="text-[13px] font-semibold text-[var(--text-primary)]">
            Fail-Closed Cryptographic Seal
          </span>
        </div>
        <Badge variant={isStale ? 'danger' : isFullyAttested ? 'attested' : 'warning'} dot>
          {isStale ? 'STALE GEN' : isFullyAttested ? 'ATTESTED' : 'UNVERIFIED'}
        </Badge>
      </div>

      {/* Strictly separate HEAD_SHA and DIFF_SHA pills */}
      <div className="flex flex-wrap items-center gap-1.5">
        <GenerationBadge generation={run.generation} stale={isStale} />
        <ShaPill label="HEAD" sha={run.headSha} mismatch={Boolean(run.headSha) && !headMatched} />
        <ShaPill label="DIFF" sha={run.diffSha} length={16} mismatch={Boolean(run.diffSha) && !diffMatched} />
      </div>

      <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
        {checks.map((item) => (
          <div key={item.label} className="flex items-center gap-2 text-[12px]">
            {item.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-[var(--status-attested-fg)] shrink-0" />
            ) : (
              <XCircle className="h-3.5 w-3.5 text-[var(--status-danger-fg)] shrink-0" />
            )}
            <span className={item.ok ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}>
              {item.label}
            </span>
          </div>
        ))}
      </div>

      {!isFullyAttested && (
        <div className="flex items-start gap-2 rounded-[var(--radius-sm)] border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2.5 py-2 text-[11.5px] text-[var(--status-warning-fg)]">
          <Lock className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>
            Fail-Closed Policy: PR/MR approval and publication require exact (generation, head_sha, diff_sha)
            attestation binding.
          </span>
        </div>
      )}
    </div>
  );
}
