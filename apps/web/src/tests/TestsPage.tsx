import type { Manifest, RunRecord, RunSummary, Test } from '@systemscope/spec';
import { formatMs } from '@systemscope/spec';
import { LoaderCircle, Play } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useRun, useRuns } from '../api/runs.ts';
import { EmptyState } from '../pages/EmptyState.tsx';
import { useRoute } from '../router.ts';
import { useEnvironment } from '../state/environment.ts';
import { useRunner } from '../state/source.ts';
import { useTests } from '../state/tests.ts';
import { Tag } from '../ui/parts.tsx';
import { timeAgo } from '../ui/time.ts';
import { describeTest, latestByTest, newer, TEST_TYPES } from './describe.ts';
import { RunDetail, StatusMark } from './RunDetail.tsx';

/** A test's latest run: the full record when it streamed in, a summary when it was stored. */
type Latest = RunRecord | RunSummary;

/** Why a test would not run here, before it is even tried. */
function note(test: Test, env: string | null): string | undefined {
  if (test.skip) return typeof test.skip === 'string' ? `Skipped: ${test.skip}` : 'Skipped';
  if (env && test.env && !test.env.includes(env)) return `Runs only in ${test.env.join(', ')}`;
  return undefined;
}

/** The latest run of the chosen test, with its steps, from the stream or the store. */
function Result({ latest }: { latest: Latest | undefined }) {
  const full = latest && Array.isArray(latest.steps) ? (latest as RunRecord) : undefined;
  const stored = useRun(full ? undefined : latest?.id);
  const run = full ?? stored.data;
  if (!latest) {
    return <p className="m-0 text-text-3">This test has not run in this environment yet.</p>;
  }
  if (!run) return <p className="m-0 text-text-3">Loading the result…</p>;
  return <RunDetail run={run} />;
}

/** Every test in the manifest, its latest result in the chosen environment, and a way to run it. */
export function TestsPage({ manifest }: { manifest: Manifest }) {
  const env = useEnvironment((s) => s.env);
  const search = useRoute((s) => s.search);
  const navigate = useRoute((s) => s.navigate);
  // Stored runs come from a runner: the demo and a snapshot have none of their own.
  const stored = useRuns(useRunner(), 200);
  const live = useTests((s) => (env ? s.latest[env] : undefined));
  const running = useTests((s) => s.running);
  const starting = useTests((s) => s.starting);
  const [chosen, setChosen] = useState<string>();
  const [tag, setTag] = useState<string>();

  const tests = Object.entries(manifest.tests ?? {});
  const tags = [...new Set(tests.flatMap(([, t]) => t.tags ?? []))].sort();
  const shown = tag ? tests.filter(([, t]) => t.tags?.includes(tag)) : tests;
  // A load runs only on its own: running every test never puts anything under load.
  const quick = shown.filter(([, t]) => t.type !== 'load');
  const fromStore = useMemo(() => latestByTest(stored.data ?? [], env), [stored.data, env]);
  const latestOf = (id: string): Latest | undefined => newer(live?.[id], fromStore[id]);
  const isRunning = (id: string) =>
    Object.values(running).some((r) => r.test === id && r.env === env);
  const requested = search.get('run') ?? undefined;
  const asked = useRun(requested);
  const selected = chosen ?? (requested ? asked.data?.test : undefined) ?? shown[0]?.[0];
  const run = (ids: string[]) => {
    if (env) void useTests.getState().start({ env, ids });
  };

  if (tests.length === 0) {
    return (
      <EmptyState title="No tests yet">
        Add tests under <code className="text-text">tests:</code> in your manifest. Until then,{' '}
        <strong className="font-semibold text-text">Run smoke tests</strong> checks every part that
        can be checked and calls every plain GET.
      </EmptyState>
    );
  }

  return (
    <div className="grid h-full grid-cols-[minmax(360px,1fr)_minmax(340px,1fr)] overflow-hidden">
      <section aria-label="Tests" className="flex min-h-0 flex-col border-r border-line">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
          <h1 className="m-0 mr-2 text-[15px] font-semibold">Tests</h1>
          {tags.length > 0 ? (
            <select
              aria-label="Tag"
              value={tag ?? ''}
              onChange={(e) => setTag(e.target.value || undefined)}
              className="h-8 rounded-md border border-line bg-bg px-2 text-text"
            >
              <option value="">Every tag</option>
              {tags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          ) : null}
          <button
            type="button"
            disabled={env === null || starting || quick.length === 0}
            title={
              quick.length === 0
                ? 'Load tests run one at a time, from their own Run button.'
                : undefined
            }
            onClick={() => run(quick.map(([id]) => id))}
            className="ml-auto flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-text hover:border-line-strong disabled:cursor-not-allowed disabled:opacity-40"
          >
            <Play size={13} aria-hidden />
            {tag ? `Run the ${tag} tests` : 'Run every test'}
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto pb-4">
          {TEST_TYPES.map(({ type, title, question, note: about }) => {
            const group = shown.filter(([, t]) => t.type === type);
            if (group.length === 0) return null;
            return (
              <section key={type} aria-labelledby={`tests-${type}`} className="mt-4 px-4">
                <h2 id={`tests-${type}`} className="m-0 text-[13px] font-semibold">
                  {title}
                </h2>
                <p className="m-0 text-[12.5px] text-text-3">
                  {question}
                  {about ? ` ${about}` : ''}
                </p>
                <ul className="m-0 mt-1 list-none p-0">
                  {group.map(([id, test]) => {
                    const latest = latestOf(id);
                    const busy = isRunning(id);
                    const why = note(test, env);
                    return (
                      <li
                        key={id}
                        className={`flex items-start gap-1 rounded-md ${selected === id ? 'bg-raised' : ''}`}
                      >
                        <button
                          type="button"
                          aria-current={selected === id ? 'true' : undefined}
                          onClick={() => {
                            setChosen(id);
                            if (requested) navigate('/tests');
                          }}
                          className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-2 py-2 text-left hover:bg-raised"
                        >
                          {busy ? (
                            <LoaderCircle
                              size={12}
                              className="mt-[3px] shrink-0 text-info motion-safe:animate-spin"
                              aria-label="Running"
                            />
                          ) : latest ? (
                            <StatusMark status={latest.status} />
                          ) : (
                            <span
                              role="img"
                              aria-label="Not run yet"
                              className="mt-[5px] h-2 w-2 shrink-0 rounded-full border border-line-strong"
                            />
                          )}
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-baseline gap-x-2">
                              <code className="text-text">{id}</code>
                              {test.label ? (
                                <span className="text-text-2">{test.label}</span>
                              ) : null}
                            </span>
                            <span className="block truncate text-[12.5px] text-text-3">
                              {describeTest(test)}
                            </span>
                            {why ? (
                              <span className="block text-[12px] text-text-3">{why}</span>
                            ) : null}
                            {test.tags?.length ? (
                              <span className="mt-1 flex flex-wrap gap-1">
                                {test.tags.map((t) => (
                                  <Tag key={t}>{t}</Tag>
                                ))}
                              </span>
                            ) : null}
                          </span>
                          {latest ? (
                            <span className="shrink-0 text-right text-[12px] tabular-nums text-text-3">
                              {latest.durationMs !== undefined ? formatMs(latest.durationMs) : ''}
                              <span className="block">{timeAgo(latest.startedAt)}</span>
                            </span>
                          ) : null}
                        </button>
                        <button
                          type="button"
                          aria-label={`Run ${id}`}
                          title={`Run ${id} in ${env ?? 'this environment'}`}
                          disabled={env === null || busy || starting}
                          onClick={() => run([id])}
                          className="mt-1.5 grid h-7 w-7 shrink-0 place-items-center rounded-md text-text-2 hover:bg-bg hover:text-text disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          <Play size={13} aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      </section>
      <section aria-label="Result" className="min-h-0 overflow-auto p-4">
        {requested && !chosen && asked.data ? (
          <RunDetail run={asked.data} />
        ) : selected ? (
          <Result latest={latestOf(selected)} />
        ) : null}
      </section>
    </div>
  );
}
