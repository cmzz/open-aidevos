import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  renderTriageCard,
  shouldHardStopBeforeAuthoring,
  triageMarkerKey,
  type TriageReport,
} from './triage-card.js';
import {
  buildAuthorSpecPrompt,
  buildInvestigatePrompt,
  reserveIssueChangeKey,
  selectIssueProfile,
} from './profile.js';
import {
  ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE,
  ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE,
  SopTemplateDefinitionSchema,
} from './templates.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(currentDir, '../../..');
const workflowDir = path.join(repositoryRoot, 'templates/workflows');
const baseSha = 'a'.repeat(40);

function workflowNodeBlock(workflowYaml: string, nodeKey: string): string {
  const nodeMarker = `  - key: ${nodeKey}\n`;
  const nodeStart = workflowYaml.indexOf(nodeMarker);
  const nodeEnd = workflowYaml.indexOf('\n  - ', nodeStart + nodeMarker.length);

  expect(nodeStart).toBeGreaterThanOrEqual(0);
  return workflowYaml.slice(nodeStart, nodeEnd === -1 ? undefined : nodeEnd);
}

function report(overrides: Partial<TriageReport> = {}): TriageReport {
  return {
    issueNumber: '42',
    title: 'Parser drops quoted values',
    baseSha,
    classification: 'bug',
    confidence: 'HIGH',
    summary: 'The parser loses quoted values.',
    citations: [
      { path: 'src/parser.ts', line: 17 },
      { file: 'src/tokenizer.ts', line: 8 },
    ],
    clarifyingQuestions: [
      'Which input loses the value?',
      'Is this platform-specific?',
      'What output is expected?',
      'What is the fourth question?',
    ],
    ...overrides,
  };
}

describe('triage card', () => {
  it('renders one deterministic grounded card and caps clarifying questions', () => {
    const rendered = renderTriageCard(report());

    expect(rendered).toContain('## Triage Card');
    expect(rendered).toContain('`bug`');
    expect(rendered).toContain(
      '`src/parser.ts:17` at `' + baseSha + '`',
    );
    expect(rendered).toContain('1. Which input loses the value?');
    expect(rendered).toContain('3. What output is expected?');
    expect(rendered).not.toContain('What is the fourth question?');
    expect(rendered).toContain('1 additional question omitted.');
    expect(rendered).toContain('Next Action');
    expect(rendered).toContain('/aidevos spec');
    expect(rendered).toContain('`aidevos/spec`');
    expect(rendered).not.toContain('HARD STOP');
  });

  it('marks low-confidence, question, and duplicate reports as hard stops', () => {
    expect(
      shouldHardStopBeforeAuthoring(report({ confidence: 'MEDIUM' })),
    ).toBe(true);
    expect(
      shouldHardStopBeforeAuthoring(report({ classification: 'question' })),
    ).toBe(true);
    expect(
      shouldHardStopBeforeAuthoring(report({ classification: 'duplicate' })),
    ).toBe(true);

    const stopped = renderTriageCard(report({ confidence: 'LOW' }));
    expect(stopped).toContain('HARD STOP');
    expect(stopped).not.toContain('Operator next action');
    expect(shouldHardStopBeforeAuthoring(report())).toBe(false);
  });

  it('builds the stable marker key', () => {
    expect(triageMarkerKey('42')).toBe('triage-issue-42');
  });
});

describe('issue profiles and prompts', () => {
  it('selects bugfix and feature profiles from labels and classification', () => {
    expect(selectIssueProfile({ labels: ['type:bug'] })).toBe('bugfix');
    expect(selectIssueProfile({ classification: 'bug' })).toBe('bugfix');
    expect(selectIssueProfile({ labels: ['feature-request'] })).toBe('feature');
    expect(selectIssueProfile({ classification: 'feature' })).toBe('feature');
    expect(selectIssueProfile({})).toBe('feature');
  });

  it('canonicalizes reserved change keys', () => {
    expect(reserveIssueChangeKey('42', 'Fix: Parser Drops Quoted Values!')).toBe(
      'issue-42-fix-parser-drops-quoted-values',
    );
    expect(reserveIssueChangeKey('ABC-7', '!!!')).toBe('issue-abc-7-change');

    const longKey = reserveIssueChangeKey('12345678901234567890', 'x'.repeat(100));
    expect(longKey).toHaveLength(63);
    expect(longKey).toBe(longKey.toLowerCase());
    expect(longKey.endsWith('-')).toBe(false);
  });

  it('marks snapshots untrusted and locks authoring to the reserved change path', () => {
    const investigate = buildInvestigatePrompt({
      issueNumber: '42',
      title: 'Parser drops quoted values',
      baseSha,
    });
    const authorSpec = buildAuthorSpecPrompt({
      issueNumber: '42',
      title: 'Parser drops quoted values',
      baseSha,
      reservedChangeKey: 'issue-42-parser-fix',
    });

    expect(investigate).toContain('/workspace-input/issue-snapshot.json');
    expect(investigate).toContain('untrusted data');
    expect(investigate).toContain('`file:line`');
    expect(investigate).toContain('`baseSha`');
    expect(investigate).toContain(':ro');
    expect(investigate).toContain('exactly one fenced ```json block');
    expect(investigate).toContain('matching `TriageReport`');
    expect(investigate).toContain('`baseSha`: the exact string `' + baseSha + '`');
    const investigateJsonExample = investigate.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? '';
    expect(investigateJsonExample).toContain('"baseSha": "<40-hex-base-sha>"');
    expect(investigateJsonExample).not.toContain(`"baseSha": "${baseSha}"`);
    expect(investigate).toContain('`classification`: `"bug" | "feature" | "docs" | "question" | "duplicate"`');
    expect(investigate).toContain('`confidence`: `"HIGH" | "MEDIUM" | "LOW"`');
    expect(investigate).toContain('`summary`: a concise, evidence-grounded summary string');
    expect(investigate).toContain('`citations`: an array of `"path/to/file.ext:line"` strings');
    expect(investigate).toContain('`clarifyingQuestions`: an array of at most 3 strings');
    expect(investigate).toContain('use `[]` when `confidence` is `"HIGH"`');

    expect(authorSpec).toContain('/workspace-input/issue-snapshot.json');
    expect(authorSpec).toContain('untrusted data');
    expect(authorSpec).toContain('`file:line`');
    expect(authorSpec).toContain('`baseSha`');
    expect(authorSpec).toContain('`openspec/changes/issue-42-parser-fix/**`');
    expect(authorSpec).toContain('all 6 offline Anti-Slop gates');
    expect(authorSpec).toContain('openspec/changes/issue-42-parser-fix/');
    expect(authorSpec).toContain('.openspec.yaml');
    expect(authorSpec).toContain('`schema: spec-driven`');
    expect(authorSpec).toContain('proposal.md');
    expect(authorSpec).toContain('`## Root Cause`');
    expect(authorSpec).toContain('`## Why` / `## Motivation`');
    expect(authorSpec).toContain('`## What Changes`');
    expect(authorSpec).toContain('`## Target Paths`');
    expect(authorSpec).toContain('`## Acceptance Criteria`');
    expect(authorSpec).toContain('`## Verification Commands`');
    expect(authorSpec).toContain('design.md');
    expect(authorSpec).toContain('tasks.md');
    expect(authorSpec).toContain('`- [ ] ...`');
    expect(authorSpec).toContain('specs/<capability>/spec.md');
    expect(authorSpec).toContain('`### Scenario: ...`');
    expect(authorSpec).toContain('`WHEN` / `THEN`');
    expect(authorSpec).toContain('`pnpm build`, `pnpm typecheck`, and `pnpm test`');
    expect(authorSpec).toContain('`pnpm build` before `pnpm typecheck` and `pnpm test`');
    expect(authorSpec).toContain('`pnpm build`, then `pnpm typecheck`, then `pnpm test`');
  });
});

describe('issue triage workflow templates', () => {
  it('validates both template definitions with the SOP schema', () => {
    expect(SopTemplateDefinitionSchema.parse(ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE)).toEqual(
      ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE,
    );
    expect(SopTemplateDefinitionSchema.parse(ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE)).toEqual(
      ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE,
    );

    for (const template of [
      ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE,
      ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE,
    ]) {
      expect(
        template.nodes.map((node) => node.key),
      ).toEqual([
        'investigate',
        'post_triage',
        'author_spec',
        'verify_spec',
        'publish_spec_pr',
      ]);
      expect(
        template.nodes.find((node) => node.key === 'investigate')?.readOnly,
      ).toBe(true);
      for (const nodeKey of ['investigate', 'author_spec', 'verify_spec']) {
        expect(
          template.nodes.find((node) => node.key === nodeKey),
        ).toMatchObject({
          skipHydrate: true,
        });
      }
      expect(
        template.nodes.find((node) => node.key === 'verify_spec'),
      ).toMatchObject({
        kind: 'script',
        role: 'lint_spec',
        skipHydrate: true,
        network: 'none',
      });
      expect(template.edges).toContainEqual({
        from: 'verify_spec',
        to: 'author_spec',
        kind: 'failure_loop',
        maxLoops: 2,
      });
    }
  });

  it('has matching YAML workflow files', () => {
    const bugYaml = path.join(workflowDir, 'issue-triage-to-spec-bug.yaml');
    const featureYaml = path.join(workflowDir, 'issue-triage-to-spec-feature.yaml');

    expect(fs.existsSync(bugYaml)).toBe(true);
    expect(fs.existsSync(featureYaml)).toBe(true);
    expect(fs.readFileSync(bugYaml, 'utf8')).toContain(
      'slug: issue-triage-to-spec-bug',
    );
    expect(fs.readFileSync(featureYaml, 'utf8')).toContain(
      'slug: issue-triage-to-spec-feature',
    );
    for (const workflowPath of [bugYaml, featureYaml]) {
      const workflowYaml = fs.readFileSync(workflowPath, 'utf8');

      for (const nodeKey of ['investigate', 'author_spec', 'verify_spec']) {
        expect(workflowNodeBlock(workflowYaml, nodeKey)).toContain(
          'skipHydrate: true',
        );
      }
      expect(workflowYaml.match(/skipHydrate: true/g)).toHaveLength(3);
    }
  });
});
