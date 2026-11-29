import {
  type FlowStep,
  formatMs,
  type Graph,
  type Manifest,
  resolveEndpointRef,
  type StepRecord,
} from '@systemscope/spec';
import { Map as MapIcon, Play } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLiveTrace } from '../api/live.ts';
import { useRun, useRuns } from '../api/runs.ts';
import { useDemo } from '../demo/demo.ts';
import { useRoute } from '../router.ts';
import { STATUS_COLOR } from '../runs/RunsPanel.tsx';
import { useEnvironment } from '../state/environment.ts';
import { useTests } from '../state/tests.ts';
import { MethodBadge } from '../ui/parts.tsx';
import { timeAgo } from '../ui/time.ts';
import { rowState, SPEEDS, useReplay } from './replay.ts';
import { spanSource, stepSpans } from './spans.ts';
import { waterfall } from './waterfall.ts';

/** What a step does, as its definition says: the call it makes, the hop it describes, the wait. */
function StepDefinition({ step, graph }: { step: FlowStep; graph: Graph }) {
  if ('hop' in step) {
    return (
      <span className="min-w-0 text-text-2">
        <span className="font-mono text-[12px]">{step.hop.replace('->', '→')}</span>
        {step.note ? <span className="text-text-3"> · {step.note}</span> : null}
      </span>
    );
  }
  if ('wait' in step) return <span className="text-text-2">Wait {step.wait}</span>;
  const endpoint = resolveEndpointRef(graph, step.call)?.endpoint;
  const extras = [
    step.auth ? `as ${step.auth}` : '',
    step.extract ? `saves ${Object.keys(step.extract).join(', ')}` : '',
    step.until ? 'waits until it matches' : '',
  ].filter(Boolean);
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      {endpoint?.method ? <MethodBadge method={endpoint.method} /> : null}
      <span className="truncate font-mono text-[12px] text-text">
        {endpoint?.path ?? step.call}
      </span>
      {extras.length > 0 ? (
        <span className="truncate text-[12px] text-text-3">{extras.join(' · ')}</span>
      ) : null}
    </span>
  );
}

/** A step's place in the run: a bar from when it started for as long as it took, or a mark. */
function Bar({
  start,
  width,
  mark,
  step,
  dim,
}: {
  start: number;
  width: number;
  mark: boolean;
  step: StepRecord;
  /** During a replay, a step the playhead has not reached yet. */
  dim: boolean;
}) {
  const color = STATUS_COLOR[step.status];
  const opacity = dim ? 0.3 : 1;
  if (mark) {
    return (
      <span
        aria-hidden
        className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-text-3 bg-panel"
        style={{ left: `${start * 100}%`, opacity }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className="absolute top-1/2 h-2.5 -translate-y-1/2 rounded-sm"
      style={{
        left: `${start * 100}%`,
        width: `max(3px, ${width * 100}%)`,
        background: color,
        opacity,
      }}
    />
  );
}

/**
 * The journeys through the system, and how the last run of each went: every step in order, with
 * a waterfall of when it ran and how long it took. A flow runs from here with the same rules as
 * a test: it asks before calls that change data, and refuses locked environments.
 */
export function FlowsPage({ graph, manifest }: { graph: Graph; manifest: Manifest }) {
  const search = useRoute((s) => s.search);
  const navigate = useRoute((s) => s.navigate);
  const env = useEnvironment((s) => s.env);
  const live = useDemo((s) => s.reason) === null;
  const problem = useTests((s) => s.problem);
  const [asked, setAsked] = useState<{ flow: string; at: number }>();
  const flows = Object.entries(manifest.flows ?? {});
  const selected = search.get('flow') ?? flows[0]?.[0];
  const flow = selected ? manifest.flows?.[selected] : undefined;
  const runs = useRuns(live, 100);
  const latest = runs.data?.find((run) => run.flow === selected);
  const run = useRun(latest?.id);
  // Running from the moment Run is pressed until a run of this flow that started after it is stored.
  const running =
    asked !== undefined &&
    asked.flow === selected &&
    !(latest && Date.parse(latest.startedAt) >= asked.at - 2000);

  const timeline = run.data ? waterfall(run.data.steps) : undefined;
  // What the services did for each step, from live mode. Spans keep coming for a little while
  // after the run: exporters send in batches, and a worker may finish after the last step.
  const finishedAt = run.data?.finishedAt ? Date.parse(run.data.finishedAt) : undefined;
  const recent = finishedAt === undefined || Date.now() - finishedAt < 30_000;
  const trace = useLiveTrace(run.data?.traceId, recent ? 1000 : false);
  const caused =
    timeline && run.data ? stepSpans(run.data, trace.data ?? [], timeline.totalMs) : undefined;
  const scale = caused?.scale ?? 1;
  const totalMs = caused?.totalMs ?? timeline?.totalMs ?? 0;
  const replay = useReplay(totalMs);
  const { reset } = replay;
  // A new run, or another flow's, starts without a replay.
  const shown = run.data?.id;
  useEffect(() => {
    void shown;
    reset();
  }, [shown, reset]);

  if (flows.length === 0) {
    return (
      <div className="grid h-full place-items-center p-8 text-center text-text-3">
        <div className="max-w-md">
          <p className="m-0 text-[15px] font-medium text-text">No flows yet</p>
          <p className="m-0 mt-1">
            A flow is a journey through the system, step by step: describe one under{' '}
            <code className="text-text-2">flows:</code> in the manifest, and it can be run from
            here.
          </p>
        </div>
      </div>
    );
  }

  // A flow's steps are fixed and in order: their number is who they are.
  const numbered = (flow?.steps ?? []).map((step, position) => ({ step, number: position + 1 }));
  return (
    <div className="flex h-full min-h-0">
      <nav aria-label="Flows" className="w-64 shrink-0 overflow-y-auto border-r border-line p-2">
        {flows.map(([id, each]) => (
          <button
            key={id}
            type="button"
            aria-current={id === selected ? 'page' : undefined}
            onClick={() => navigate(`/flows?flow=${encodeURIComponent(id)}`)}
            className="block w-full rounded-md px-2.5 py-2 text-left hover:bg-raised aria-[current=page]:bg-raised"
          >
            <span className="block truncate text-text">{each.label ?? id}</span>
            <span className="block truncate text-[12px] text-text-3">
              {each.steps.length} steps{each.actor ? ` · from ${each.actor}` : ''}
            </span>
          </button>
        ))}
      </nav>

      {flow && selected ? (
        <section aria-label={flow.label ?? selected} className="min-w-0 flex-1 overflow-y-auto p-5">
          <header className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="m-0 text-[18px] font-semibold">{flow.label ?? selected}</h1>
              {flow.description ? <p className="m-0 mt-1 text-text-2">{flow.description}</p> : null}
            </div>
            <button
              type="button"
              onClick={() => navigate(`/map?flow=${encodeURIComponent(selected)}`)}
              className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-text-2 hover:border-line-strong hover:text-text"
            >
              <MapIcon size={13} aria-hidden />
              Show on map
            </button>
            <button
              type="button"
              disabled={!live || !env || running}
              title={live ? undefined : 'Flows run through a SystemScope runner.'}
              onClick={() => {
                if (!env) return;
                setAsked({ flow: selected, at: Date.now() });
                void useTests.getState().start({ env, flow: selected });
              }}
              className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 font-medium text-accent-text disabled:opacity-50"
            >
              <Play size={13} aria-hidden />
              {running ? 'Running…' : `Run in ${env ?? '…'}`}
            </button>
          </header>
          {problem ? <p className="m-0 mt-3 text-err">{problem}</p> : null}

          <p className="m-0 mb-2 mt-5 text-[12.5px] text-text-3" aria-live="polite">
            {run.data ? (
              <>
                Last run{' '}
                <span style={{ color: STATUS_COLOR[run.data.status] }}>{run.data.status}</span> in{' '}
                {run.data.env}, {formatMs(timeline?.totalMs ?? 0)} · {timeAgo(run.data.startedAt)}
              </>
            ) : (
              'Not run yet: run it to see each step and how long it took.'
            )}
          </p>
          {timeline ? (
            <div
              className="mb-2 flex items-center gap-2 text-[12.5px] text-text-3"
              data-testid="replay"
              data-state={replay.playing ? 'playing' : replay.at === 1 ? 'done' : 'idle'}
            >
              <span>Replay</span>
              {SPEEDS.map((speed) => (
                <button
                  key={speed}
                  type="button"
                  onClick={() => replay.play(speed)}
                  className="rounded-md border border-line px-2 py-0.5 tabular-nums text-text-2 hover:border-line-strong hover:text-text"
                >
                  {speed}×
                </button>
              ))}
              {replay.at !== undefined ? (
                <span className="tabular-nums">
                  {formatMs(replay.at * totalMs)} of {formatMs(totalMs)}
                </span>
              ) : null}
            </div>
          ) : null}
          <ol className="m-0 list-none rounded-lg border border-line p-0" data-testid="waterfall">
            {numbered.map(({ step, number }) => {
              const row = timeline?.rows[number - 1];
              const start = (row?.start ?? 0) * scale;
              const width = (row?.width ?? 0) * scale;
              const state = row ? rowState(start, width, replay.at) : 'idle';
              const spans = caused?.rows.get(number - 1) ?? [];
              return (
                <li
                  key={number}
                  data-replay={state}
                  className={`grid grid-cols-[28px_minmax(0,1.2fr)_minmax(0,1fr)_72px] items-center gap-3 border-b border-line px-3 py-2 last:border-b-0 ${state === 'running' ? 'bg-raised' : ''}`}
                >
                  <span className="text-right text-[12px] text-text-3 tabular-nums">{number}</span>
                  <StepDefinition step={step} graph={graph} />
                  <span className="relative h-4" aria-hidden={!row}>
                    <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
                    {row ? (
                      <Bar {...row} start={start} width={width} dim={state === 'waiting'} />
                    ) : null}
                    {replay.at !== undefined ? (
                      <span
                        className="absolute inset-y-[-8px] w-px bg-accent"
                        style={{ left: `${replay.at * 100}%` }}
                      />
                    ) : null}
                  </span>
                  <span className="text-right text-[12px] text-text-2 tabular-nums">
                    {row && !row.mark && row.step.durationMs !== undefined
                      ? formatMs(row.step.durationMs)
                      : row?.mark
                        ? 'described'
                        : ''}
                    {row?.step.attempts && row.step.attempts > 1 ? (
                      <span className="block text-[11px] text-text-3">
                        {row.step.attempts} tries
                      </span>
                    ) : null}
                  </span>
                  {row?.step.error && row.step.status !== 'skipped' ? (
                    <p className="col-span-4 m-0 pl-10 text-[12px] text-err">{row.step.error}</p>
                  ) : null}
                  {spans.length > 0 ? (
                    <ol
                      aria-label={`What the services did for step ${number}`}
                      data-testid="step-spans"
                      className="col-span-4 m-0 list-none p-0"
                    >
                      {spans.map((each) => {
                        const spanState = rowState(each.start, each.width, replay.at);
                        const failed = each.span.status === 'error';
                        const source = spanSource(each.span, graph);
                        return (
                          <li
                            key={each.span.spanId}
                            className="grid grid-cols-[28px_minmax(0,1.2fr)_minmax(0,1fr)_72px] items-center gap-3 py-[3px] text-[12px]"
                          >
                            <span aria-hidden />
                            <span
                              className="min-w-0 truncate"
                              style={{ paddingLeft: `${(each.depth - 1) * 14}px` }}
                            >
                              <span
                                className="text-text-3"
                                title={
                                  source.service
                                    ? `Sent as service.name ${source.service}`
                                    : undefined
                                }
                              >
                                {source.name}
                              </span>{' '}
                              <span className={failed ? 'text-err' : 'text-text-2'}>
                                {each.span.name}
                              </span>
                            </span>
                            <span className="relative h-3" aria-hidden>
                              <span
                                className="absolute top-1/2 h-1.5 -translate-y-1/2 rounded-sm"
                                style={{
                                  left: `${each.start * 100}%`,
                                  width: `max(2px, ${each.width * 100}%)`,
                                  background: failed ? 'var(--err)' : 'var(--info)',
                                  opacity: spanState === 'waiting' ? 0.3 : 0.85,
                                }}
                              />
                            </span>
                            <span className="text-right tabular-nums text-text-3">
                              {formatMs(each.span.durationMs)}
                            </span>
                          </li>
                        );
                      })}
                    </ol>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}
    </div>
  );
}
