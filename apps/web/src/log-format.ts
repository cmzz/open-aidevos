/** Remove ANSI CSI and OSC control sequences while preserving text layout. */
export function stripAnsiCodes(text: string): string {
  return text
    .replace(/\u001B\][^\u0007]*?(?:\u0007|\u001B\\)/g, '')
    .replace(/[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g, '');
}

const sandboxStageLabels: Record<string, string> = {
  hydrate_started: 'Hydrating dependencies',
  agent_started: 'Running agent',
  agent_completed: 'Agent complete',
  verifier_started: 'Verifying candidate',
  verifier_completed: 'Verification complete',
};

export function formatSandboxStageLabel(stage: string): string {
  const normalizedStage = stage.trim();
  const knownLabel = sandboxStageLabels[normalizedStage];
  if (knownLabel) return knownLabel;
  if (!normalizedStage) return 'Unknown stage';

  const humanizedStage = normalizedStage.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  return humanizedStage.charAt(0).toUpperCase() + humanizedStage.slice(1);
}

export function formatStepDurationMs(prevIso: string | undefined, currIso: string): string | null {
  if (!prevIso) return null;

  const previousTime = Date.parse(prevIso);
  const currentTime = Date.parse(currIso);
  if (!Number.isFinite(previousTime) || !Number.isFinite(currentTime) || currentTime < previousTime) {
    return null;
  }

  const elapsedMs = currentTime - previousTime;
  if (elapsedMs < 1_000) return `+${Math.round(elapsedMs)}ms`;

  const elapsedSeconds = elapsedMs / 1_000;
  if (elapsedSeconds < 60) return `+${elapsedSeconds.toFixed(1).replace(/\.0$/, '')}s`;

  const totalSeconds = Math.floor(elapsedSeconds);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `+${minutes}m ${seconds}s`;

  const hours = Math.floor(minutes / 60);
  return `+${hours}h ${minutes % 60}m`;
}

export function isRedundantMilestoneChunk(stage: string, chunk: string): boolean {
  const normalizedChunk = stripAnsiCodes(chunk).trim();
  return normalizedChunk.length === 0 || normalizedChunk === stage.trim();
}
