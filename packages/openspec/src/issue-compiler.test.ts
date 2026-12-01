import { describe, expect, it } from 'vitest';
import { compileIssueToOpenSpecDraft } from './issue-compiler.js';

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
});
