import { type ConnectionState, useConnection } from '../api/events.ts';

const LABELS: Record<ConnectionState, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
};

/** Whether live updates from the runner are flowing. */
export function StatusPill() {
  const state = useConnection((s) => s.state);
  const color = state === 'live' ? 'bg-ok' : state === 'reconnecting' ? 'bg-warn' : 'bg-text-3';
  return (
    <span
      role="status"
      title={
        state === 'live'
          ? 'Changes to the manifest appear here as soon as you save'
          : 'Waiting for the runner'
      }
      className="flex h-6 items-center gap-1.5 rounded-full border border-line px-2.5 text-xs text-text-2"
    >
      <span
        className={`h-1.5 w-1.5 rounded-full ${color} ${state === 'reconnecting' ? 'animate-pulse' : ''}`}
      />
      {LABELS[state]}
    </span>
  );
}
