import { formatMs, type Graph, type Manifest, resolveEndpointRef, toMs } from '@systemscope/spec';
import { Download, Play, Square } from 'lucide-react';
import { useState } from 'react';
import { cancelLoad, fetchK6, saveText } from '../api/load.ts';
import { useRun, useRuns } from '../api/runs.ts';
import { EmptyState } from '../pages/EmptyState.tsx';
import { hrefFor, useRoute } from '../router.ts';
import { STATUS_COLOR } from '../runs/RunsPanel.tsx';
import { useEnvironment } from '../state/environment.ts';
import { useRunner } from '../state/source.ts';
import { useTests } from '../state/tests.ts';
import { MethodBadge } from '../ui/parts.tsx';
import { timeAgo } from '../ui/time.ts';
import {
  flowSteps,
  judgedLine,
  type LoadTest,
  loadAllowance,
  loadBudget,
  profileLine,
  profileShort,
} from './describe.ts';
import { LoadChart } from './LoadChart.tsx';
import { LoadNumbers } from './LoadNumbers.tsx';
import { useLoadProgress } from './progress.ts';

/**
 * The load tests, and how the last run of each went: what it asks for, whether this environment
 * allows it, every second live as it runs, and the result against its limits. A test can be
 * exported to k6 from here, for loads bigger than the runner allows or places it refuses.
 */
export function LoadPage({ graph, manifest }: { graph: Graph; manifest: Manifest }) {
  const search = useRoute((s) => s.search);
  const navigate = useRoute((s) => s.navigate);
  const env = useEnvironment((s) => s.env);
  const live = useRunner();
  const problem = useTests((s) => s.problem);
  const starting = useTests((s) => s.starting);
  const running = useTests((s) => s.running);
  const progress = useLoadProgress((s) => s.seconds);
  const [stopping, setStopping] = useState<string>();
  const [message, setMessage] = useState<string>();
  const [exported, setExported] = useState<string[]>();

  const tests = Object.entries(manifest.tests ?? {}).filter(
    (entry): entry is [string, LoadTest] => entry[1].type === 'load',
  );
  const selected = search.get('test') ?? tests[0]?.[0];
  const test = tests.find(([id]) => id === selected)?.[1];
  const runId = Object.entries(running).find(
    ([, each]) => each.test === selected && each.env === env,
  )?.[0];
  const runs = useRuns(live, 100);
  const latest = runs.data?.find((run) => run.test === selected && run.env === env);
  const stored = useRun(runId ? undefined : latest?.id);

  if (tests.length === 0 || !selected || !test) {
    return (
      <EmptyState title="No load tests yet">
        A load test puts one endpoint under load for a while and judges how it held up. Add one
        under <code className="text-text">tests:</code>, for example{' '}
        <code className="text-text">
          {'busy: { type: load, target: api.products.list, profile: { rps: 50, duration: 30s } }'}
        </code>
        .
      </EmptyState>
    );
  }

  const entry = test.target ? resolveEndpointRef(graph, test.target) : undefined;
  const flow = test.flow !== undefined ? manifest.flows?.[test.flow] : undefined;
  const { budget, strict, of } = loadBudget(test, manifest, graph);
  const environment = env ? manifest.environments?.[env] : undefined;
  const allowance = env ? loadAllowance(test, env, environment, manifest) : undefined;
  const shownId = runId ?? latest?.id;
  const result = !runId && stored.data?.id === shownId ? stored.data : undefined;
  const load = result?.steps[0]?.load;
  const seconds = runId
    ? (progress[runId] ?? [])
    : (load?.seconds ?? (shownId ? progress[shownId] : undefined) ?? []);
  const plannedSeconds = toMs(test.profile.duration) / 1000;
  const p95 = budget?.p95 === undefined ? undefined : toMs(budget.p95);
  const busy = runId !== undefined;

  const run = () => {
    if (!env) return;
    setMessage(undefined);
    void useTests.getState().start({ env, ids: [selected] });
  };
  const stop = async () => {
    if (!runId) return;
    setStopping(runId);
    const why = await cancelLoad(runId).catch((error: Error) => error.message);
    if (why) setMessage(why);
    setStopping(undefined);
  };
  const exportK6 = async () => {
    if (!env) return;
    setMessage(undefined);
    try {
      const { script, notes, filename } = await fetchK6(env, [selected]);
      saveText(filename, script);
      setExported(notes);
    } catch (error) {
      setMessage((error as Error).message);
    }
  };

  return (
    <div className="flex h-full min-h-0">
      <nav
        aria-label="Load tests"
        className="w-64 shrink-0 overflow-y-auto border-r border-line p-2"
      >
        {tests.map(([id, each]) => (
          <button
            key={id}
            type="button"
            aria-current={id === selected ? 'page' : undefined}
            onClick={() => {
              setExported(undefined);
              setMessage(undefined);
              navigate(`/load?test=${encodeURIComponent(id)}`);
            }}
            className="block w-full rounded-md px-2.5 py-2 text-left hover:bg-raised aria-[current=page]:bg-raised"
          >
            <span className="block truncate text-text">{each.label ?? id}</span>
            <span className="block truncate text-[12px] text-text-3">{profileShort(each)}</span>
          </button>
        ))}
      </nav>

      <section aria-label={test.label ?? selected} className="min-w-0 flex-1 overflow-y-auto p-5">
        <header className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="m-0 text-[18px] font-semibold">{test.label ?? selected}</h1>
            {test.flow !== undefined ? (
              <p className="m-0 mt-1 text-text-2">
                Flow:{' '}
                <a
                  href={hrefFor(`/map?flow=${encodeURIComponent(test.flow)}`)}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)
                      return;
                    event.preventDefault();
                    navigate(`/map?flow=${encodeURIComponent(test.flow ?? '')}`);
                  }}
                  className="text-accent"
                >
                  {flow?.label ?? test.flow}
                </a>
                <br />
                Each run: {flowSteps(flow, graph)}.
              </p>
            ) : (
              <p className="m-0 mt-1 flex min-w-0 items-baseline gap-2">
                {entry?.endpoint.method ? <MethodBadge method={entry.endpoint.method} /> : null}
                <span className="truncate font-mono text-[12px] text-text">
                  {entry?.endpoint.path ?? test.target}
                </span>
              </p>
            )}
            <p className="m-0 mt-2 text-text-2">{profileLine(test)}.</p>
            <p className="m-0 text-text-2">{judgedLine(budget, strict, of)}</p>
            {allowance && !allowance.allowed ? (
              <p className="m-0 mt-1 text-warn">{allowance.reason}</p>
            ) : allowance?.caps ? (
              <p className="m-0 mt-1 text-[12.5px] text-text-3">{allowance.caps}</p>
            ) : null}
          </div>
          <button
            type="button"
            disabled={!live || !env}
            title={live ? 'A k6 script of this test, for bigger loads' : undefined}
            onClick={() => void exportK6()}
            className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-text-2 hover:border-line-strong hover:text-text disabled:opacity-50"
          >
            <Download size={13} aria-hidden />
            Export k6
          </button>
          {busy ? (
            <button
              type="button"
              disabled={stopping === runId}
              onClick={() => void stop()}
              className="flex h-8 items-center gap-1.5 rounded-md border border-err/60 px-3 font-medium text-err hover:bg-err/10 disabled:opacity-50"
            >
              <Square size={12} aria-hidden />
              {stopping === runId ? 'Stopping…' : 'Stop'}
            </button>
          ) : (
            <button
              type="button"
              disabled={!live || !env || starting || allowance?.allowed === false}
              title={live ? undefined : 'Load tests run through a SystemScope runner.'}
              onClick={run}
              className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 font-medium text-accent-text disabled:opacity-50"
            >
              <Play size={13} aria-hidden />
              {starting ? 'Starting…' : `Run in ${env ?? '…'}`}
            </button>
          )}
        </header>
        {problem || message ? <p className="m-0 mt-3 text-err">{message ?? problem}</p> : null}
        {exported && exported.length > 0 ? (
          <div className="mt-3 text-[12.5px] text-text-2">
            <p className="m-0">The k6 script leaves out:</p>
            <ul className="m-0 mt-1 pl-5">
              {exported.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <p className="m-0 mb-3 mt-5 text-[12.5px] text-text-3" aria-live="polite">
          {busy ? (
            <>
              Running in {env}: second {seconds.length} of {Math.ceil(plannedSeconds)}
            </>
          ) : result ? (
            <>
              Last run <span style={{ color: STATUS_COLOR[result.status] }}>{result.status}</span>{' '}
              in {result.env}
              {result.durationMs !== undefined ? `, ${formatMs(result.durationMs)}` : ''} ·{' '}
              {timeAgo(result.startedAt)}
            </>
          ) : (
            'Not run yet: run it to see each second as it happens.'
          )}
        </p>
        {result?.steps[0]?.error && result.status !== 'passed' ? (
          <p
            className={`m-0 mb-3 ${result.status === 'blocked' ? 'text-warn' : result.status === 'cancelled' ? 'text-text-2' : 'text-err'}`}
          >
            {result.steps[0].error}
          </p>
        ) : null}
        <LoadChart
          seconds={seconds}
          plannedSeconds={plannedSeconds}
          {...(test.profile.rps !== undefined ? { target: test.profile.rps } : {})}
          {...(p95 !== undefined ? { limit: { ms: p95, word: strict ? 'limit' : 'budget' } } : {})}
          waiting={busy && seconds.length === 0}
          unit={test.flow !== undefined ? 'run' : 'call'}
        />
        {load && !busy ? (
          <div className="mt-5">
            <LoadNumbers load={load} />
          </div>
        ) : null}
      </section>
    </div>
  );
}
