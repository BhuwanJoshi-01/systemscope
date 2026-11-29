import { randomBytes } from 'node:crypto';
import { appendFile, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { RunRecord, RunSummary, StepRecord } from '@systemscope/spec';
import { APPEND_OWN, isOwnFolder, ownFolders, READ_OWN, WRITE_OWN } from '../files/own.ts';
import type { Redactor } from '../secrets/redact.ts';
import { ulidTime } from './ulid.ts';

export type {
  RunKind,
  RunRecord,
  RunStatus,
  RunSummary,
  StepRecord,
  StoredRequest,
  StoredResponse,
} from '@systemscope/spec';

/** Bodies are kept up to this size in stored runs; the rest is noted, not saved. */
export const BODY_PREVIEW_BYTES = 64 * 1024;

/** Text for storing a body: valid UTF-8 up to the preview size, or a note for binary data. */
export function bodyPreview(body: Uint8Array): { text: string; truncated: boolean } {
  const slice = body.subarray(0, BODY_PREVIEW_BYTES);
  const truncated = body.length > BODY_PREVIEW_BYTES;
  if (slice.includes(0)) return { text: `[binary, ${body.length} bytes]`, truncated: false };
  // A cut can split a character; the decoder replaces the broken tail instead of failing.
  return { text: new TextDecoder('utf-8').decode(slice), truncated };
}

function redactBody(body: string | undefined, redactor: Redactor): string | undefined {
  if (body === undefined) return undefined;
  try {
    return JSON.stringify(redactor.value(JSON.parse(body)));
  } catch {
    return redactor.string(body);
  }
}

/**
 * A copy of a run that is safe to store, stream or show: URLs, headers, bodies (field by field
 * when they are JSON), extracted values and error messages all pass through the redactor.
 */
/** A step as it may be shown or kept: secrets hidden in its call, answer, checks and errors. */
export function redactStep(step: StepRecord, redactor: Redactor): StepRecord {
  const out: StepRecord = { ...step };
  if (step.request) {
    const body = redactBody(step.request.body, redactor);
    out.request = {
      method: step.request.method,
      url: redactor.url(step.request.url),
      headers: redactor.headers(step.request.headers),
      ...(body !== undefined ? { body } : {}),
    };
  }
  if (step.response) {
    const body = redactBody(step.response.body, redactor);
    const { body: _raw, ...rest } = step.response;
    out.response = {
      ...rest,
      headers: redactor.headers(step.response.headers),
      ...(body !== undefined ? { body } : {}),
      ...(step.response.redirects
        ? {
            redirects: step.response.redirects.map((hop) => ({
              ...hop,
              url: redactor.url(hop.url),
            })),
          }
        : {}),
    };
  }
  // Checks can quote what an answer held, such as a token a server echoed.
  if (step.checks) {
    out.checks = step.checks.map((check) => ({
      what: redactor.string(check.what),
      ok: check.ok,
      problems: check.problems.map((problem) => redactor.string(problem)),
    }));
  }
  if (step.probe?.detail !== undefined) {
    out.probe = { ...step.probe, detail: redactor.string(step.probe.detail) };
  }
  if (step.extracted) out.extracted = redactor.value(step.extracted);
  if (step.error) out.error = redactor.string(step.error);
  return out;
}

export function redactRun<T extends RunRecord>(run: T, redactor: Redactor): T {
  const steps = run.steps.map((step) => redactStep(step, redactor));
  return {
    ...run,
    label: redactor.string(run.label),
    steps,
    ...(run.error ? { error: redactor.string(run.error) } : {}),
  };
}

const day = (iso: string) => iso.slice(0, 10);

/**
 * Makes the runner's data folder, `.systemscope/` next to the manifest. It holds its own
 * `.gitignore` of `*`, so nothing in it is ever committed, whatever the project ignores.
 */
export async function ensureDataDir(dir: string): Promise<void> {
  // A real folder, never a link a repository shipped in its place (see files/own.ts).
  await ownFolders(dir);
  await writeFile(join(dir, '.gitignore'), '# SystemScope run data: never commit it.\n*\n', {
    flag: WRITE_OWN,
    mode: 0o644,
  });
}

/** Far bigger than any run, whose bodies are cut to 64 KB: a file this big is not one. */
export const MAX_RUN_FILE_BYTES = 8 * 1024 * 1024;

/** Stored runs: `runs/<day>/<id>.json`, redacted before they are written. */
export class RunStore {
  readonly #dataDir: string;
  readonly #dir: string;
  readonly #redactor: Redactor;

  constructor(dataDir: string, redactor: Redactor) {
    this.#dataDir = dataDir;
    this.#dir = join(dataDir, 'runs');
    this.#redactor = redactor;
  }

  /** Writes a run, redacted, replacing any earlier version of it. Returns the file path. */
  async save(run: RunRecord): Promise<string> {
    const folder = await ownFolders(this.#dataDir, 'runs', day(run.startedAt));
    const file = join(folder, `${run.id}.json`);
    const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temp, `${JSON.stringify(redactRun(run, this.#redactor), null, 2)}\n`, {
      mode: 0o600,
    });
    await rename(temp, file);
    return file;
  }

  /** A stored run: never read through a link, and never one too big to be a run. */
  async #read(folder: string, name: string): Promise<RunRecord | undefined> {
    const path = join(this.#dir, folder, name);
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile() || info.size > MAX_RUN_FILE_BYTES) return undefined;
    try {
      return JSON.parse(await readFile(path, { encoding: 'utf8', flag: READ_OWN })) as RunRecord;
    } catch {
      return undefined;
    }
  }

  async get(id: string): Promise<RunRecord | undefined> {
    const time = ulidTime(id);
    if (time === undefined || !(await isOwnFolder(this.#dir))) return undefined;
    const folder = new Date(time).toISOString().slice(0, 10);
    if (!(await isOwnFolder(join(this.#dir, folder)))) return undefined;
    return this.#read(folder, `${id}.json`);
  }

  /** The newest runs first, without their steps. */
  async list(limit = 50): Promise<RunSummary[]> {
    // Runs live only in real folders: a link a repository put here is not followed.
    if (!(await isOwnFolder(this.#dir))) return [];
    const days = (await readdir(this.#dir)).sort().reverse();
    const out: RunSummary[] = [];
    for (const folder of days) {
      if (!(await isOwnFolder(join(this.#dir, folder)))) continue;
      const files = (await readdir(join(this.#dir, folder)))
        .filter((name) => name.endsWith('.json'))
        .sort()
        .reverse();
      for (const name of files) {
        if (out.length >= limit) return out;
        // A damaged file is skipped rather than hiding every other run.
        const run = await this.#read(folder, name);
        if (run && Array.isArray(run.steps)) out.push({ ...run, steps: run.steps.length });
      }
    }
    return out;
  }

  /** Removes stored runs older than the given number of days. Returns how many days were removed. */
  async prune(keepDays: number, now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - keepDays * 86_400_000).toISOString().slice(0, 10);
    let removed = 0;
    // Only ever inside SystemScope's own runs folder, and only its own day folders.
    if (!(await isOwnFolder(this.#dir))) return 0;
    for (const folder of await readdir(this.#dir)) {
      if (!(await isOwnFolder(join(this.#dir, folder)))) continue;
      if (/^\d{4}-\d{2}-\d{2}$/.test(folder) && folder < cutoff) {
        await rm(join(this.#dir, folder), { recursive: true, force: true });
        removed += 1;
      }
    }
    return removed;
  }
}

export interface LoggedEvent {
  type: string;
  at: string;
  data: unknown;
}

/**
 * The append-only event log, one JSON line per event in `events/<day>.<pid>.jsonl`. Other
 * runners tail these files, so runs started from the CLI or CI show up live in an open UI.
 */
export class EventLog {
  readonly #dataDir: string;
  readonly #redactor: Redactor;
  readonly #pid: number;
  #warned = false;

  constructor(dataDir: string, redactor: Redactor, pid: number = process.pid) {
    this.#dataDir = dataDir;
    this.#redactor = redactor;
    this.#pid = pid;
  }

  /**
   * Adds an event. Never throws: callers fire and forget, and an event that cannot be written
   * must not stop a run. A data folder that is gone (the demo cleans up its copy as it stops) is
   * nothing to write to; any other failure is said once.
   */
  async append(event: LoggedEvent): Promise<void> {
    try {
      const folder = await ownFolders(this.#dataDir, 'events');
      const line = JSON.stringify(this.#redactor.value(event));
      // Today's log has a name anyone can guess: never added to through a link.
      await appendFile(join(folder, `${day(event.at)}.${this.#pid}.jsonl`), `${line}\n`, {
        flag: APPEND_OWN,
        mode: 0o600,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || this.#warned) return;
      this.#warned = true;
      console.warn(
        `SystemScope cannot write its event log in ${this.#dataDir}: ${(error as Error).message} Runs still finish, but windows that did not start them will not see them live.`,
      );
    }
  }
}
