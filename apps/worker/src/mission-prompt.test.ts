import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAgentMissionPrompt } from './index.js';

describe('buildAgentMissionPrompt', () => {
  it('composes WORKFLOW.md, OpenSpec files, target paths, and g-1 failure feedback cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-prompt-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'WORKFLOW.md'), 'Always run strict type checks and keep zero secrets.');
      const specDir = path.join(tmpDir, 'openspec', 'changes', '019-demo');
      fs.mkdirSync(specDir, { recursive: true });
      fs.writeFileSync(path.join(specDir, 'proposal.md'), '# Proposal: Add Metric\nExpose /metrics counter.');
      fs.writeFileSync(path.join(specDir, 'tasks.md'), '- [ ] Implement counter\n- [ ] Add unit test');

      const prompt = buildAgentMissionPrompt({
        workdir: tmpDir,
        specChangeKey: '019-demo',
        generation: 2,
        targetPaths: ['src/metrics.ts', 'tests/metrics.test.ts'],
        previousFailureFeedback: [
          {
            generation: 1,
            kind: 'verification',
            slot: 'verify-verify',
            failureCode: 'verification_failed',
            exitCode: 1,
            commands: ['pnpm test'],
            logs: 'FAIL tests/metrics.test.ts: expected 1 to be 2',
          },
        ],
      });

      expect(prompt).toContain('generation g2');
      expect(prompt).toContain('In-Repo WORKFLOW.md Policy');
      expect(prompt).toContain('Always run strict type checks');
      expect(prompt).toContain('OpenSpec proposal.md');
      expect(prompt).toContain('OpenSpec tasks.md');
      expect(prompt).toContain('`src/metrics.ts`');
      expect(prompt).toContain('Previous Generation Verification Failure (MUST FIX IN g2)');
      expect(prompt).toContain('FAIL tests/metrics.test.ts: expected 1 to be 2');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
