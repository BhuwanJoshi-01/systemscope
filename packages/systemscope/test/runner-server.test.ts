import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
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

/** Settings live in a temporary folder, so tests never touch the real ~/.config. */
const settings = mkdtempSync(join(tmpdir(), 'ss-serve-config-'));

const running: RunningRunner[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
});

describe('startRunner', () => {
  it('serves the API on 127.0.0.1 behind a one-time link', async () => {
    const runner = await startRunner({
      manifestPath: project(),
      port: 0,
      token: 'abc',
      configDir: settings,
    });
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
      const runner = await startRunner({
        manifestPath: project(),
        port: busy,
        configDir: settings,
      });
      running.push(runner);
      // A later free port, within the ten it tries: usually busy + 1, but on a shared machine
      // another socket can hold that one too.
      expect(runner.port).toBeGreaterThan(busy);
      expect(runner.port).toBeLessThan(busy + 10);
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
        startRunner({
          manifestPath: project(),
          port: busy,
          portFallback: false,
          configDir: settings,
        }),
      ).rejects.toMatchObject({
        code: 'EADDRINUSE',
      });
    } finally {
      blocker.close();
    }
  });

  it('serves trust and calls, and keeps run data out of the project until a call', async () => {
    const manifestPath = project();
    const runner = await startRunner({ manifestPath, port: 0, token: 'tk', configDir: settings });
    running.push(runner);
    const base = `http://127.0.0.1:${runner.port}`;
    const login = await fetch(`${base}/?token=tk`, { redirect: 'manual' });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const trust = await fetch(`${base}/api/trust`, { headers: { cookie } });
    expect(trust.status).toBe(200);
    expect(await trust.json()).toMatchObject({ trusted: false });
    expect(existsSync(join(manifestPath, '..', '.systemscope'))).toBe(false);
    expect(runner.configProblems).toEqual([]);
  });
});
