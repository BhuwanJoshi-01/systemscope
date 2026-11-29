import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EditConflict, EditPreview, EditSaved, WorkspacePayload } from '@systemscope/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/runner/app.ts';
import { EventHub } from '../src/runner/events.ts';
import { createSessions } from '../src/runner/session.ts';
import { Workspace } from '../src/runner/workspace.ts';

const PORT = 7702;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const MAP = [
  'version: 1',
  'name: Shop',
  'nodes:',
  '  api:',
  '    kind: service',
  '    label: API',
  '  web:',
  '    kind: frontend',
  '    label: Web',
  '',
].join('\n');

const made: string[] = [];
const open: Workspace[] = [];
afterEach(async () => {
  for (const ws of open.splice(0)) ws.close();
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function runner() {
  const dir = await mkdtemp(join(tmpdir(), 'ss-runner-edit-'));
  made.push(dir);
  const path = join(dir, 'systemscope.yaml');
  await writeFile(path, MAP);
  // Only the test reloads: the watcher waits longer than any test runs.
  const workspace = new Workspace(path, new EventHub(), { debounceMs: 60_000 });
  open.push(workspace);
  await workspace.load();
  const sessions = createSessions(PORT, 'edit-token');
  const app = createApp({ port: PORT, manifestPath: path, sessions, workspace });
  const login = await app.request(`${ORIGIN}/?token=edit-token`);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  const send = async (method: string, url: string, body?: unknown, origin = ORIGIN) => {
    const res = await app.request(`${ORIGIN}${url}`, {
      method,
      headers: { cookie, origin, 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const version = () => workspace.current?.version ?? '';
  /** Someone else edits the file, and the runner notices. */
  const outside = async (text: string) => {
    await writeFile(path, text);
    await workspace.load('external');
  };
  return { dir, path, send, version, outside };
}

const label = (value: string) => ({ op: 'set', path: ['nodes', 'api', 'label'], value });

describe('editing the manifest from the page', () => {
  it('previews a save, file by file, without writing it', async () => {
    const r = await runner();
    const res = await r.send('POST', '/api/manifest/preview', {
      baseVersion: r.version(),
      edits: [label('Shop API')],
    });
    expect(res.status).toBe(200);
    const preview = res.body as unknown as EditPreview;
    expect(preview.files).toEqual([
      {
        file: 'systemscope.yaml',
        before: MAP,
        after: MAP.replace('label: API', 'label: Shop API'),
      },
    ]);
    expect(preview.problems).toEqual([]);
    expect(await readFile(r.path, 'utf8')).toBe(MAP);
  });

  it('saves, keeps a backup, and serves the new manifest', async () => {
    const r = await runner();
    const before = r.version();
    const res = await r.send('PUT', '/api/manifest', {
      baseVersion: before,
      edits: [label('Shop API')],
    });
    expect(res.status).toBe(200);
    const saved = res.body as unknown as EditSaved;
    expect(saved.files).toEqual(['systemscope.yaml']);
    expect(saved.version).not.toBe(before);
    const workspace = (await r.send('GET', '/api/workspace')).body as unknown as WorkspacePayload;
    expect(workspace.version).toBe(saved.version);
    expect(workspace.manifest?.nodes.api?.label).toBe('Shop API');
    expect(await readdir(join(r.dir, '.systemscope/backups/systemscope.yaml'))).toHaveLength(1);
  });

  it('replays edits on a newer version when nobody else changed the same thing', async () => {
    const r = await runner();
    const base = r.version();
    await r.outside(MAP.replace('label: Web', 'label: Their web'));
    const res = await r.send('PUT', '/api/manifest', {
      baseVersion: base,
      edits: [label('Shop API')],
    });
    expect(res.status).toBe(200);
    const text = await readFile(r.path, 'utf8');
    expect(text).toContain('label: Shop API');
    expect(text).toContain('label: Their web');
  });

  it('says which paths both sides changed, and keeps the other change', async () => {
    const r = await runner();
    const base = r.version();
    await r.outside(MAP.replace('label: API', 'label: Their API'));
    const res = await r.send('PUT', '/api/manifest', { baseVersion: base, edits: [label('Mine')] });
    expect(res.status).toBe(409);
    expect(res.body as unknown as EditConflict).toEqual({
      error: 'The manifest changed since these edits began.',
      version: r.version(),
      conflicts: [['nodes', 'api', 'label']],
    });
    expect(await readFile(r.path, 'utf8')).toContain('label: Their API');
  });

  it('takes a version it never saw for a conflict on every path', async () => {
    const r = await runner();
    const res = await r.send('PUT', '/api/manifest', {
      baseVersion: 'feedface',
      edits: [label('x')],
    });
    expect(res.status).toBe(409);
    expect((res.body as unknown as EditConflict).conflicts).toEqual([['nodes', 'api', 'label']]);
  });

  it('refuses edits that would leave the manifest with errors', async () => {
    const r = await runner();
    const res = await r.send('PUT', '/api/manifest', {
      baseVersion: r.version(),
      edits: [{ op: 'set', path: ['nodes', 'api', 'kind'], value: 'nonsense' }],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('The edits would leave the manifest with errors.');
    expect(res.body.problems).toEqual([
      expect.objectContaining({ severity: 'error', path: ['nodes', 'api', 'kind'] }),
    ]);
    expect(await readFile(r.path, 'utf8')).toBe(MAP);
  });

  it('refuses requests it cannot use, and says why', async () => {
    const r = await runner();
    expect(await r.send('PUT', '/api/manifest', {})).toEqual({
      status: 400,
      body: {
        error:
          'The edit request is not valid: baseVersion: Invalid input: expected string, received undefined',
      },
    });
    const missing = await r.send('PUT', '/api/manifest', {
      baseVersion: r.version(),
      edits: [{ op: 'set', path: ['nodes', 'ghost', 'label'], value: 'x' }],
    });
    expect(missing).toEqual({
      status: 400,
      body: {
        error: 'nodes.ghost.label: there is nothing at ghost.',
        path: ['nodes', 'ghost', 'label'],
      },
    });
    const elsewhere = await r.send(
      'PUT',
      '/api/manifest',
      { baseVersion: r.version(), edits: [label('x')] },
      'http://evil.example',
    );
    expect(elsewhere.status).toBe(403);
    expect(await readFile(r.path, 'utf8')).toBe(MAP);
  });
});
