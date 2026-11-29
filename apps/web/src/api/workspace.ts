import { buildGraph, type Graph, type WorkspacePayload } from '@systemscope/spec';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { loadDemoWorkspace } from '../demo/demo.ts';
import { loadSnapshotWorkspace, SnapshotError } from '../snapshot/snapshot.ts';
import { useSource } from '../state/source.ts';
import { getJson, OfflineError, SessionError } from './client.ts';

export const WORKSPACE_KEY = ['workspace'] as const;
const DEMO_KEY = ['workspace', 'demo'] as const;
const SNAPSHOT_KEY = ['workspace', 'snapshot'] as const;

/**
 * The manifest the runner serves, refetched when the runner says it changed. In demo mode, the
 * bundled demo instead; in a static export, the map the page holds.
 */
export function useWorkspace() {
  const source = useSource((s) => s.source);
  return useQuery({
    queryKey: source === 'runner' ? WORKSPACE_KEY : source === 'snapshot' ? SNAPSHOT_KEY : DEMO_KEY,
    queryFn:
      source === 'runner'
        ? () => getJson<WorkspacePayload>('/api/workspace')
        : source === 'snapshot'
          ? loadSnapshotWorkspace
          : loadDemoWorkspace,
    staleTime: Number.POSITIVE_INFINITY,
    retry: (count, error) =>
      !(
        error instanceof SessionError ||
        error instanceof OfflineError ||
        error instanceof SnapshotError
      ) && count < 2,
  });
}

/** The map's graph, rebuilt only when the manifest changes. */
export function useGraph(payload: WorkspacePayload | undefined): Graph | undefined {
  const manifest = payload?.manifest;
  return useMemo(() => (manifest ? buildGraph(manifest) : undefined), [manifest]);
}
