import { buildGraph, type Graph, type WorkspacePayload } from '@systemscope/spec';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { getJson, OfflineError, SessionError } from './client.ts';

export const WORKSPACE_KEY = ['workspace'] as const;

/** The manifest the runner serves. Refetched when the runner says it changed. */
export function useWorkspace() {
  return useQuery({
    queryKey: WORKSPACE_KEY,
    queryFn: () => getJson<WorkspacePayload>('/api/workspace'),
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
