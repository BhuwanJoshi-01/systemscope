import type { LivePayload } from '@systemscope/spec';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { clearLive, LIVE_KEY, useLive } from '../api/live.ts';
import { useDemo } from '../demo/demo.ts';

/** The environment variable that points an OpenTelemetry exporter at the runner. */
export function exporterSetting(payload: Pick<LivePayload, 'endpoint'>): string {
  return `OTEL_EXPORTER_OTLP_ENDPOINT=${payload.endpoint.replace(/\/v1\/traces$/, '')}`;
}

/** What the pill says: whether traces are coming in. */
export function liveLabel(payload: LivePayload | undefined): string {
  if (!payload) return 'Traces';
  return payload.receiving ? 'Traces' : 'No traces';
}

/**
 * Whether OpenTelemetry spans are arriving: live mode. Opens a small panel that says how to send
 * them, how many are kept, and lets them go.
 */
export function LivePill() {
  const demo = useDemo((s) => s.reason !== null);
  const live = useLive(!demo);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === 'Escape'
          : !panel.current?.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);
  if (demo || !live.data) return null;
  const payload = live.data;
  return (
    <div ref={panel} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((was) => !was)}
        className="flex h-6 items-center gap-1.5 rounded-full border border-line px-2.5 text-xs text-text-2 hover:border-line-strong hover:text-text"
      >
        <span
          aria-hidden
          className={`h-1.5 w-1.5 rounded-full ${payload.receiving ? 'bg-info motion-safe:animate-pulse' : 'bg-text-3'}`}
        />
        {liveLabel(payload)}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label="Live traces"
          className="absolute right-0 top-8 z-30 w-[26rem] max-w-[calc(100vw-2rem)] rounded-lg border border-line bg-panel p-3 text-[12.5px] shadow-xl"
        >
          <p className="m-0 text-text">
            {payload.receiving
              ? `Spans are arriving: ${payload.spans.toLocaleString('en')} kept, in ${payload.traces.toLocaleString('en')} traces.`
              : 'No spans lately. Point an OpenTelemetry exporter at this runner:'}
          </p>
          <code className="mt-2 block break-all rounded-md bg-raised px-2 py-1.5 text-text">
            {exporterSetting(payload)}
          </code>
          <p className="m-0 mt-2 text-text-3">
            Calls between parts move along the map as they happen. Spans stay in memory only, for 15
            minutes.
          </p>
          {payload.spans > 0 ? (
            <button
              type="button"
              onClick={() => {
                void clearLive().then(() => queryClient.invalidateQueries({ queryKey: LIVE_KEY }));
              }}
              className="mt-2 rounded-md border border-line px-2 py-1 text-text-2 hover:border-line-strong hover:text-text"
            >
              Let go of the spans kept
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
