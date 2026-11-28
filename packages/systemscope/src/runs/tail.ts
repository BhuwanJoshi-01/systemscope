import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** Events other processes write that an open map should follow. */
const FOLLOWED = new Set(['run.started', 'step.finished', 'run.finished']);
/** The most read from one file per look, so a huge file never stalls the runner. */
const MAX_READ_BYTES = 1024 * 1024;

export interface TailedEvent {
  type: string;
  data: unknown;
}

export interface EventTailOptions {
  /** The `events/` folder of the runner's data folder. */
  dir: string;
  /** This process: its own file is skipped, since its events are already live. */
  pid?: number;
  onEvent: (event: TailedEvent) => void;
  /** How often to look for new lines. */
  intervalMs?: number;
}

/** A file named `<day>.<pid>.jsonl`, and the pid that writes it. */
const PID_OF = /^\d{4}-\d{2}-\d{2}\.(\d+)\.jsonl$/;

/**
 * Follows the event logs other processes write (`systemscope test` in a terminal, an agent, a
 * second runner), so runs they start show up live in an open map. Files are followed from
 * their end as they were when the tail started; files that appear later, from their start.
 */
export class EventTail {
  readonly #o: Required<Omit<EventTailOptions, 'pid'>> & { pid: number };
  /** Bytes read so far, and an unfinished last line, per file. */
  readonly #files = new Map<string, { offset: number; rest: string }>();
  #timer: NodeJS.Timeout | undefined;
  #busy = false;

  constructor(options: EventTailOptions) {
    this.#o = { intervalMs: 400, pid: process.pid, ...options };
  }

  /** Notes where every existing file ends, then starts looking for new lines. */
  async start(): Promise<void> {
    for (const name of await this.#names()) {
      const size = await stat(join(this.#o.dir, name))
        .then((s) => s.size)
        .catch(() => 0);
      this.#files.set(name, { offset: size, rest: '' });
    }
    this.#timer = setInterval(() => void this.poll(), this.#o.intervalMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** Reads what was appended since the last look. Public so tests need not wait. */
  async poll(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      for (const name of await this.#names()) await this.#read(name);
    } finally {
      this.#busy = false;
    }
  }

  async #names(): Promise<string[]> {
    const names = await readdir(this.#o.dir).catch(() => [] as string[]);
    return names.filter((name) => {
      const pid = PID_OF.exec(name)?.[1];
      return pid !== undefined && Number(pid) !== this.#o.pid;
    });
  }

  async #read(name: string): Promise<void> {
    const state = this.#files.get(name) ?? { offset: 0, rest: '' };
    this.#files.set(name, state);
    const handle = await open(join(this.#o.dir, name), 'r').catch(() => undefined);
    if (!handle) return;
    let text: string;
    try {
      const { size } = await handle.stat();
      // A file that shrank was replaced; start it again.
      if (size < state.offset) {
        state.offset = 0;
        state.rest = '';
      }
      const length = Math.min(size - state.offset, MAX_READ_BYTES);
      if (length <= 0) return;
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, state.offset);
      state.offset += bytesRead;
      text = state.rest + buffer.subarray(0, bytesRead).toString('utf8');
    } finally {
      await handle.close();
    }
    const lines = text.split('\n');
    state.rest = lines.pop() ?? '';
    for (const line of lines) {
      const event = parse(line);
      if (event) this.#o.onEvent(event);
    }
  }
}

/** One logged line, when it is an event an open map follows. */
function parse(line: string): TailedEvent | undefined {
  if (!line.trim()) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (value === null || typeof value !== 'object') return undefined;
  const { type, data } = value as { type?: unknown; data?: unknown };
  if (typeof type !== 'string' || !FOLLOWED.has(type)) return undefined;
  if (data === null || typeof data !== 'object') return undefined;
  return { type, data };
}
