import { environmentPolicy, type Manifest } from '@systemscope/spec';
import { Lock } from 'lucide-react';
import { useEffect } from 'react';
import { useEnvironment } from '../state/environment.ts';
import { environmentHeading } from '../ui/environments.ts';

/** Chooses the environment calls go to, and says when it is locked or read-only. */
export function EnvironmentPicker({
  manifest,
  manifestPath,
}: {
  manifest: Manifest;
  manifestPath: string;
}) {
  const env = useEnvironment((s) => s.env);
  const sync = useEnvironment((s) => s.sync);
  const choose = useEnvironment((s) => s.choose);
  useEffect(() => sync(manifest, manifestPath), [manifest, manifestPath, sync]);

  const environments = Object.entries(manifest.environments ?? {});
  if (environments.length === 0 || !env) return null;
  const policy = environmentPolicy(manifest.environments?.[env] ?? {});
  const rule = policy.locked ? 'locked' : policy.readOnly ? 'read-only' : undefined;

  return (
    <div className="flex items-center gap-1.5">
      <label className="flex items-center gap-1.5 text-text-3">
        <span className="sr-only">Environment</span>
        <select
          value={env}
          onChange={(event) => choose(event.target.value, manifestPath)}
          className="h-8 rounded-md border border-line bg-bg px-2 text-text"
        >
          {environments.map(([id, environment]) => (
            <option key={id} value={id}>
              {environmentHeading(id, environment).title}
            </option>
          ))}
        </select>
      </label>
      {rule && (
        <span
          title={
            rule === 'locked'
              ? 'Calls need you to unlock this environment first, by typing its name.'
              : 'Only calls that cannot change data are allowed here.'
          }
          className="flex h-6 items-center gap-1 rounded-full border border-warn/50 px-2 text-xs text-warn"
        >
          {rule === 'locked' && <Lock size={11} aria-hidden />}
          {rule}
        </span>
      )}
    </div>
  );
}
