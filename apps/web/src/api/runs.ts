import type { RunRecord, RunSummary } from '@systemscope/spec';
import { useQuery } from '@tanstack/react-query';
import { getJson } from './client.ts';

export const RUNS_KEY = ['runs'] as const;

/** The newest stored runs. Refreshed whenever a run finishes (see events.ts). */
export function useRuns(enabled: boolean, limit = 30) {
  return useQuery({
    queryKey: [...RUNS_KEY, limit],
    queryFn: async () => (await getJson<{ runs: RunSummary[] }>(`/api/runs?limit=${limit}`)).runs,
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** One stored run, with its steps. */
export function useRun(id: string | undefined) {
  return useQuery({
    queryKey: ['run', id],
    queryFn: () => getJson<RunRecord>(`/api/runs/${encodeURIComponent(id ?? '')}`),
    enabled: id !== undefined && id !== '',
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}
