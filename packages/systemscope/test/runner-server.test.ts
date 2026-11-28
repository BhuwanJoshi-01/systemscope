import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type RunningRunner, startRunner } from '../src/runner/server.ts';

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-serve-'));
  writeFileSync(
    join(dir, 'systemscope.yaml'),
    'version: 1\nname: shop\nnodes:\n  api: { kind: service }\n',
  );
  return join(dir, 'systemscope.yaml');
}

const running: RunningRunner[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
});

describe('startRunner', () => {
  it('serves the API on 127.0.0.1 behind a one-time link', async () => {
    const runner = await startRunner({ manifestPath: project(), port: 0, token: 'abc' });
    running.push(runner);
    expect(runner.url).toBe(`http://127.0.0.1:${runner.port}/?token=abc`);

    const health = await fetch(`http://127.0.0.1:${runner.port}/api/health`);
    expect(health.status).toBe(200);

    const blocked = await fetch(`http://127.0.0.1:${runner.port}/api/workspace`);
    expect(blocked.status).toBe(401);

    const login = await fetch(runner.url, { redirect: 'manual' });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const workspace = await fetch(`http://127.0.0.1:${runner.port}/api/workspace`, {
      headers: { cookie },
    });
    expect(workspace.status).toBe(200);
    expect(((await workspace.json()) as { manifest: { name: string } }).manifest.name).toBe('shop');
  });

  it('moves to the next port when the default one is busy', async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const busy = (blocker.address() as AddressInfo).port;
    try {
      const runner = await startRunner({ manifestPath: project(), port: busy });
      running.push(runner);
      expect(runner.port).toBe(busy + 1);
    } finally {
      blocker.close();
    }
  });

  it('fails on a busy port when fallback is off', async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(0, '127.0.0.1', r));
    const busy = (blocker.address() as AddressInfo).port;
    try {
      await expect(
        startRunner({ manifestPath: project(), port: busy, portFallback: false }),
      ).rejects.toMatchObject({
        code: 'EADDRINUSE',
      });
    } finally {
      blocker.close();
    }
  });
});
