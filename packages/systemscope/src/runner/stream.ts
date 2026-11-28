import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import { VERSION } from '../version.ts';
import { type EventHub, enqueue, type RunnerEvent } from './events.ts';

export const PING_INTERVAL_MS = 15_000;

/**
 * GET /api/stream: a Server-Sent Events stream of runner events. Sends
 * `hello`, then anything newer than Last-Event-ID, then live events, with a
 * ping every 15 seconds so proxies keep the connection open.
 */
export function eventStream(c: Context, hub: EventHub, hello: Record<string, unknown>) {
  return streamSSE(c, async (stream) => {
    const lastId = Number(c.req.header('last-event-id') ?? c.req.query('lastEventId') ?? 0) || 0;
    const queue: RunnerEvent[] = [];
    let wake: (() => void) | undefined;
    let closed = false;

    const write = (event: RunnerEvent) =>
      stream.writeSSE({
        id: String(event.id),
        event: event.type,
        data: JSON.stringify(event.data),
      });

    const unsubscribe = hub.subscribe((event) => {
      if (enqueue(queue, event) === 'overflow') closed = true;
      wake?.();
    });
    const ping = setInterval(() => {
      void stream.writeSSE({ event: 'ping', data: '' });
    }, PING_INTERVAL_MS);
    stream.onAbort(() => {
      closed = true;
      wake?.();
    });

    try {
      await stream.writeSSE({
        event: 'hello',
        data: JSON.stringify({ version: VERSION, lastEventId: hub.lastId, ...hello }),
      });
      for (const event of hub.since(lastId)) await write(event);
      while (!closed) {
        while (queue.length && !closed) await write(queue.shift() as RunnerEvent);
        if (closed) break;
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    } finally {
      clearInterval(ping);
      unsubscribe();
    }
  });
}
