import type { LiveFinding, LivePayload, LiveSpan, LiveTraceSummary } from '@systemscope/spec';
import { useQuery } from '@tanstack/react-query';
import { getJson, sendJson } from './client.ts';

export const LIVE_KEY = ['live'] as const;

/** Whether spans are arriving, and where they should be sent. Looked at again every few seconds. */
export function useLive(enabled: boolean) {
  return useQuery({
    queryKey: LIVE_KEY,
    queryFn: () => getJson<LivePayload>('/api/live'),
    enabled,
    refetchInterval: 5_000,
    retry: false,
  });
}

/** The most recently active traces. */
export function useLiveTraces(enabled: boolean, limit = 50) {
  return useQuery({
    queryKey: [...LIVE_KEY, 'traces', limit],
    queryFn: async () =>
      (await getJson<{ traces: LiveTraceSummary[] }>(`/api/live/traces?limit=${limit}`)).traces,
    enabled,
  });
}

/**
 * A trace's spans, placed on the map; none when it never came or is gone. `refetchMs` keeps
 * asking while more may come: exporters send in batches, and some work finishes later.
 */
export function useLiveTrace(traceId: string | undefined, refetchMs: number | false = false) {
  return useQuery({
    queryKey: [...LIVE_KEY, 'trace', traceId],
    queryFn: async () => {
      try {
        return (
          await getJson<{ spans: LiveSpan[] }>(
            `/api/live/traces/${encodeURIComponent(traceId ?? '')}`,
          )
        ).spans;
      } catch {
        return [];
      }
    },
    enabled: traceId !== undefined && traceId !== '',
    refetchInterval: refetchMs,
  });
}

/** What live traffic showed that the map lacks. Looked at again while spans arrive. */
export function useLiveFindings(enabled: boolean) {
  return useQuery({
    queryKey: [...LIVE_KEY, 'findings'],
    queryFn: async () =>
      (await getJson<{ findings: LiveFinding[] }>('/api/live/findings')).findings,
    enabled,
    refetchInterval: 5_000,
    retry: false,
  });
}

/** Lets go of every span kept so far. */
export async function clearLive(): Promise<void> {
  await sendJson('POST', '/api/live/clear');
}
