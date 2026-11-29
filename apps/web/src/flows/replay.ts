import { useCallback, useEffect, useRef, useState } from 'react';

export const SPEEDS = [1, 5, 20] as const;
export type Speed = (typeof SPEEDS)[number];

/** Where a row is during a replay: not reached yet, happening now, or done. */
export function rowState(
  start: number,
  width: number,
  at: number | undefined,
): 'idle' | 'waiting' | 'running' | 'done' {
  if (at === undefined) return 'idle';
  if (at < start) return 'waiting';
  return at < start + width ? 'running' : 'done';
}

const reducedMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/**
 * Plays a run back at a chosen speed: `at` goes from 0 to 1 over the run's real length divided
 * by the speed. With reduced motion it goes straight to the end.
 */
export function useReplay(totalMs: number) {
  const [at, setAt] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const frame = useRef<number | undefined>(undefined);
  const stop = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    setPlaying(false);
  }, []);
  const play = useCallback(
    (speed: Speed) => {
      stop();
      if (reducedMotion() || totalMs <= 0) {
        setAt(1);
        return;
      }
      const began = performance.now();
      setPlaying(true);
      const tick = (now: number) => {
        const share = Math.min(1, ((now - began) * speed) / totalMs);
        setAt(share);
        if (share < 1) frame.current = requestAnimationFrame(tick);
        else stop();
      };
      frame.current = requestAnimationFrame(tick);
    },
    [stop, totalMs],
  );
  const reset = useCallback(() => {
    stop();
    setAt(undefined);
  }, [stop]);
  useEffect(() => stop, [stop]);
  return { at, playing, play, reset };
}
