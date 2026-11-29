import type { DriftPayload } from '@systemscope/spec';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { getJson } from './client.ts';

export const DRIFT_KEY = ['drift'] as const;

/**
 * What the code has that the map lacks, and the other way round, as `systemscope check` sees it.
 * Fetched again when the manifest changes (see events.ts); the code is not watched, so
 * `scanAgain` asks the runner for a fresh scan.
 */
export function useDrift(enabled: boolean) {
  const client = useQueryClient();
  const [scanning, setScanning] = useState(false);
  const query = useQuery({
    queryKey: DRIFT_KEY,
    queryFn: () => getJson<DriftPayload>('/api/drift'),
    enabled,
    staleTime: 30_000,
    retry: false,
    // A runner with nothing to compare (the demo) answers 404: asking again would not change that.
    retryOnMount: false,
  });
  const scanAgain = useCallback(async () => {
    setScanning(true);
    try {
      client.setQueryData(DRIFT_KEY, await getJson<DriftPayload>('/api/drift?fresh=1'));
    } finally {
      setScanning(false);
    }
  }, [client]);
  return { ...query, scanAgain, scanning };
}
