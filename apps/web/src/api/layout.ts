import type { MapPositions } from '@systemscope/spec';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { loadSnapshotLayout } from '../snapshot/snapshot.ts';
import { useSource } from '../state/source.ts';
import { getJson, sendJson } from './client.ts';

export const LAYOUT_KEY = ['layout'] as const;

/**
 * Where people placed the parts of the map, saved next to the manifest: from the runner, or from
 * the page in a static export. The demo has none.
 */
export function useSavedLayout() {
  const source = useSource((s) => s.source);
  return useQuery({
    queryKey: source === 'snapshot' ? [...LAYOUT_KEY, 'snapshot'] : LAYOUT_KEY,
    queryFn:
      source === 'snapshot'
        ? loadSnapshotLayout
        : () => getJson<{ nodes: MapPositions }>('/api/layout'),
    enabled: source === 'runner' || source === 'snapshot',
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** Saves positions, and keeps them in the page's copy at once. */
export function useSaveLayout() {
  const client = useQueryClient();
  return useCallback(
    async (nodes: MapPositions) => {
      client.setQueryData(LAYOUT_KEY, { nodes });
      const answer = await sendJson<{ nodes: MapPositions }>('PUT', '/api/layout', { nodes });
      if (answer.status === 200) client.setQueryData(LAYOUT_KEY, answer.body);
    },
    [client],
  );
}
