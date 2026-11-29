import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LayoutSchema, type MapPositions } from '@systemscope/spec';
import type { Hono } from 'hono';
import { writeFileAtomic } from '../edit/write.ts';
import { NotOwnError, READ_OWN } from '../files/own.ts';
import type { Workspace } from './workspace.ts';

/** Where the map's hand-placed positions are kept, next to the manifest. */
export const LAYOUT_FILE = 'systemscope.layout.json';

/**
 * Where people put the parts of the map: `GET /api/layout` reads `systemscope.layout.json`, and
 * `PUT /api/layout` writes it, safely, keeping only parts the manifest still has. Positions are
 * not part of the architecture, so they are saved as they change, without a diff.
 */
export function registerLayoutRoutes(app: Hono, workspace: Workspace): void {
  const file = () => join(dirname(workspace.manifestPath), LAYOUT_FILE);

  app.get('/api/layout', async (c) => {
    // A link in its place is not followed: the map lays itself out instead.
    const text = await readFile(file(), { encoding: 'utf8', flag: READ_OWN }).catch(
      () => undefined,
    );
    let nodes: MapPositions = {};
    try {
      const parsed = LayoutSchema.safeParse(text === undefined ? { nodes: {} } : JSON.parse(text));
      if (parsed.success) nodes = parsed.data.nodes;
    } catch {
      // A file someone broke by hand: the map lays itself out again.
    }
    return c.json({ nodes });
  });

  app.put('/api/layout', async (c) => {
    const body = LayoutSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!body.success) {
      const issue = body.error.issues[0];
      return c.json(
        { error: `The layout is not valid: ${issue?.path.join('.') || 'body'}: ${issue?.message}` },
        400,
      );
    }
    const known = workspace.current?.manifest?.nodes ?? {};
    const nodes = Object.fromEntries(
      Object.entries(body.data.nodes)
        .filter(([id]) => Object.hasOwn(known, id))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([id, at]) => [id, { x: Math.round(at.x), y: Math.round(at.y) }]),
    );
    try {
      await writeFileAtomic(file(), `${JSON.stringify({ version: 1, nodes }, null, 2)}\n`, {
        links: 'refuse',
      });
    } catch (error) {
      if (error instanceof NotOwnError) return c.json({ error: error.message }, 409);
      throw error;
    }
    return c.json({ nodes });
  });
}
