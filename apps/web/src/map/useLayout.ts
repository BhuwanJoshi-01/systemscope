import type { Graph } from '@systemscope/spec';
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
    void layoutGraph(graph, getElk()).then((result) => {
      cache.set(key, result);
      if (!cancelled) setLayout(result);
    });
    return () => {
      cancelled = true;
    };
  }, [graph, key]);
  return layout;
}
