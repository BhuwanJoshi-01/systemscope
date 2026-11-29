import { dirname, relative, sep } from 'node:path';
import type { DriftPayload } from '@systemscope/spec';
import type { Hono } from 'hono';
import { BaselineError } from '../drift/baseline.ts';
import { openDrift } from '../drift/open.ts';
import { ScanTimeoutError, scanInWorker } from '../scan/run.ts';
import type { Workspace } from './workspace.ts';

/** How long a scan stays good: code is not watched, so the UI asks for a fresh one when told to. */
const FRESH_MS = 30_000;

/**
 * `GET /api/drift`: scans the project and compares it with the map, as `systemscope check` does,
 * ignore patterns and baseline included. Read-only: no call is made and no secret is read.
 * `?fresh=1` scans again even if the last scan is recent.
 */
export function registerDriftRoutes(app: Hono, workspace: Workspace): void {
  let last: { at: number; payload: DriftPayload } | undefined;
  let running: Promise<DriftPayload> | undefined;
  const compute = async (): Promise<DriftPayload> => {
    const loaded = workspace.lastGood;
    if (!loaded?.manifest || !loaded.graph) throw new Error('No valid manifest is loaded.');
    // In a thread of its own: the runner keeps answering while it looks through the code.
    const scan = await scanInWorker(loaded.projectRoot);
    const drift = await openDrift(
      { ...loaded, manifest: loaded.manifest, graph: loaded.graph },
      scan,
    );
    return {
      version: loaded.version,
      items: drift.open,
      manifestDir: relative(loaded.projectRoot, dirname(loaded.path)).split(sep).join('/'),
      baselined: drift.baselined,
      ignored: drift.ignored,
      compared: { nodes: drift.report.nodes, routes: drift.report.routes },
    };
  };
  app.get('/api/drift', async (c) => {
    if (!workspace.lastGood?.manifest) {
      return c.json(
        { error: 'The manifest has problems: fix them before comparing it with the code.' },
        409,
      );
    }
    const fresh = c.req.query('fresh') === '1';
    const version = workspace.lastGood.version;
    if (!fresh && last && last.payload.version === version && Date.now() - last.at < FRESH_MS) {
      return c.json(last.payload);
    }
    // One scan at a time: requests that arrive meanwhile share it.
    running ??= compute().finally(() => {
      running = undefined;
    });
    let payload: DriftPayload;
    try {
      payload = await running;
    } catch (error) {
      // A baseline that cannot be used is the manifest's problem to fix, not the runner's.
      if (error instanceof BaselineError) return c.json({ error: error.message }, 409);
      if (error instanceof ScanTimeoutError) return c.json({ error: error.message }, 503);
      throw error;
    }
    last = { at: Date.now(), payload };
    return c.json(payload);
  });
}
