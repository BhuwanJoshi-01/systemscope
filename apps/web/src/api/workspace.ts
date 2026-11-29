import { buildGraph, type Graph, type WorkspacePayload } from '@systemscope/spec';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { loadDemoWorkspace } from '../demo/demo.ts';
import { useRunner } from '../state/source.ts';
import { getJson, OfflineError, SessionError } from './client.ts';

export const WORKSPACE_KEY = ['workspace'] as const;
const DEMO_KEY = ['workspace', 'demo'] as const;

/**
 * The manifest the runner serves, refetched when the runner says it changed. In demo mode,
 * the bundled demo instead.
 */
export function useWorkspace() {
  const demo = !useRunner();
  return useQuery({
    queryKey: demo ? DEMO_KEY : WORKSPACE_KEY,
    queryFn: demo ? loadDemoWorkspace : () => getJson<WorkspacePayload>('/api/workspace'),
    staleTime: Number.POSITIVE_INFINITY,
    retry: (count, error) =>
      !(error instanceof SessionError || error instanceof OfflineError) && count < 2,
  });
}

/** The map's graph, rebuilt only when the manifest changes. */
export function useGraph(payload: WorkspacePayload | undefined): Graph | undefined {
  const manifest = payload?.manifest;
  return useMemo(() => (manifest ? buildGraph(manifest) : undefined), [manifest]);
}
