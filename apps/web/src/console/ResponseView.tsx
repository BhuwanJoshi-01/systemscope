import type { RunRecord, StoredResponse } from '@systemscope/spec';
import { CircleAlert, Repeat } from 'lucide-react';
import { useState } from 'react';
import { formatBytes, ms, prettyBody, statusTone, timingSegments } from './response.ts';

const TONE = {
  ok: 'var(--ok)',
  info: 'var(--info)',
  warn: 'var(--warn)',
  err: 'var(--err)',
} as const;

/** Where the time went, phase by phase, as one bar with exact values underneath. */
export function TimingBar({ timings }: { timings: StoredResponse['timings'] }) {
  const segments = timingSegments(timings);
  return (
    <figure className="m-0" aria-label="Where the time went">
      <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-raised">
        {segments.map((s) => (
          <span
            key={s.phase}
            title={`${s.label}: ${ms(s.ms)}. ${s.meaning}.`}
            style={{ width: `${Math.max(s.share * 100, s.ms > 0 ? 1 : 0)}%`, background: s.color }}
          />
        ))}
      </div>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-text-2">
        {segments.map((s) => (
          <span key={s.phase} className="flex items-center gap-1.5" title={s.meaning}>
            <span aria-hidden className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
            {s.label} <span className="tabular-nums text-text">{ms(s.ms)}</span>
          </span>
        ))}
        {timings.reused === true && (
          <span className="flex items-center gap-1 text-text-3">
            <Repeat size={12} aria-hidden />
            connection reused
          </span>
        )}
      </figcaption>
    </figure>
  );
}

function Headers({ headers }: { headers: StoredResponse['headers'] }) {
  const rows = Object.entries(headers);
  if (rows.length === 0) return <p className="m-0 text-text-3">No headers.</p>;
  return (
    <table className="w-full border-collapse text-[12.5px]">
      <tbody>
        {rows.map(([name, value]) => (
          <tr key={name} className="border-t border-line align-top">
            <th className="w-[38%] py-1 pr-3 text-left font-normal text-text-3">{name}</th>
            <td className="break-all py-1 font-mono">
              {Array.isArray(value) ? value.join('\n') : value}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One run's answer: status, timings, redirects, headers and body. */
export function ResponseView({ run }: { run: RunRecord }) {
  const [tab, setTab] = useState<'body' | 'headers'>('body');
  const step = run.steps[0];
  const response = step?.response;
  if (!response) {
    return (
      <div role="alert" className="flex gap-2.5 rounded-lg border border-err/40 bg-err/10 p-3">
        <CircleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-err" />
        <div>
          <div className="font-semibold">No answer</div>
          <div className="text-text-2">
            {step?.error ?? run.error ?? 'The call did not complete.'}
          </div>
        </div>
      </div>
    );
  }
  const body = prettyBody(response.body);
  const tone = statusTone(response.status);
  return (
    <div className="flex min-h-0 flex-col gap-4">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span
          role="status"
          className="rounded-md px-2 py-0.5 text-[15px] font-semibold tabular-nums"
          style={{
            color: TONE[tone],
            background: `color-mix(in srgb, ${TONE[tone]} 14%, transparent)`,
          }}
        >
          {response.status} {response.statusText}
        </span>
        <span className="tabular-nums text-text-2">{ms(response.timings.total)}</span>
        <span className="text-text-2">{formatBytes(response.size)}</span>
        {response.bodyTruncated && (
          <span className="text-warn">The body is longer than 64 KB; the start is shown.</span>
        )}
      </div>
      <TimingBar timings={response.timings} />
      {response.redirects && response.redirects.length > 0 && (
        <ol className="m-0 list-none space-y-0.5 p-0 text-[12.5px] text-text-2">
          {response.redirects.map((hop) => (
            <li key={`${hop.status}:${hop.url}`}>
              <span className="tabular-nums">{hop.status}</span> from <code>{hop.url}</code>
            </li>
          ))}
        </ol>
      )}
      <div>
        <div role="tablist" aria-label="Answer" className="mb-2 flex gap-1 border-b border-line">
          {(['body', 'headers'] as const).map((name) => (
            <button
              key={name}
              type="button"
              role="tab"
              aria-selected={tab === name}
              onClick={() => setTab(name)}
              className={`-mb-px border-b-2 px-2.5 py-1.5 capitalize ${
                tab === name
                  ? 'border-accent text-text'
                  : 'border-transparent text-text-3 hover:text-text-2'
              }`}
            >
              {name}
            </button>
          ))}
        </div>
        {tab === 'body' ? (
          body.text ? (
            <pre className="m-0 max-h-[50vh] overflow-auto rounded-lg bg-bg p-3 font-mono text-[12.5px] leading-relaxed">
              {body.text}
            </pre>
          ) : (
            <p className="m-0 text-text-3">The answer has no body.</p>
          )
        ) : (
          <Headers headers={response.headers} />
        )}
      </div>
    </div>
  );
}
