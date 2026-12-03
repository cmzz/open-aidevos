import { describe, expect, it } from 'vitest';
import {
  validateProductTopologyDag,
  type ProductTopologyDependency,
} from './product-topology.js';

describe('validateProductTopologyDag', () => {
  it('computes deterministic lexicographically ordered Kahn waves', () => {
    const result = validateProductTopologyDag(
      ['repo-web', 'repo-backend', 'repo-shared', 'repo-contract'],
      [
        { upstreamProjectId: 'repo-contract', downstreamProjectId: 'repo-backend' },
        { upstreamProjectId: 'repo-shared', downstreamProjectId: 'repo-web' },
        { upstreamProjectId: 'repo-backend', downstreamProjectId: 'repo-web' },
        { upstreamProjectId: 'repo-contract', downstreamProjectId: 'repo-shared' },
      ],
    );

    expect(result).toEqual({
      ok: true,
      waves: [
        ['repo-contract'],
        ['repo-backend', 'repo-shared'],
        ['repo-web'],
      ],
    });
  });

  it('returns all independent members in a deterministic first wave', () => {
    const result = validateProductTopologyDag(
      ['repo-z', 'repo-a', 'repo-m'],
      [],
    );

    expect(result).toEqual({
      ok: true,
      waves: [['repo-a', 'repo-m', 'repo-z']],
    });
  });

  it('rejects self-loops as cycles', () => {
    const result = validateProductTopologyDag(
      ['repo-api'],
      [{ upstreamProjectId: 'repo-api', downstreamProjectId: 'repo-api' }],
    );

    expect(result).toEqual({
      ok: false,
      code: 'PRODUCT_TOPOLOGY_CYCLE',
      message: 'Product topology contains a dependency cycle: repo-api -> repo-api',
      cycleNodes: ['repo-api'],
    });
  });

  it('rejects multi-hop cycles and reports the deterministic cycle path', () => {
    const edges: ProductTopologyDependency[] = [
      { upstreamProjectId: 'repo-a', downstreamProjectId: 'repo-b' },
      { upstreamProjectId: 'repo-b', downstreamProjectId: 'repo-c' },
      { upstreamProjectId: 'repo-c', downstreamProjectId: 'repo-a' },
      { upstreamProjectId: 'repo-c', downstreamProjectId: 'repo-tail' },
    ];

    const result = validateProductTopologyDag(
      ['repo-tail', 'repo-c', 'repo-a', 'repo-b'],
      edges,
    );

    expect(result).toEqual({
      ok: false,
      code: 'PRODUCT_TOPOLOGY_CYCLE',
      message: 'Product topology contains a dependency cycle: repo-a -> repo-b -> repo-c',
      cycleNodes: ['repo-a', 'repo-b', 'repo-c'],
    });
  });

  it('rejects references outside the declared member set before graph planning', () => {
    const result = validateProductTopologyDag(
      ['repo-api', 'repo-web'],
      [{ upstreamProjectId: 'repo-api', downstreamProjectId: 'repo-unknown' }],
    );

    expect(result).toEqual({
      ok: false,
      code: 'PRODUCT_TOPOLOGY_UNKNOWN_MEMBER',
      message: 'Product topology references unknown member project IDs: repo-unknown',
    });
  });
});
