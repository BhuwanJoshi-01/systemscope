import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Redactor } from '../secrets/redact.ts';
import { ulidTime } from './ulid.ts';

/** One vocabulary for every kind of run, everywhere. */
export type RunStatus =
  | 'queued'
  | 'running'
  | 'passed'
  | 'failed'
  | 'error'
  | 'cancelled'
  | 'skipped'
  | 'blocked';

export type RunKind = 'request' | 'probe' | 'test' | 'flow' | 'load';

export interface StoredRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[]>;
  body?: string;
}

export interface StoredResponse {
  status: number;
  statusText: string;
  headers: Record<string, string | string[]>;
  body?: string;
  /** Size of the whole body in bytes; `body` keeps at most 64 KB of it. */
  size: number;
  bodyTruncated: boolean;
  timings: Record<string, number | boolean>;
  redirects?: { status: number; url: string }[];
}

export interface StepRecord {
  id: string;
  label: string;
  status: RunStatus;
  request?: StoredRequest;
  response?: StoredResponse;
  extracted?: Record<string, unknown>;
  error?: string;
}

export interface RunRecord {
  id: string;
  kind: RunKind;
  status: RunStatus;
  env: string;
  label: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  steps: StepRecord[];
  error?: string;
}

export type RunSummary = Omit<RunRecord, 'steps'> & { steps: number };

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
export function redactRun<T extends RunRecord>(run: T, redactor: Redactor): T {
  const steps = run.steps.map((step) => {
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
    if (step.extracted) out.extracted = redactor.value(step.extracted);
    if (step.error) out.error = redactor.string(step.error);
    return out;
  });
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
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, '.gitignore'), '# SystemScope run data: never commit it.\n*\n');
}

/** Stored runs: `runs/<day>/<id>.json`, redacted before they are written. */
export class RunStore {
  readonly #dir: string;
  readonly #redactor: Redactor;

  constructor(dataDir: string, redactor: Redactor) {
    this.#dir = join(dataDir, 'runs');
    this.#redactor = redactor;
  }

  /** Writes a run, redacted, replacing any earlier version of it. Returns the file path. */
  async save(run: RunRecord): Promise<string> {
    const folder = join(this.#dir, day(run.startedAt));
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, `${run.id}.json`);
    const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(temp, `${JSON.stringify(redactRun(run, this.#redactor), null, 2)}\n`, {
      mode: 0o600,
    });
    await rename(temp, file);
    return file;
  }

  async get(id: string): Promise<RunRecord | undefined> {
    const time = ulidTime(id);
    if (time === undefined) return undefined;
    try {
      const text = await readFile(
        join(this.#dir, new Date(time).toISOString().slice(0, 10), `${id}.json`),
        'utf8',
      );
      return JSON.parse(text) as RunRecord;
    } catch {
      return undefined;
    }
  }

  /** The newest runs first, without their steps. */
  async list(limit = 50): Promise<RunSummary[]> {
    const days = (await readdir(this.#dir).catch(() => [] as string[])).sort().reverse();
    const out: RunSummary[] = [];
    for (const folder of days) {
      const files = (await readdir(join(this.#dir, folder)))
        .filter((name) => name.endsWith('.json'))
        .sort()
        .reverse();
      for (const name of files) {
        if (out.length >= limit) return out;
        try {
          const run = JSON.parse(
            await readFile(join(this.#dir, folder, name), 'utf8'),
          ) as RunRecord;
          out.push({ ...run, steps: run.steps.length });
        } catch {
          // A damaged file is skipped rather than hiding every other run.
        }
      }
    }
    return out;
  }

  /** Removes stored runs older than the given number of days. Returns how many days were removed. */
  async prune(keepDays: number, now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - keepDays * 86_400_000).toISOString().slice(0, 10);
    let removed = 0;
    for (const folder of await readdir(this.#dir).catch(() => [] as string[])) {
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
  readonly #dir: string;
  readonly #redactor: Redactor;
  readonly #pid: number;

  constructor(dataDir: string, redactor: Redactor, pid: number = process.pid) {
    this.#dir = join(dataDir, 'events');
    this.#redactor = redactor;
    this.#pid = pid;
  }

  async append(event: LoggedEvent): Promise<void> {
    await mkdir(this.#dir, { recursive: true, mode: 0o700 });
    const line = JSON.stringify(this.#redactor.value(event));
    await appendFile(join(this.#dir, `${day(event.at)}.${this.#pid}.jsonl`), `${line}\n`, {
      mode: 0o600,
    });
  }
}
