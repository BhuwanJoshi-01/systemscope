import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BODY_PREVIEW_BYTES,
  bodyPreview,
  EventLog,
  ensureDataDir,
  type RunRecord,
  RunStore,
  redactStep,
} from '../src/runs/store.ts';
import { ulidFactory } from '../src/runs/ulid.ts';
import { Redactor } from '../src/secrets/redact.ts';

// Planted secrets, built at run time so the secret scanner never sees a literal.
const TOKEN = ['tok', 'PLANTED', '7f3a9c'].join('-');
const PASSWORD = ['pw', 'PLANTED', 'b81e'].join('-');

let dataDir: string;
const redactor = new Redactor();
redactor.track(TOKEN);
redactor.track(PASSWORD);

beforeAll(async () => {
  dataDir = join(await mkdtemp(join(tmpdir(), 'ss-runs-')), '.systemscope');
  await ensureDataDir(dataDir);
});
afterAll(() => rm(join(dataDir, '..'), { recursive: true, force: true }));

const make = ulidFactory(() => Date.UTC(2026, 10, 29, 10, 0, 0));

function run(id = make()): RunRecord {
  return {
    id,
    kind: 'request',
    status: 'passed',
    env: 'local',
    label: 'POST /auth/login',
    startedAt: '2026-11-29T10:00:00.000Z',
    finishedAt: '2026-11-29T10:00:00.042Z',
    durationMs: 42,
    steps: [
      {
        id: 'call',
        label: 'POST /auth/login',
        status: 'passed',
        request: {
          method: 'POST',
          url: `http://127.0.0.1:4401/auth/login?token=${TOKEN}`,
          headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'a@example.com', password: PASSWORD }),
        },
        response: {
          status: 200,
          statusText: 'OK',
          headers: { 'set-cookie': [`session=${TOKEN}; HttpOnly`] },
          body: JSON.stringify({ token: TOKEN, note: `echo ${PASSWORD}` }),
          size: 80,
          bodyTruncated: false,
          timings: { total: 42, reused: false },
          redirects: [{ status: 302, url: `http://127.0.0.1:4401/start?code=${TOKEN}` }],
        },
        extracted: { token: TOKEN },
        error: `server said ${PASSWORD} is wrong`,
      },
    ],
    error: `failed with ${TOKEN}`,
  };
}

/** Every file under a folder, as text. */
async function everything(dir: string): Promise<string> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const texts = await Promise.all(
    entries.filter((e) => e.isFile()).map((e) => readFile(join(e.parentPath, e.name), 'utf8')),
  );
  return texts.join('\n');
}

describe('the data folder', () => {
  it('keeps itself out of git', async () => {
    expect(await readFile(join(dataDir, '.gitignore'), 'utf8')).toContain('\n*\n');
  });
});

describe('RunStore', () => {
  it('never writes a planted secret, wherever it appears in a run', async () => {
    const store = new RunStore(dataDir, redactor);
    const file = await store.save(run());
    const log = new EventLog(dataDir, redactor, 4242);
    await log.append({
      type: 'step.finished',
      at: '2026-11-29T10:00:00.042Z',
      data: run().steps[0],
    });
    const all = await everything(dataDir);
    expect(all).not.toContain(TOKEN);
    expect(all).not.toContain(PASSWORD);
    expect(all).toContain('[redacted]');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('keeps what is not secret', async () => {
    const store = new RunStore(dataDir, redactor);
    const original = run();
    await store.save(original);
    const saved = await store.get(original.id);
    expect(saved?.steps[0]?.request?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(saved?.steps[0]?.request?.body ?? '{}')).toEqual({
      email: 'a@example.com',
      password: '[redacted]',
    });
    expect(saved?.steps[0]?.response?.redirects?.[0]?.url).toBe(
      'http://127.0.0.1:4401/start?code=[redacted]',
    );
  });

  it('lists the newest runs first, without their steps', async () => {
    const store = new RunStore(join(dataDir, 'list-test'), redactor);
    const ids = [make(), make(), make()];
    for (const id of ids) await store.save(run(id));
    const list = await store.list(2);
    expect(list.map((r) => r.id)).toEqual([ids[2], ids[1]]);
    expect(list[0]?.steps).toBe(1);
  });

  it('finds nothing for ids it does not have', async () => {
    const store = new RunStore(dataDir, redactor);
    expect(await store.get('not-a-ulid')).toBeUndefined();
    expect(await store.get(make())).toBeUndefined();
  });

  it('prunes days older than the retention period', async () => {
    const store = new RunStore(join(dataDir, 'prune-test'), redactor);
    await store.save({ ...run(), startedAt: '2026-10-01T00:00:00.000Z' });
    await store.save(run());
    expect(await store.prune(30, new Date('2026-11-29T12:00:00Z'))).toBe(1);
    expect(await readdir(join(dataDir, 'prune-test', 'runs'))).toEqual(['2026-11-29']);
  });
});

describe('redactStep', () => {
  it('hides secrets that checks and probe answers quote', () => {
    const safe = redactStep(
      {
        id: 'x',
        label: 'GET /me',
        status: 'failed',
        checks: [{ what: '$.token', ok: false, problems: [`should equal "x", got "${TOKEN}"`] }],
        probe: {
          kind: 'redis',
          target: 'cache:6379',
          ms: 1,
          timings: {},
          detail: `ERR ${PASSWORD}`,
        },
      },
      redactor,
    );
    expect(JSON.stringify(safe)).not.toContain(TOKEN);
    expect(JSON.stringify(safe)).not.toContain(PASSWORD);
    expect(safe.checks?.[0]?.problems).toEqual(['should equal "x", got "[redacted]"']);
    expect(safe.probe).toMatchObject({ target: 'cache:6379', detail: 'ERR [redacted]' });
  });
});

describe('bodyPreview', () => {
  it('keeps text up to 64 KB and notes binary data', () => {
    const long = new Uint8Array(BODY_PREVIEW_BYTES + 10).fill(97);
    expect(bodyPreview(long)).toMatchObject({ truncated: true });
    expect(bodyPreview(long).text).toHaveLength(BODY_PREVIEW_BYTES);
    expect(bodyPreview(new Uint8Array([137, 80, 78, 71, 0, 1]))).toEqual({
      text: '[binary, 6 bytes]',
      truncated: false,
    });
    expect(bodyPreview(new TextEncoder().encode('héllo'))).toEqual({
      text: 'héllo',
      truncated: false,
    });
  });
});
