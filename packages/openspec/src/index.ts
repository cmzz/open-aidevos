import crypto from 'node:crypto';
import {
  WorkflowDefinitionSchema,
  type SopEdge,
  type SopNode,
  type WorkflowDefinition,
} from '@aidevos-open/contracts';

export interface OpenSpecInput {
  changeKey: string;
  title: string;
  proposalMarkdown: string;
  targetPaths: string[];
  acceptanceCriteria: string[];
  verificationCommands: string[];
}

export interface SpecLintIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface SpecLintReport {
  ready: boolean;
  sizeClass: 'S' | 'M' | 'L' | 'XL';
  bundleSha: string;
  issues: SpecLintIssue[];
}

export interface VerificationCommandViolation {
  command: string;
  reason: string;
}

export interface VerificationCommandValidationResult {
  valid: boolean;
  violations: VerificationCommandViolation[];
}

function findUnsafeVerificationCommandToken(command: string): string | null {
  if (/[\r\n]/.test(command)) {
    return 'line break';
  }
  for (const token of ['&&', '||', ';', '&', '|', '`', '$', '>', '<']) {
    if (command.includes(token)) {
      return token;
    }
  }
  return null;
}

function matchesAllowedVerificationCommandPrefix(
  command: string,
  allowedPrefixes: readonly string[],
): boolean {
  const normalizedCommand = command.trim();
  return allowedPrefixes.some((rawPrefix) => {
    const prefix = rawPrefix.trim();
    if (prefix.length === 0) {
      return false;
    }
    if (normalizedCommand === prefix) {
      return true;
    }
    return (
      normalizedCommand.startsWith(prefix) &&
      /\s/.test(normalizedCommand[prefix.length] ?? '')
    );
  });
}

export function validateVerificationCommands(
  commands: readonly string[],
  allowedPrefixes?: readonly string[],
): VerificationCommandValidationResult {
  const violations: VerificationCommandViolation[] = [];
  const enforceAllowlist = allowedPrefixes !== undefined && allowedPrefixes.length > 0;

  for (const command of commands) {
    if (command.trim().length === 0) {
      violations.push({
        command,
        reason: 'Command must not be empty.',
      });
      continue;
    }

    const unsafeToken = findUnsafeVerificationCommandToken(command);
    if (unsafeToken !== null) {
      violations.push({
        command,
        reason: `Command contains forbidden shell metacharacter or chaining token "${unsafeToken}".`,
      });
      continue;
    }

    if (
      enforceAllowlist &&
      !matchesAllowedVerificationCommandPrefix(command, allowedPrefixes)
    ) {
      violations.push({
        command,
        reason: 'Command does not match a trusted allowed command prefix.',
      });
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}

export function computeSpecBundleSha(spec: OpenSpecInput): string {
  const canonical = JSON.stringify({
    changeKey: spec.changeKey,
    title: spec.title,
    proposalMarkdown: spec.proposalMarkdown.replace(/\r\n/g, '\n').trim(),
    targetPaths: [...spec.targetPaths].sort(),
    acceptanceCriteria: spec.acceptanceCriteria,
    verificationCommands: spec.verificationCommands,
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function lintOpenSpec(
  spec: OpenSpecInput,
  allowedVerificationCommandPrefixes?: readonly string[],
): SpecLintReport {
  const issues: SpecLintIssue[] = [];

  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(spec.changeKey)) {
    issues.push({
      severity: 'error',
      code: 'INVALID_CHANGE_KEY',
      message: 'changeKey must be lowercase kebab-case (2-63 chars).',
    });
  }
  if (spec.acceptanceCriteria.length === 0) {
    issues.push({
      severity: 'error',
      code: 'MISSING_ACCEPTANCE_CRITERIA',
      message: 'At least one deterministic acceptance criterion is required.',
    });
  }
  if (spec.verificationCommands.length === 0) {
    issues.push({
      severity: 'error',
      code: 'MISSING_VERIFICATION_COMMANDS',
      message: 'At least one deterministic verification command is required.',
    });
  }
  const commandValidation = validateVerificationCommands(
    spec.verificationCommands,
    allowedVerificationCommandPrefixes,
  );
  for (const violation of commandValidation.violations) {
    issues.push({
      severity: 'error',
      code: 'UNSAFE_VERIFICATION_COMMAND',
      message: `Verification command "${violation.command}" is invalid: ${violation.reason}`,
    });
  }
  if (spec.targetPaths.length === 0) {
    issues.push({
      severity: 'warning',
      code: 'UNSCOPED_TARGET_PATHS',
      message: 'Declaring targetPaths enables batch overlap detection and safer blast-radius checks.',
    });
  }

  const pathCount = spec.targetPaths.length;
  let sizeClass: SpecLintReport['sizeClass'] = 'S';
  if (pathCount > 15) {
    sizeClass = 'XL';
    issues.push({
      severity: 'warning',
      code: 'BLAST_RADIUS_TOO_LARGE',
      message: `Spec touches ${pathCount} paths (>15). Split into smaller atomic OpenSpecs for higher first-pass merge rate.`,
    });
  } else if (pathCount > 8) {
    sizeClass = 'L';
  } else if (pathCount > 3) {
    sizeClass = 'M';
  }

  return {
    ready: issues.every((i) => i.severity !== 'error'),
    sizeClass,
    bundleSha: computeSpecBundleSha(spec),
    issues,
  };
}

export interface BatchOverlapConflict {
  specA: string;
  specB: string;
  overlappingPaths: string[];
  recommendation: 'serialize_waves';
}

export function detectBatchPathOverlaps(specs: readonly OpenSpecInput[]): BatchOverlapConflict[] {
  const conflicts: BatchOverlapConflict[] = [];
  for (let i = 0; i < specs.length; i += 1) {
    const a = specs[i]!;
    const setA = new Set(a.targetPaths.map((p) => p.replace(/^\/+|\/+$/g, '')));
    for (let j = i + 1; j < specs.length; j += 1) {
      const b = specs[j]!;
      const overlap = b.targetPaths
        .map((p) => p.replace(/^\/+|\/+$/g, ''))
        .filter((p) => setA.has(p));
      if (overlap.length > 0) {
        conflicts.push({
          specA: a.changeKey,
          specB: b.changeKey,
          overlappingPaths: [...new Set(overlap)].sort(),
          recommendation: 'serialize_waves',
        });
      }
    }
  }
  return conflicts;
}

export interface CompiledWorkflowGraph {
  definition: WorkflowDefinition;
  definitionSha: string;
  topologicalOrder: string[];
  entryNodeKeys: string[];
  nodesByKey: Map<string, SopNode>;
  edges: SopEdge[];
}

export function validateAndCompileWorkflow(raw: unknown): CompiledWorkflowGraph {
  const definition = WorkflowDefinitionSchema.parse(raw);
  const nodesByKey = new Map<string, SopNode>();
  for (const node of definition.nodes) {
    if (nodesByKey.has(node.key)) {
      throw new Error(`Duplicate workflow node key: ${node.key}`);
    }
    nodesByKey.set(node.key, node);
  }

  // Kahn's topological sort strictly over forward 'success' edges
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const node of definition.nodes) {
    inDegree.set(node.key, 0);
    adjacency.set(node.key, []);
  }

  for (const edge of definition.edges) {
    if (!nodesByKey.has(edge.from) || !nodesByKey.has(edge.to)) {
      throw new Error(`Edge references unknown node: ${edge.from} -> ${edge.to}`);
    }
    if (edge.kind === 'success') {
      adjacency.get(edge.from)!.push(edge.to);
      inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
    } else if (edge.kind === 'failure_loop') {
      const target = nodesByKey.get(edge.to)!;
      if (target.kind !== 'agent') {
        throw new Error(`failure_loop target must be an agent node, got ${target.kind} (${target.key})`);
      }
    }
  }

  const queue: string[] = [];
  for (const [key, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(key);
  }
  const entryNodeKeys = [...queue].sort();
  const topologicalOrder: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    topologicalOrder.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (topologicalOrder.length !== definition.nodes.length) {
    throw new Error('Workflow contains a cycle in success edges; forward graph must be a DAG');
  }

  const definitionSha = crypto
    .createHash('sha256')
    .update(JSON.stringify(definition))
    .digest('hex');

  return {
    definition,
    definitionSha,
    topologicalOrder,
    entryNodeKeys,
    nodesByKey,
    edges: definition.edges,
  };
}

export * from './repo-scanner.js';
export * from './codeowners.js';
export * from './issue-compiler.js';
export * from './spec-slop-guard.js';


