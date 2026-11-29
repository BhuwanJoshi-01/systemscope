import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOAST_MS, useToast } from './toast.ts';

beforeEach(() => {
  vi.useFakeTimers();
  useToast.getState().clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the toast', () => {
  it('says a message once, then clears it', () => {
    useToast.getState().show('Copied');
    expect(useToast.getState().message?.text).toBe('Copied');
    vi.advanceTimersByTime(TOAST_MS - 1);
    expect(useToast.getState().message?.text).toBe('Copied');
    vi.advanceTimersByTime(1);
    expect(useToast.getState().message).toBeUndefined();
  });

  it('gives a new message its full time, even when the text is the same', () => {
    useToast.getState().show('Copied');
    const first = useToast.getState().message?.id;
    vi.advanceTimersByTime(TOAST_MS - 100);
    useToast.getState().show('Copied');
    expect(useToast.getState().message?.id).not.toBe(first);
    vi.advanceTimersByTime(TOAST_MS - 100);
    expect(useToast.getState().message?.text).toBe('Copied');
    vi.advanceTimersByTime(100);
    expect(useToast.getState().message).toBeUndefined();
  });
});
