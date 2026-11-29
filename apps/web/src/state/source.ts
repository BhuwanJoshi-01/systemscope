import { create } from 'zustand';
import { demoRequested } from '../demo/demo.ts';

/**
 * What is behind the page:
 * - `runner`: a SystemScope runner, which serves the workspace and makes every call;
 * - `demo`: the bundled demo, because the address asked for it;
 * - `no-runner`: the bundled demo, because no runner answered.
 *
 * Only a runner can call, run or save anything: everything else is for looking.
 */
export type Source = 'runner' | 'demo' | 'no-runner';

/** The source a page starts with, from its address. */
export function initialSource(search: string): Source {
  return demoRequested(search) ? 'demo' : 'runner';
}

interface SourceState {
  source: Source;
  /** No runner answered: show the demo instead, and say why. */
  noRunner(): void;
}

export const useSource = create<SourceState>((set) => ({
  source: typeof window === 'undefined' ? 'runner' : initialSource(window.location.search),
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
