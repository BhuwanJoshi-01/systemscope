import { formatMs } from '@systemscope/spec';

export type TimingPhase = 'dns' | 'tcp' | 'tls' | 'wait' | 'download';

export const PHASES: { phase: TimingPhase; label: string; color: string; meaning: string }[] = [
  { phase: 'dns', label: 'DNS', color: 'var(--layer-client)', meaning: 'Finding the address' },
  { phase: 'tcp', label: 'Connect', color: 'var(--layer-data)', meaning: 'Opening the connection' },
  { phase: 'tls', label: 'TLS', color: 'var(--layer-edge)', meaning: 'Agreeing on encryption' },
  { phase: 'wait', label: 'Waiting', color: 'var(--accent)', meaning: 'The server working on it' },
  { phase: 'download', label: 'Download', color: 'var(--ok)', meaning: 'Receiving the answer' },
];

export interface TimingSegment {
  phase: TimingPhase;
  label: string;
  color: string;
  meaning: string;
  ms: number;
  /** Share of the total, from 0 to 1. */
  share: number;
}

/** The phases that happened, with their share of the total, in the order they happened. */
export function timingSegments(timings: Record<string, number | boolean>): TimingSegment[] {
  const total = typeof timings.total === 'number' ? timings.total : 0;
  return PHASES.flatMap((info) => {
    const ms = timings[info.phase];
    if (typeof ms !== 'number' || ms < 0) return [];
    return [{ ...info, ms, share: total > 0 ? Math.min(ms / total, 1) : 0 }];
  });
}

/** "812 B", "1.2 KB", "3.4 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`;
}

/** A body ready to show: JSON indented when it is JSON, otherwise the text as it came. */
export function prettyBody(text: string | undefined): { text: string; json: boolean } {
  if (text === undefined || text === '') return { text: '', json: false };
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return { text: JSON.stringify(JSON.parse(text), null, 2), json: true };
    } catch {
      // Not JSON after all: show it as it came.
    }
  }
  return { text, json: false };
}

export type StatusTone = 'ok' | 'info' | 'warn' | 'err';

/** 2xx is good news, 3xx a pointer elsewhere, 4xx a problem with the call, 5xx with the server. */
export function statusTone(status: number): StatusTone {
  if (status >= 500) return 'err';
  if (status >= 400) return 'warn';
  if (status >= 300) return 'info';
  return 'ok';
}

export const ms = (value: number | boolean | undefined) =>
  typeof value === 'number' ? formatMs(value) : '';
