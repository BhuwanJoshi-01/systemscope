import type { StatsPayload } from '@systemscope/spec';
import { useQuery } from '@tanstack/react-query';
import { useDemo } from '../demo/demo.ts';
import { useEnvironment } from '../state/environment.ts';
import { getJson } from './client.ts';

export const STATS_KEY = ['stats'] as const;

/**
 * How fast each part and endpoint has been lately in one environment. Fetched again whenever
 * the runner says `stats.updated` for it (see events.ts). `select` picks a slice, so a card
 * re-renders only when its own numbers change.
 */
export function useStats<T>(
  env: string | null,
  select: (stats: StatsPayload) => T,
  enabled = true,
) {
  return useQuery({
    queryKey: [...STATS_KEY, env],
    queryFn: () => getJson<StatsPayload>(`/api/stats?env=${encodeURIComponent(env ?? '')}`),
    enabled: enabled && env !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    select,
  });
}

/** Stats for the chosen environment, only when a runner serves the page. */
function useChosen<T>(select: (stats: StatsPayload) => T) {
  const env = useEnvironment((s) => s.env);
  const runner = useDemo((s) => s.reason) === null;
  return useStats(env, select, runner).data;
}

/** How fast a part answered its health checks lately. */
export const useNodeSpeed = (id: string) => useChosen((s) => s.nodes[id]);

/** How fast an endpoint answered lately. */
export const useEndpointSpeed = (ref: string) => useChosen((s) => s.endpoints[ref]);

/** How fast every endpoint answered lately, by reference. */
export const useEndpointSpeeds = () => useChosen((s) => s.endpoints);
