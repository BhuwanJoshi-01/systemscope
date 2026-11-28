import { describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { EventHub, enqueue, QUEUE_SOFT_LIMIT, type RunnerEvent } from '../src/runner/events.ts';
import { createSessions } from '../src/runner/session.ts';

describe('EventHub', () => {
  it('numbers events and replays what a client missed', () => {
    const hub = new EventHub(3);
    for (const n of [1, 2, 3, 4]) hub.publish('run.started', { n });
    expect(hub.lastId).toBe(4);
    expect(hub.since(0).map((e) => e.id)).toEqual([2, 3, 4]); // capacity 3
    expect(hub.since(3).map((e) => e.id)).toEqual([4]);
  });

  it('delivers to subscribers until they unsubscribe', () => {
    const hub = new EventHub();
    const seen: number[] = [];
    const stop = hub.subscribe((e) => seen.push(e.id));
    hub.publish('a', 1);
    stop();
    hub.publish('b', 2);
    expect(seen).toEqual([1]);
    expect(hub.subscribers).toBe(0);
  });
});

describe('enqueue', () => {
  const event = (id: number, type: string): RunnerEvent => ({ id, type, data: null, time: 0 });

  it('drops live-traffic events first when a client falls behind', () => {
    const queue: RunnerEvent[] = [event(0, 'live.hops')];
    for (let i = 1; i <= QUEUE_SOFT_LIMIT; i++) enqueue(queue, event(i, 'run.step'));
    expect(queue.some((e) => e.type === 'live.hops')).toBe(false);
    expect(queue).toHaveLength(QUEUE_SOFT_LIMIT);
  });
});

describe('GET /api/stream', () => {
  const PORT = 7357;
  const BASE = `http://127.0.0.1:${PORT}`;

  async function connect(hub: EventHub, headers: Record<string, string> = {}) {
    const sessions = createSessions(PORT, 't');
    const app = createApp({ port: PORT, manifestPath: '/p/systemscope.yaml', sessions, hub });
    const login = await app.request(`${BASE}/?token=t`);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const res = await app.request(`${BASE}/api/stream`, { headers: { cookie, ...headers } });
    const reader = (res.body as ReadableStream<Uint8Array>).getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (needle: string) => {
      while (!text.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
      return text;
    };
    return { res, readUntil, close: () => reader.cancel() };
  }

  it('streams hello, then live events', async () => {
    const hub = new EventHub();
    const client = await connect(hub);
    expect(client.res.headers.get('content-type')).toContain('text/event-stream');
    await client.readUntil('event: hello');
    hub.publish('workspace.changed', { version: 'abc' });
    const text = await client.readUntil('workspace.changed');
    const block = text.slice(text.indexOf('event: workspace.changed') - 20);
    expect(block).toContain('event: workspace.changed');
    expect(block).toContain('data: {"version":"abc"}');
    expect(block).toContain('id: 1');
    await client.close();
  });

  it('replays events after Last-Event-ID', async () => {
    const hub = new EventHub();
    hub.publish('one', 1);
    hub.publish('two', 2);
    const client = await connect(hub, { 'last-event-id': '1' });
    const text = await client.readUntil('event: two');
    expect(text).not.toContain('event: one');
    await client.close();
  });

  it('unsubscribes when the client disconnects', async () => {
    const hub = new EventHub();
    const client = await connect(hub);
    await client.readUntil('event: hello');
    expect(hub.subscribers).toBe(1);
    await client.close();
    hub.publish('after', 1); // wakes the stream loop so it notices the abort
    await new Promise((r) => setTimeout(r, 20));
    expect(hub.subscribers).toBe(0);
  });
});
