/** One event sent to the UI over Server-Sent Events. */
export interface RunnerEvent {
  /** Increases by one for every event; clients resume with Last-Event-ID. */
  id: number;
  type: string;
  data: unknown;
  /** Milliseconds since the epoch. */
  time: number;
}

type Listener = (event: RunnerEvent) => void;

/**
 * Fans events out to every connected UI and keeps the last `capacity` events,
 * so a client that reconnects can catch up on what it missed.
 */
export class EventHub {
  private readonly buffer: RunnerEvent[] = [];
  private readonly listeners = new Set<Listener>();
  private nextId = 1;
  private readonly capacity: number;

  constructor(capacity = 1000) {
    this.capacity = capacity;
  }

  /** The id of the newest event, or 0 when nothing was published yet. */
  get lastId(): number {
    return this.nextId - 1;
  }

  get subscribers(): number {
    return this.listeners.size;
  }

  publish(type: string, data: unknown): RunnerEvent {
    const event: RunnerEvent = { id: this.nextId++, type, data, time: Date.now() };
    this.buffer.push(event);
    if (this.buffer.length > this.capacity) this.buffer.shift();
    for (const listener of this.listeners) listener(event);
    return event;
  }

  /** Buffered events newer than `lastId`. */
  since(lastId: number): RunnerEvent[] {
    return this.buffer.filter((event) => event.id > lastId);
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

/** When a client falls this far behind, low-priority live events are dropped first. */
export const QUEUE_SOFT_LIMIT = 1000;
/** Beyond this the connection is closed; the client reconnects and catches up. */
export const QUEUE_HARD_LIMIT = 5000;

/** Adds an event to a client's queue, dropping live-traffic events first when it is behind. */
export function enqueue(queue: RunnerEvent[], event: RunnerEvent): 'ok' | 'overflow' {
  queue.push(event);
  if (queue.length > QUEUE_SOFT_LIMIT) {
    const index = queue.findIndex((e) => e.type.startsWith('live.'));
    if (index !== -1) queue.splice(index, 1);
  }
  return queue.length > QUEUE_HARD_LIMIT ? 'overflow' : 'ok';
}
