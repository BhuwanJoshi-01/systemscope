import { CircleAlert, CircleCheck, LoaderCircle, Play } from 'lucide-react';
import { hrefFor, useRoute } from '../router.ts';
import { useEnvironment } from '../state/environment.ts';
import { suiteProgress, useTests } from '../state/tests.ts';

/**
 * Runs the smoke tests in the chosen environment: the tests tagged smoke, or a check of every
 * part and every plain GET. The map's health colours follow as each step finishes.
 */
export function RunSmoke({ enabled }: { enabled: boolean }) {
  const env = useEnvironment((s) => s.env);
  const suite = useTests((s) => s.suite);
  const starting = useTests((s) => s.starting);
  const problem = useTests((s) => s.problem);
  const navigate = useRoute((s) => s.navigate);
  const progress = suiteProgress(suite);
  const running = starting || (progress !== undefined && progress.done < progress.total);
  const ready = enabled && env !== null;
  const title = !enabled
    ? 'Tests need a SystemScope runner: open the map with systemscope serve'
    : env === null
      ? 'Add an environment to the manifest first: tests need addresses to call'
      : `Run the smoke tests in ${env}`;

  return (
    <div className="flex items-center gap-2">
      {problem ? (
        <span
          role="alert"
          title={problem}
          className="max-w-[20rem] truncate text-[12.5px] text-err"
        >
          {problem}
        </span>
      ) : !running && progress ? (
        <a
          href={hrefFor('/tests')}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            navigate('/tests');
          }}
          className="flex items-center gap-1 text-[12.5px] no-underline hover:underline"
          style={{
            color: progress.failed ? 'var(--err)' : progress.blocked ? 'var(--warn)' : 'var(--ok)',
          }}
        >
          {progress.failed || progress.blocked ? (
            <CircleAlert size={14} aria-hidden />
          ) : (
            <CircleCheck size={14} aria-hidden />
          )}
          {progress.failed
            ? `${progress.failed} failed`
            : progress.blocked
              ? `${progress.blocked} blocked`
              : 'All passed'}
        </a>
      ) : null}
      <button
        type="button"
        disabled={!ready || running}
        title={title}
        onClick={() => {
          if (env) void useTests.getState().start({ env, preset: 'smoke' });
        }}
        className="flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 font-medium text-accent-text disabled:cursor-not-allowed disabled:opacity-40"
      >
        {running ? (
          <LoaderCircle
            size={14}
            strokeWidth={2.25}
            className="motion-safe:animate-spin"
            aria-hidden
          />
        ) : (
          <Play size={14} strokeWidth={2.25} aria-hidden />
        )}
        {running
          ? `Running${progress && progress.total > 1 ? ` ${progress.done} of ${progress.total}` : '…'}`
          : 'Run smoke tests'}
      </button>
    </div>
  );
}
