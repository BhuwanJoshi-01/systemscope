import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LayoutSchema, type MapPositions } from '@systemscope/spec';
import { READ_OWN } from '../files/own.ts';

/** Where the map's hand-placed positions are kept, next to the manifest. */
export const LAYOUT_FILE = 'systemscope.layout.json';

/** The layout file that belongs to a manifest. */
export function layoutFileOf(manifestPath: string): string {
  return join(dirname(manifestPath), LAYOUT_FILE);
}

/**
 * Hand-placed positions, by node id. A missing or broken file reads as none, and so does a link
 * in its place, which is not followed: the map then lays itself out.
 */
export async function readLayout(file: string): Promise<MapPositions> {
  const text = await readFile(file, { encoding: 'utf8', flag: READ_OWN }).catch(() => undefined);
  if (text === undefined) return {};
  try {
    const parsed = LayoutSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.nodes : {};
  } catch {
    // A file someone broke by hand.
    return {};
  }
}
