import {
  type MapPositions,
  SNAPSHOT_ELEMENT_ID,
  SNAPSHOT_FORMAT,
  type Snapshot,
  SnapshotSchema,
  type WorkspacePayload,
} from '@systemscope/spec';

/** A page's snapshot, or why it could not be read. */
export type SnapshotReading = { ok: true; snapshot: Snapshot } | { ok: false; problem: string };

/** The map a page holds could not be read. */
export class SnapshotError extends Error {
  constructor(problem: string) {
    super(problem);
    this.name = 'SnapshotError';
  }
}

/**
 * Reads the text of a page's snapshot: JSON, checked against the snapshot schema as the runner
 * checks a manifest. Nothing in it is ever run.
 */
export function readSnapshot(text: string): SnapshotReading {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'It is not valid JSON.' };
  }
  const format = (raw as { format?: unknown } | null)?.format;
  if (typeof format === 'number' && format > SNAPSHOT_FORMAT) {
    return {
      ok: false,
      problem: `It was written by a newer SystemScope, in format ${format}; this page reads format ${SNAPSHOT_FORMAT}.`,
    };
  }
  const parsed = SnapshotSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return { ok: false, problem: `${where}${issue?.message ?? 'It is not a snapshot.'}` };
  }
  return { ok: true, snapshot: parsed.data };
}

let read: SnapshotReading | undefined;

/** The snapshot this page holds, read once; undefined when it holds none. */
export function pageSnapshot(): SnapshotReading | undefined {
  if (typeof document === 'undefined') return undefined;
  const element = document.getElementById(SNAPSHOT_ELEMENT_ID);
  if (!element) return undefined;
  read ??= readSnapshot(element.textContent ?? '');
  return read;
}

/** A snapshot, shaped like the workspace a runner serves. */
export function snapshotWorkspace(snapshot: Snapshot): WorkspacePayload {
  return {
    path: snapshot.files[0] ?? 'systemscope.yaml',
    projectRoot: '',
    files: snapshot.files,
    version: snapshot.version,
    manifest: snapshot.manifest,
    stale: false,
    diagnostics: [],
  };
}

/** The page's snapshot as a workspace, for the workspace query. */
export async function loadSnapshotWorkspace(): Promise<WorkspacePayload> {
  const reading = pageSnapshot();
  if (!reading) throw new SnapshotError('This page holds no map.');
  if (!reading.ok) throw new SnapshotError(reading.problem);
  return snapshotWorkspace(reading.snapshot);
}

/** Where the snapshot's parts were placed. */
export async function loadSnapshotLayout(): Promise<{ nodes: MapPositions }> {
  const reading = pageSnapshot();
  return { nodes: reading?.ok ? (reading.snapshot.layout ?? {}) : {} };
}
