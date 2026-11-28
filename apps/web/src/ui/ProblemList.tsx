import type { Diagnostic } from '@systemscope/spec';
import { diagnosticKeys, locationOf } from './diagnostics.ts';

const SEVERITY_COLOR = {
  error: 'var(--err)',
  warning: 'var(--warn)',
  info: 'var(--info)',
} as const;

/** Manifest problems as cards: severity, code, message, how to fix it, and where. */
export function ProblemList({
  diagnostics,
  manifestPath,
}: {
  diagnostics: Diagnostic[];
  manifestPath: string;
}) {
  const keys = diagnosticKeys(diagnostics);
  return (
    <ul className="m-0 max-w-[90ch] list-none space-y-2 p-0">
      {diagnostics.map((d, i) => {
        const where = locationOf(d, manifestPath);
        return (
          <li key={keys[i]} className="rounded-lg border border-line bg-panel p-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="font-semibold" style={{ color: SEVERITY_COLOR[d.severity] }}>
                {d.severity}
              </span>
              <code className="text-text-3">{d.code}</code>
              <span>{d.message}</span>
            </div>
            {d.hint && <div className="mt-1 text-text-2">{d.hint}</div>}
            {where && <code className="mt-1 block text-[11.5px] text-text-3">{where}</code>}
          </li>
        );
      })}
    </ul>
  );
}
