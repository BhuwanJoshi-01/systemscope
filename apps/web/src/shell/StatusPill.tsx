import { type ConnectionState, useConnection } from '../api/events.ts';
import { useRunner, useSource } from '../state/source.ts';

const LABELS: Record<ConnectionState, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
};

/** Whether live updates from the runner are flowing. */
export function StatusPill() {
  const state = useConnection((s) => s.state);
  const runner = useRunner();
  const source = useSource((s) => s.source);
  if (source === 'snapshot') {
    return (
      <span
        role="status"
        title="A map exported with systemscope export static. It calls nothing."
        className="flex h-6 items-center gap-1.5 rounded-full border border-accent/50 px-2.5 text-xs text-accent"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
        Snapshot
      </span>
    );
  }
  if (!runner) {
    return (
      <span
        role="status"
        title="A made-up system bundled with SystemScope. Nothing here is yours."
        className="flex h-6 items-center gap-1.5 rounded-full border border-accent/50 px-2.5 text-xs text-accent"
      >
        <span className="h-1.5 w-1.5 rounded-full bg-accent" />
        Demo
      </span>
    );
  }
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
