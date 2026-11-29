import type { LiveHop, LiveHopsEvent } from '@systemscope/spec';

export interface FeedOptions {
  /** How often hops go out while they arrive. */
  intervalMs?: number;
  /** Hops sent one by one in each batch; past that, they are counted per pair of parts. */
  max?: number;
}

/**
 * Batches calls seen live for the page: at most four times a second, and only while calls
 * arrive. A busy system cannot flood the page: past the first 200 calls of a batch, the rest are
 * counted per pair of parts instead of sent one by one.
 */
export class LiveFeed {
  readonly #publish: (event: LiveHopsEvent) => void;
  readonly #interval: number;
  readonly #max: number;
  #hops: LiveHop[] = [];
  #timer: NodeJS.Timeout | undefined;

  constructor(publish: (event: LiveHopsEvent) => void, options: FeedOptions = {}) {
    this.#publish = publish;
    this.#interval = options.intervalMs ?? 250;
    this.#max = options.max ?? 200;
  }

  push(hop: LiveHop): void {
    this.#hops.push(hop);
    if (this.#timer) return;
    this.#timer = setTimeout(() => this.flush(), this.#interval);
    // A quiet feed never keeps the runner from exiting.
    this.#timer.unref?.();
  }

  /** Sends what is waiting now. */
  flush(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.#hops.length === 0) return;
    const hops = this.#hops.slice(0, this.#max);
    const rest = this.#hops.slice(this.#max);
    this.#hops = [];
    if (rest.length === 0) {
      this.#publish({ hops });
      return;
    }
    const counted = new Map<string, NonNullable<LiveHopsEvent['more']>[number]>();
    for (const hop of rest) {
      const key = JSON.stringify([hop.from, hop.to, hop.edge ?? '']);
      const entry = counted.get(key) ?? {
        from: hop.from,
        to: hop.to,
        ...(hop.edge ? { edge: hop.edge } : {}),
        count: 0,
        errors: 0,
      };
      entry.count++;
      if (hop.error) entry.errors++;
      counted.set(key, entry);
    }
    this.#publish({ hops, more: [...counted.values()] });
  }

  close(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#hops = [];
  }
}
