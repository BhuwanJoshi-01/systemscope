import type { WorkspacePayload } from '@systemscope/spec';
import { TriangleAlert } from 'lucide-react';
import { useRoute } from '../router.ts';
import { errorsIn, locationOf } from '../ui/diagnostics.ts';
import { ProblemList } from '../ui/ProblemList.tsx';
import { plural } from '../ui/words.ts';

/** Shown while the manifest on disk has errors and the app shows the last version that loaded. */
export function ProblemsBanner({ workspace }: { workspace: WorkspacePayload }) {
  const navigate = useRoute((s) => s.navigate);
  const errors = errorsIn(workspace.diagnostics);
  const first = errors[0];
  if (!workspace.stale || !first) return null;
  const where = locationOf(first, workspace.path);
  return (
    <div role="alert" className="flex items-start gap-3 border-b border-line bg-err/10 px-4 py-2.5">
      <TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-err" />
      <div className="min-w-0 flex-1">
        <p className="m-0">
          <span className="font-semibold">The manifest has {plural(errors.length, 'error')}.</span>{' '}
          <span className="text-text-2">
            You are seeing the last version that loaded. Fix the file and save; this page updates by
            itself.
          </span>
        </p>
        <p className="m-0 mt-0.5 truncate text-text-2">
          {where && <code className="mr-2 text-text">{where}</code>}
          {first.message}
        </p>
      </div>
      <button
        type="button"
        onClick={() => navigate('/settings')}
        className="shrink-0 rounded-md border border-line px-2.5 py-1 text-text-2 hover:border-line-strong hover:text-text"
      >
        See all problems
      </button>
    </div>
  );
}

/** Shown in place of every page while the manifest has never loaded. */
export function BrokenManifest({ workspace }: { workspace: WorkspacePayload }) {
  const errors = errorsIn(workspace.diagnostics);
  return (
    <div className="h-full overflow-auto px-6 py-5">
      <h1 className="m-0 text-[15px] font-semibold">The manifest could not be loaded</h1>
      <p className="mb-4 mt-1 max-w-[64ch] text-text-2">
        {errors.length > 0
          ? `Fix the ${plural(errors.length, 'error')} below and save the file. `
          : ''}
        This page reloads by itself. <code className="text-text">systemscope validate</code> prints
        the same list in your terminal.
      </p>
      <ProblemList diagnostics={errors} manifestPath={workspace.path} />
    </div>
  );
}
