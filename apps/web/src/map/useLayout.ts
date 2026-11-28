import { buildGraph, type Graph, Manifest } from '@systemscope/spec';
import ELK from 'elkjs/lib/elk-api.js';
import elkWorkerUrl from 'elkjs/lib/elk-worker.min.js?url';
import { useEffect, useState } from 'react';
import { layoutGraph, type MapLayout } from './layout.ts';

let elk: InstanceType<typeof ELK> | undefined;

/** One ELK worker for the whole app: layout never blocks the page. */
function getElk(): InstanceType<typeof ELK> {
  elk ??= new ELK({ workerFactory: () => new Worker(elkWorkerUrl) });
  return elk;
}

/** A small map shaped like real ones: three groups of eight, edges inside and across. */
export function warmUpGraph(): Graph {
  const kinds = ['frontend', 'service', 'database'] as const;
  const nodes: Record<string, unknown> = {};
  for (let g = 0; g < 3; g++) {
    for (let i = 0; i < 8; i++) {
      nodes[`w${g}-${i}`] = {
        kind: kinds[i % 3],
        group: `g${g}`,
        uses: [
          { to: `w${(g + 1) % 3}-${(i * 3 + 1) % 8}`, protocol: 'http' },
          { to: `w${g}-${(i + 2) % 8}`, protocol: 'http' },
        ],
      };
    }
  }
  const groups = { g0: { label: 'a' }, g1: { label: 'b' }, g2: { label: 'c' } };
  return buildGraph(Manifest.parse({ version: 1, name: 'warm-up', groups, nodes }));
}

/**
 * Starts the layout worker and lays out a small map while the page loads and fetches the
 * manifest. Loading the worker script, starting ELK's runtime and compiling its hot paths
 * then happen in parallel instead of in front of the first real layout: for 500 nodes and
 * 900 edges the first layout drops from about 1.1 s to about 0.6 s.
 */
export function warmUpLayout(): void {
  void layoutGraph(warmUpGraph(), getElk()).catch(() => {
    // A failed warm-up only means the first real layout starts the worker itself.
  });
}

/** A key that changes only when the structure of the map changes, not when labels change. */
export function structureKey(graph: Graph): string {
  const nodes = [...graph.nodes.values()].map((n) => `${n.id}@${n.group ?? ''}:${n.layer}`);
  const groups = [...graph.groups.values()].map((g) => `${g.id}<${g.parent ?? ''}`);
  const edges = graph.edges.map((e) => `${e.flowFrom}>${e.flowTo}`);
  return [nodes.join(','), groups.join(','), edges.join(',')].join('|');
}

const cache = new Map<string, MapLayout>();

/** Lays the graph out in the worker; reuses the result while the structure is unchanged. */
export function useLayout(graph: Graph | undefined): MapLayout | undefined {
  const key = graph ? structureKey(graph) : '';
  const [layout, setLayout] = useState<MapLayout | undefined>(() => cache.get(key));
  useEffect(() => {
    if (!graph) return;
    const cached = cache.get(key);
    if (cached) {
      setLayout(cached);
      return;
    }
    let cancelled = false;
    // Marks let performance tests (and the browser's profiler) see how long layout takes.
    performance.mark('systemscope:layout:start');
    void layoutGraph(graph, getElk()).then((result) => {
      performance.measure('systemscope:layout', 'systemscope:layout:start');
      cache.set(key, result);
      if (!cancelled) setLayout(result);
    });
    return () => {
      cancelled = true;
    };
  }, [graph, key]);
  return layout;
}
