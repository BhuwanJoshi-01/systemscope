import type { MapPositions } from '@systemscope/spec';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { getJson, sendJson } from './client.ts';

export const LAYOUT_KEY = ['layout'] as const;

/** Where people placed the parts of the map, saved next to the manifest. */
export function useSavedLayout(enabled: boolean) {
  return useQuery({
    queryKey: LAYOUT_KEY,
    queryFn: () => getJson<{ nodes: MapPositions }>('/api/layout'),
    enabled,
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
