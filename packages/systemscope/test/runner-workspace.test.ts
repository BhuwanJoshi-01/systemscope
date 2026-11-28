import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { EventHub, type RunnerEvent } from '../src/runner/events.ts';
import { createSessions } from '../src/runner/session.ts';
import { Workspace } from '../src/runner/workspace.ts';

const good = 'version: 1\nname: shop\ninclude: [api.yaml]\nnodes:\n  web: { kind: frontend }\n';

function project(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ss-ws-'));
  writeFileSync(join(dir, 'systemscope.yaml'), good);
  writeFileSync(join(dir, 'api.yaml'), 'nodes:\n  api: { kind: service }\n');
  return dir;
}

function nextEvent(hub: EventHub, type: string, timeoutMs = 3000): Promise<RunnerEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${type} event`)), timeoutMs);
    const stop = hub.subscribe((event) => {
      if (event.type !== type) return;
      clearTimeout(timer);
      stop();
      resolve(event);
    });
  });
}

const open: Workspace[] = [];
afterEach(() => {
  for (const ws of open.splice(0)) ws.close();
});

describe('Workspace', () => {
  it('serves the manifest with relative file names', async () => {
    const dir = project();
    const ws = new Workspace(join(dir, 'systemscope.yaml'), new EventHub());
    open.push(ws);
    await ws.load();
    const payload = ws.payload();
    expect(payload.files).toEqual(['systemscope.yaml', 'api.yaml']);
    expect(Object.keys(payload.manifest?.nodes ?? {}).sort()).toEqual(['api', 'web']);
    expect(payload.stale).toBe(false);
  });

  it('reloads when an included file changes and tells the UI', async () => {
    const dir = project();
    const hub = new EventHub();
    const ws = new Workspace(join(dir, 'systemscope.yaml'), hub, { debounceMs: 20 });
    open.push(ws);
    await ws.load();
    const event = nextEvent(hub, 'workspace.changed');
    writeFileSync(join(dir, 'api.yaml'), 'nodes:\n  api: { kind: worker }\n');
    expect((await event).data).toMatchObject({ ok: true, errors: 0, origin: 'external' });
    expect(ws.payload().manifest?.nodes.api?.kind).toBe('worker');
  });

  it('keeps the last good manifest while the file is broken', async () => {
    const dir = project();
    const hub = new EventHub();
    const ws = new Workspace(join(dir, 'systemscope.yaml'), hub, { debounceMs: 20 });
    open.push(ws);
    await ws.load();
    const event = nextEvent(hub, 'workspace.changed');
    writeFileSync(join(dir, 'systemscope.yaml'), good.replace('kind: frontend', 'kind: frontnd'));
    expect((await event).data).toMatchObject({ ok: false, errors: 1 });
    const payload = ws.payload();
    expect(payload.stale).toBe(true);
    expect(payload.manifest?.nodes.web?.kind).toBe('frontend');
    expect(payload.diagnostics[0]?.code).toBe('SS102');
  });
});

describe('GET /api/workspace', () => {
  it('returns the workspace payload to an authenticated UI', async () => {
    const dir = project();
    const ws = new Workspace(join(dir, 'systemscope.yaml'), new EventHub());
    open.push(ws);
    await ws.load();
    const sessions = createSessions(7357, 't');
    const app = createApp({ port: 7357, manifestPath: ws.manifestPath, sessions, workspace: ws });
    const login = await app.request('http://127.0.0.1:7357/?token=t');
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const res = await app.request('http://127.0.0.1:7357/api/workspace', { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { version: string }).version).toBe(ws.current?.version);
  });
});
