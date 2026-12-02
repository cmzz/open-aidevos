import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { compileIssueToOpenSpecDraft } from './issue-compiler.js';
import { scanOpenSpecChangesFromDir } from './repo-scanner.js';

describe('016 Issue -> OpenSpec Compiler', () => {
  it('compiles an issue into a deterministic, lint-ready repo-native OpenSpec draft bundle', () => {
    const draft = compileIssueToOpenSpecDraft({
      issueNumber: 42,
      title: 'Add health check uptime field',
      body: `Update \`src/health.ts\` and \`tests/health.test.ts\`.\n\n- [ ] Include uptimeSeconds in GET /healthz\n- [ ] Add unit test verifying numeric uptime`,
    });

    expect(draft.changeKey).toBe('issue-42-add-health-check-uptime-field');
    expect(draft.lint.ready).toBe(true);
    expect(draft.spec.targetPaths).toEqual(['src/health.ts', 'tests/health.test.ts']);
    expect(Object.keys(draft.files)).toContain(
      'openspec/changes/issue-42-add-health-check-uptime-field/proposal.md',
    );
    expect(Object.keys(draft.files)).toContain(
      'openspec/changes/issue-42-add-health-check-uptime-field/tasks.md',
    );
  });

  it('emits canonical change keys and H3 scenarios that survive repo scanning', () => {
    const title = `${'A deliberately long issue title '.repeat(3)}trailing---`;
    const draft = compileIssueToOpenSpecDraft({
      issueNumber: 'ABC_123',
      title,
      body: '- [ ] Ship the requested behavior',
    });

    expect(draft.changeKey).toMatch(/^[a-z0-9][a-z0-9-]*$/);
    expect(draft.changeKey.length).toBeLessThanOrEqual(63);
    expect(draft.changeKey.endsWith('-')).toBe(false);

    const specFile = Object.entries(draft.files).find(([filePath]) =>
      filePath.endsWith('/spec.md'),
    );
    expect(specFile?.[1]).toContain('### Scenario: Issue #ABC_123 resolved');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aidevos-openspec-compile-'));
    try {
      for (const [relativePath, content] of Object.entries(draft.files)) {
        const filePath = path.join(tmpRoot, relativePath);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content, 'utf8');
      }

      const scan = scanOpenSpecChangesFromDir(tmpRoot);
      expect(scan.rejected).toEqual([]);
      expect(scan.discovered).toHaveLength(1);
      expect(scan.discovered[0]?.changeKey).toBe(draft.changeKey);
      expect(scan.discovered[0]?.lint.ready).toBe(true);
      expect(scan.discovered[0]?.spec.acceptanceCriteria).toContain(
        'Issue #ABC_123 resolved',
      );

      const scannedSpec = scan.discovered[0]?.files.find((file) =>
        file.relativePath.endsWith('/spec.md'),
      );
      expect(scannedSpec?.content).toContain('### Scenario:');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
