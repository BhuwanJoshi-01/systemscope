import { describe, expect, it } from 'vitest';
import { issuesByNode } from './MapView.tsx';
import { logoTech, silhouetteOf } from './NodeCard.tsx';

describe('logoTech', () => {
  it.each([
    [['typescript', 'node', 'express'], 'express'],
    [['typescript', 'react', 'vite'], 'react'],
    [['postgresql'], 'postgresql'],
    [['typescript', 'node'], 'node'],
    [['in-house-thing'], undefined],
    [['typescript', 'bullmq'], 'typescript'],
  ])('%j shows %s', (tech, expected) => {
    expect(logoTech(tech)).toBe(expected);
  });
});

describe('silhouetteOf', () => {
  it.each([
    ['frontend', 'client'],
    ['mobile', 'client'],
    ['database', 'cylinder'],
    ['cache', 'cylinder'],
    ['queue', 'stack'],
    ['external', 'external'],
    ['email', 'external'],
    ['service', 'box'],
    ['worker', 'box'],
  ] as const)('%s is drawn as %s', (kind, silhouette) => {
    expect(silhouetteOf(kind)).toBe(silhouette);
  });
});

describe('issuesByNode', () => {
  it('counts open issues and keeps the worst severity', () => {
    const map = issuesByNode({
      a: { title: 'a', severity: 'low', nodes: ['api'] },
      b: { title: 'b', severity: 'high', nodes: ['api', 'db'] },
      c: { title: 'c', severity: 'critical', status: 'resolved', nodes: ['api'] },
    });
    expect(map.get('api')).toEqual({ count: 2, worst: 'high' });
    expect(map.get('db')).toEqual({ count: 1, worst: 'high' });
  });
});
