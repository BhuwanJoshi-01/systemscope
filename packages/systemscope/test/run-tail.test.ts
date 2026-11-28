import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventTail, type TailedEvent } from '../src/runs/tail.ts';

let dir = '';
let seen: TailedEvent[] = [];
let tail: EventTail;

const OURS = 1000;
const line = (type: string, data: unknown) => `${JSON.stringify({ type, at: 'now', data })}\n`;
const file = (pid: number) => join(dir, `2026-11-29.${pid}.jsonl`);

beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'ss-tail-')), 'events');
  await mkdir(dir);
  seen = [];
  tail = new EventTail({
    dir,
    pid: OURS,
    onEvent: (event) => seen.push(event),
    intervalMs: 60_000,
  });
});

afterEach(async () => {
  tail.stop();
  await rm(join(dir, '..'), { recursive: true, force: true });
});

describe('EventTail', () => {
  it('follows lines other processes append, not what was there before', async () => {
    await writeFile(file(2), line('run.finished', { id: 'old' }));
    await tail.start();
    await tail.poll();
    expect(seen).toEqual([]);
    await appendFile(
      file(2),
      line('run.started', { id: 'new' }) + line('run.finished', { id: 'new' }),
    );
    await tail.poll();
    expect(seen).toEqual([
      { type: 'run.started', data: { id: 'new' } },
      { type: 'run.finished', data: { id: 'new' } },
    ]);
  });

  it('waits for the end of a line that is still being written', async () => {
    await tail.start();
    const whole = line('step.finished', { runId: 'r1', step: { id: 's' } });
    await writeFile(file(3), whole.slice(0, 20));
    await tail.poll();
    expect(seen).toEqual([]);
    await appendFile(file(3), whole.slice(20));
    await tail.poll();
    expect(seen).toEqual([{ type: 'step.finished', data: { runId: 'r1', step: { id: 's' } } }]);
  });

  it("skips this process's own file, which is live already", async () => {
    await tail.start();
    await writeFile(file(OURS), line('run.finished', { id: 'mine' }));
    await tail.poll();
    expect(seen).toEqual([]);
  });

  it('reads files that appear later from their start, and a replaced file again', async () => {
    await tail.start();
    await writeFile(file(4), line('run.finished', { id: 'a' }) + line('run.finished', { id: 'b' }));
    await tail.poll();
    expect(seen.map((e) => (e.data as { id: string }).id)).toEqual(['a', 'b']);
    await writeFile(file(4), line('run.finished', { id: 'c' }));
    await tail.poll();
    expect(seen.map((e) => (e.data as { id: string }).id)).toEqual(['a', 'b', 'c']);
  });

  it('ignores other events, broken lines and files that are not event logs', async () => {
    await tail.start();
    await writeFile(
      file(5),
      [
        line('trust.changed', { trusted: true }),
        line('hello', {}),
        'not json\n',
        line('run.finished', 'not an object'),
        line('run.finished', { id: 'kept' }),
      ].join(''),
    );
    await writeFile(join(dir, 'notes.txt'), line('run.finished', { id: 'not a log' }));
    await tail.poll();
    expect(seen).toEqual([{ type: 'run.finished', data: { id: 'kept' } }]);
  });

  it('copes with the folder not existing yet', async () => {
    await rm(dir, { recursive: true });
    await tail.start();
    await tail.poll();
    await mkdir(dir);
    await writeFile(file(6), line('run.started', { id: 'late' }));
    await tail.poll();
    expect(seen).toEqual([{ type: 'run.started', data: { id: 'late' } }]);
  });
});
