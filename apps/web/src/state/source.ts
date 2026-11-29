import { create } from 'zustand';
import { demoRequested } from '../demo/demo.ts';
import { holdsSnapshot } from '../snapshot/element.ts';

/**
 * What is behind the page:
 * - `runner`: a SystemScope runner, which serves the workspace and makes every call;
 * - `demo`: the bundled demo, because the address asked for it;
 * - `no-runner`: the bundled demo, because no runner answered;
 * - `snapshot`: a map written by `systemscope export static`, held in the page itself.
 *
 * Only a runner can call, run or save anything: everything else is for looking.
 */
export type Source = 'runner' | 'demo' | 'no-runner' | 'snapshot';

/** The source a page starts with: its own map, if it holds one, else what its address asks. */
export function initialSource(search: string, snapshot = false): Source {
  if (snapshot) return 'snapshot';
  return demoRequested(search) ? 'demo' : 'runner';
}

interface SourceState {
  source: Source;
  /** No runner answered: show the demo instead, and say why. */
  noRunner(): void;
}

export const useSource = create<SourceState>((set) => ({
  source:
    typeof window === 'undefined'
      ? 'runner'
      : initialSource(window.location.search, holdsSnapshot(document)),
  noRunner: () => set({ source: 'no-runner' }),
}));

/** True when a runner is behind the page, so calls, runs and saves can work. */
export function useRunner(): boolean {
  return useSource((s) => s.source === 'runner');
}

/** True when the page shows the bundled demo, for either reason. */
export function isDemo(source: Source): boolean {
  return source === 'demo' || source === 'no-runner';
}
