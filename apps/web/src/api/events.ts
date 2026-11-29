import type { RunnerEventMap } from '@systemscope/spec';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { create } from 'zustand';
import { publishHops } from '../live/hops.ts';
import { useLoadProgress } from '../load/progress.ts';
import { useTests } from '../state/tests.ts';
import { DRIFT_KEY } from './drift.ts';
import { RUNS_KEY } from './runs.ts';
import { STATS_KEY } from './stats.ts';
import { TRUST_KEY } from './trust.ts';
import { WORKSPACE_KEY } from './workspace.ts';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting';

export const useConnection = create<{ state: ConnectionState }>(() => ({ state: 'connecting' }));

type Handler<K extends keyof RunnerEventMap> = (data: RunnerEventMap[K]) => void;

/**
 * Listens to the runner's live events for as long as the app is open.
 * EventSource reconnects by itself and sends Last-Event-ID, so the runner
 * replays anything missed while offline.
 */
export function useRunnerEvents(enabled: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const source = new EventSource('/api/stream', { withCredentials: true });
    const on = <K extends keyof RunnerEventMap>(type: K, handler: Handler<K>) => {
      source.addEventListener(type, (event) => {
        handler(JSON.parse((event as MessageEvent<string>).data || 'null') as RunnerEventMap[K]);
      });
    };
    source.onopen = () => useConnection.setState({ state: 'live' });
    source.onerror = () => useConnection.setState({ state: 'reconnecting' });
    on('hello', () => {
      useConnection.setState({ state: 'live' });
      // Anything could have changed while we were away.
      void queryClient.invalidateQueries({ queryKey: WORKSPACE_KEY });
    });
    on('workspace.changed', () => {
      void queryClient.invalidateQueries({ queryKey: WORKSPACE_KEY });
      void queryClient.invalidateQueries({ queryKey: DRIFT_KEY });
      // A new manifest may reach new hosts or files, which needs trust again.
      void queryClient.invalidateQueries({ queryKey: TRUST_KEY });
    });
    // Test runs feed the health colours on the map and the Tests page, step by step.
    on('run.started', (run) => useTests.getState().runStarted(run));
    on('step.finished', (event) => useTests.getState().stepFinished(event));
    // A load test reports each second as it ends, for the live chart.
    on('run.progress', (progress) => useLoadProgress.getState().add(progress));
    // Calls seen live: the map animates them as they come.
    on('live.hops', (event) => publishHops(event));
    on('run.finished', (run) => {
      void queryClient.invalidateQueries({ queryKey: RUNS_KEY });
      useTests.getState().runFinished(run);
    });
    on('stats.updated', ({ env }) => {
      void queryClient.invalidateQueries({ queryKey: [...STATS_KEY, env] });
    });
    on('trust.changed', (payload) => {
      queryClient.setQueryData(TRUST_KEY, payload);
    });
    return () => source.close();
  }, [enabled, queryClient]);
}
