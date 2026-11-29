import { dirname, join, relative } from 'node:path';
import {
  type EditConflict,
  EditError,
  type EditOp,
  type EditPreview,
  EditRequestSchema,
  type EditSaved,
} from '@systemscope/spec';
import type { Context, Hono } from 'hono';
import { type EditPlan, planEdits } from '../edit/plan.ts';
import { conflictsBetween } from '../edit/rebase.ts';
import { ChangedOnDiskError, writePlan } from '../edit/write.ts';
import type { Workspace } from './workspace.ts';

/**
 * Editing the manifest from the browser: `POST /api/manifest/preview` says what a save would
 * change, file by file, and `PUT /api/manifest` writes it. Both take the version the edits were
 * made against. When the files changed since, edits to paths nobody else changed are replayed on
 * the newer version; edits to the same paths are a conflict (409) that the page resolves.
 */
export function registerEditRoutes(app: Hono, workspace: Workspace): void {
  // One save at a time: a second waits for the first, then plans against what it wrote.
  let queue: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(task: () => Promise<T>): Promise<T> => {
    const run = queue.then(task, task);
    queue = run.catch(() => undefined);
    return run;
  };
  const shown = (path: string) => relative(dirname(workspace.manifestPath), path) || path;

  const conflict = (
    c: Context,
    error: string,
    version: string,
    conflicts: EditConflict['conflicts'],
  ) => c.json({ error, version, conflicts } satisfies EditConflict, 409);

  /** Plans a request against the manifest as it is now, or answers why it cannot be. */
  const prepare = async (c: Context): Promise<EditPlan | Response> => {
    const body = EditRequestSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) {
      const issue = body.error.issues[0];
      return c.json(
        {
          error: `The edit request is not valid: ${issue?.path.join('.') || 'body'}: ${issue?.message}`,
        },
        400,
      );
    }
    const current = workspace.current;
    if (!current?.manifest) {
      return c.json(
        { error: 'The manifest on disk has problems. Fix them before editing in the browser.' },
        409,
      );
    }
    const { baseVersion } = body.data;
    const edits = body.data.edits as EditOp[];
    if (baseVersion !== current.version) {
      const base = workspace.manifestAt(baseVersion);
      const conflicts = base
        ? conflictsBetween(base, current.manifest, edits)
        : edits.map((edit) => edit.path);
      if (conflicts.length > 0) {
        return conflict(
          c,
          'The manifest changed since these edits began.',
          current.version,
          conflicts,
        );
      }
    }
    try {
      const plan = await planEdits(current.path, edits);
      // The files moved on after the runner last read them: compare again once it has caught up.
      if (plan.base !== current.version) {
        await workspace.load('external');
        return conflict(
          c,
          'The manifest just changed on disk. Try again.',
          workspace.current?.version ?? plan.base,
          [],
        );
      }
      return plan;
    } catch (error) {
      if (error instanceof EditError)
        return c.json({ error: error.message, path: error.path }, 400);
      return c.json({ error: (error as Error).message }, 400);
    }
  };

  app.post('/api/manifest/preview', async (c) => {
    const plan = await prepare(c);
    if (plan instanceof Response) return plan;
    const preview: EditPreview = {
      base: plan.base,
      files: plan.files.map((file) => ({
        file: shown(file.path),
        before: file.before,
        after: file.after,
      })),
      problems: plan.problems,
    };
    return c.json(preview);
  });

  app.put('/api/manifest', (c) =>
    oneAtATime(async () => {
      const plan = await prepare(c);
      if (plan instanceof Response) return plan;
      if (plan.problems.length > 0) {
        return c.json(
          { error: 'The edits would leave the manifest with errors.', problems: plan.problems },
          400,
        );
      }
      const files = plan.files.map((file) => shown(file.path));
      if (files.length > 0) {
        try {
          await writePlan(plan, {
            manifestPath: workspace.manifestPath,
            backupDir: join(dirname(workspace.manifestPath), '.systemscope', 'backups'),
          });
        } catch (error) {
          if (!(error instanceof ChangedOnDiskError)) throw error;
          await workspace.load('external');
          return conflict(c, error.message, workspace.current?.version ?? plan.base, []);
        }
      }
      const saved: EditSaved = { version: (await workspace.load('save')).version, files };
      return c.json(saved);
    }),
  );
}
