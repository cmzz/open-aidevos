export interface ProductTopologyDependency {
  upstreamProjectId: string;
  downstreamProjectId: string;
}

export type ProductTopologyDagValidationResult =
  | {
      ok: true;
      waves: string[][];
    }
  | {
      ok: false;
      code: 'PRODUCT_TOPOLOGY_UNKNOWN_MEMBER' | 'PRODUCT_TOPOLOGY_CYCLE';
      message: string;
      cycleNodes?: string[];
    };

function compareProjectIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function findDeterministicCycle(
  members: readonly string[],
  successors: ReadonlyMap<string, ReadonlySet<string>>,
): string[] | null {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const visit = (projectId: string): string[] | null => {
    visiting.add(projectId);
    stack.push(projectId);

    for (const nextProjectId of [...(successors.get(projectId) ?? [])].sort(compareProjectIds)) {
      if (visiting.has(nextProjectId)) {
        const cycleStart = stack.indexOf(nextProjectId);
        return stack.slice(cycleStart);
      }
      if (!visited.has(nextProjectId)) {
        const cycle = visit(nextProjectId);
        if (cycle) return cycle;
      }
    }

    stack.pop();
    visiting.delete(projectId);
    visited.add(projectId);
    return null;
  };

  for (const projectId of [...members].sort(compareProjectIds)) {
    if (!visited.has(projectId)) {
      const cycle = visit(projectId);
      if (cycle) return cycle;
    }
  }

  return null;
}

export function validateProductTopologyDag(
  memberProjectIds: readonly string[],
  edges: readonly ProductTopologyDependency[],
): ProductTopologyDagValidationResult {
  const members = [...new Set(memberProjectIds)].sort(compareProjectIds);
  const memberSet = new Set(members);
  const unknownMembers = new Set<string>();

  for (const edge of edges) {
    if (!memberSet.has(edge.upstreamProjectId)) {
      unknownMembers.add(edge.upstreamProjectId);
    }
    if (!memberSet.has(edge.downstreamProjectId)) {
      unknownMembers.add(edge.downstreamProjectId);
    }
  }

  if (unknownMembers.size > 0) {
    const sortedUnknownMembers = [...unknownMembers].sort(compareProjectIds);
    return {
      ok: false,
      code: 'PRODUCT_TOPOLOGY_UNKNOWN_MEMBER',
      message: `Product topology references unknown member project IDs: ${sortedUnknownMembers.join(', ')}`,
    };
  }

  const successors = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();
  for (const projectId of members) {
    successors.set(projectId, new Set());
    indegree.set(projectId, 0);
  }

  for (const edge of edges) {
    const nextProjectIds = successors.get(edge.upstreamProjectId);
    if (!nextProjectIds || nextProjectIds.has(edge.downstreamProjectId)) {
      continue;
    }
    nextProjectIds.add(edge.downstreamProjectId);
    indegree.set(edge.downstreamProjectId, (indegree.get(edge.downstreamProjectId) ?? 0) + 1);
  }

  const selfLoop = members.find((projectId) => successors.get(projectId)?.has(projectId));
  if (selfLoop) {
    return {
      ok: false,
      code: 'PRODUCT_TOPOLOGY_CYCLE',
      message: `Product topology contains a dependency cycle: ${selfLoop} -> ${selfLoop}`,
      cycleNodes: [selfLoop],
    };
  }

  let ready = members.filter((projectId) => (indegree.get(projectId) ?? 0) === 0);
  const waves: string[][] = [];
  let processedCount = 0;

  while (ready.length > 0) {
    const wave = [...ready].sort(compareProjectIds);
    waves.push(wave);
    processedCount += wave.length;

    const nextReady: string[] = [];
    for (const projectId of wave) {
      for (const nextProjectId of [...(successors.get(projectId) ?? [])].sort(compareProjectIds)) {
        const remainingIndegree = (indegree.get(nextProjectId) ?? 0) - 1;
        indegree.set(nextProjectId, remainingIndegree);
        if (remainingIndegree === 0) {
          nextReady.push(nextProjectId);
        }
      }
    }
    ready = nextReady;
  }

  if (processedCount === members.length) {
    return { ok: true, waves };
  }

  const cycleNodes = findDeterministicCycle(members, successors) ?? members
    .filter((projectId) => (indegree.get(projectId) ?? 0) > 0)
    .sort(compareProjectIds);

  return {
    ok: false,
    code: 'PRODUCT_TOPOLOGY_CYCLE',
    message: `Product topology contains a dependency cycle: ${cycleNodes.join(' -> ')}`,
    cycleNodes,
  };
}
