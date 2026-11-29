import { buildGraph, type Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { flowView } from './flow-view.ts';

const manifest = {
  version: 1,
  name: 'Shop',
  nodes: {
    web: { kind: 'frontend', uses: [{ to: 'api', protocol: 'http' }] },
    admin: { kind: 'frontend', uses: [{ to: 'api', protocol: 'http' }] },
    api: {
      kind: 'service',
      endpoints: {
        create: { method: 'POST', path: '/orders' },
        get: { method: 'GET', path: '/orders/{id}' },
      },
      uses: [{ to: 'jobs', protocol: 'redis', mode: 'publish' }],
    },
    jobs: { kind: 'queue' },
    worker: { kind: 'worker', uses: [{ to: 'jobs', protocol: 'redis', mode: 'subscribe' }] },
  },
  flows: {
    checkout: {
      actor: 'web',
      steps: [
        { call: 'api.create' },
        { hop: 'api -> jobs' },
        { hop: 'jobs -> worker' },
        { call: 'api.get' },
      ],
    },
  },
} as unknown as Manifest;

describe('a flow on the map', () => {
  it('lights the parts it touches and numbers its arrows by step', () => {
    const graph = buildGraph(manifest);
    const view = flowView(graph, manifest.flows?.checkout as never);
    expect([...view.nodes].sort()).toEqual(['api', 'jobs', 'web', 'worker']);
    expect(Object.fromEntries(view.steps)).toEqual({
      'web->api': [1, 4],
      'api->jobs': [2],
      // The worker subscribes: its arrow is declared by the worker but drawn from the queue.
      'worker->jobs': [3],
    });
  });
});
