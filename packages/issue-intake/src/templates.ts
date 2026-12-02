import {
  WorkflowDefinitionSchema,
  type WorkflowDefinition,
} from '@aidevos-open/contracts';

export type SopTemplateDefinition = WorkflowDefinition;

export const SopTemplateDefinitionSchema = WorkflowDefinitionSchema;

const bugTemplate: SopTemplateDefinition = {
  slug: 'issue-triage-to-spec-bug',
  version: 1,
  name: 'Issue Triage to Spec (Bugfix)',
  description:
    'Read-only issue triage followed by path-locked bugfix OpenSpec authoring and offline verification',
  nodes: [
    {
      key: 'investigate',
      kind: 'agent',
      role: 'investigate',
      backend: 'codex',
      modelRoute: 'triage-primary',
      network: 'gateway-only',
      readOnly: true,
      skipHydrate: true,
      timeoutSeconds: 600,
    },
    {
      key: 'post_triage',
      kind: 'system',
    },
    {
      key: 'author_spec',
      kind: 'agent',
      role: 'author_spec',
      backend: 'claude-code',
      modelRoute: 'spec-authoring',
      network: 'gateway-only',
      allowedWriteGlobs: [
        'openspec/changes/**',
      ],
      skipHydrate: true,
      timeoutSeconds: 900,
    },
    {
      key: 'verify_spec',
      kind: 'script',
      role: 'lint_spec',
      skipHydrate: true,
      network: 'none',
      commands: [
        'pnpm lint:spec',
      ],
      immutablePaths: [
        '.github/workflows/**',
        'AGENTS.md',
        'WORKFLOW.md',
      ],
      timeoutSeconds: 300,
    },
    {
      key: 'publish_spec_pr',
      kind: 'system',
      action: 'publish_pr',
    },
  ],
  edges: [
    { from: 'investigate', to: 'post_triage', kind: 'success', maxLoops: 0 },
    { from: 'post_triage', to: 'author_spec', kind: 'success', maxLoops: 0 },
    { from: 'author_spec', to: 'verify_spec', kind: 'success', maxLoops: 0 },
    { from: 'verify_spec', to: 'author_spec', kind: 'failure_loop', maxLoops: 2 },
    { from: 'verify_spec', to: 'publish_spec_pr', kind: 'success', maxLoops: 0 },
  ],
};

const featureTemplate: SopTemplateDefinition = {
  ...bugTemplate,
  slug: 'issue-triage-to-spec-feature',
  name: 'Issue Triage to Spec (Feature)',
  description:
    'Read-only issue triage followed by path-locked feature OpenSpec authoring and offline verification',
};

export const ISSUE_TRIAGE_TO_SPEC_BUG_TEMPLATE = SopTemplateDefinitionSchema.parse(bugTemplate);

export const ISSUE_TRIAGE_TO_SPEC_FEATURE_TEMPLATE = SopTemplateDefinitionSchema.parse(featureTemplate);
