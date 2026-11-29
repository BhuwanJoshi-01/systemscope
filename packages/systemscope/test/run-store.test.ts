import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BODY_PREVIEW_BYTES,
  bodyPreview,
  EventLog,
  ensureDataDir,
  MAX_RUN_FILE_BYTES,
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

describe('links a repository put where the data folder goes', () => {
  async function repository() {
    const dir = await mkdtemp(join(tmpdir(), 'ss-links-'));
    await mkdir(join(dir, 'home'));
    await writeFile(join(dir, 'home', '.gitignore'), 'node_modules\n');
    await writeFile(join(dir, 'home', '.bashrc'), 'export PATH\n');
    return dir;
  }

  it('refuses a .systemscope that is a link, and writes nothing where it leads', async () => {
    const dir = await repository();
    await symlink(join(dir, 'home'), join(dir, '.systemscope'));
    await expect(ensureDataDir(join(dir, '.systemscope'))).rejects.toThrow('not a folder');
    expect(await readFile(join(dir, 'home', '.gitignore'), 'utf8')).toBe('node_modules\n');
    await rm(dir, { recursive: true, force: true });
  });

  it('never writes its .gitignore, a run or the event log through a link', async () => {
    const dir = await repository();
    const data = join(dir, '.systemscope');
    await mkdir(join(data, 'events'), { recursive: true });
    await symlink(join(dir, 'home', '.gitignore'), join(data, '.gitignore'));
    await expect(ensureDataDir(data)).rejects.toMatchObject({ code: 'ELOOP' });

    const id = make();
    const today = new Date(Date.UTC(2026, 10, 29)).toISOString().slice(0, 10);
    await symlink(join(dir, 'home', '.bashrc'), join(data, 'events', `${today}.4242.jsonl`));
    const log = new EventLog(data, redactor, 4242);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // The log never throws at the run it describes: it says once that it cannot write.
    for (let n = 0; n < 2; n++) {
      await log.append({
        type: 'run.started',
        at: `${today}T10:00:00.000Z`,
        run: run(id),
      } as never);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('cannot write its event log');
    warn.mockRestore();

    await symlink(join(dir, 'home'), join(data, 'runs'));
    await expect(new RunStore(data, redactor).save(run(id))).rejects.toThrow('not a folder');

    expect(await readFile(join(dir, 'home', '.gitignore'), 'utf8')).toBe('node_modules\n');
    expect(await readFile(join(dir, 'home', '.bashrc'), 'utf8')).toBe('export PATH\n');
    expect((await readdir(join(dir, 'home'))).sort()).toEqual(['.bashrc', '.gitignore']);
    await rm(dir, { recursive: true, force: true });
  });
});

describe('reading stored runs', () => {
  it('never follows a link, and skips what is not a run instead of stopping', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-read-'));
    const data = join(dir, '.systemscope');
    await ensureDataDir(data);
    const store = new RunStore(data, redactor);
    const good = run();
    await store.save(good);
    const folder = join(data, 'runs', good.startedAt.slice(0, 10));
    // A run somewhere else, linked in; a stray file; and a file far too big to be a run.
    await mkdir(join(dir, 'elsewhere'));
    const planted = run();
    await writeFile(join(dir, 'elsewhere', `${planted.id}.json`), JSON.stringify(planted));
    await symlink(join(dir, 'elsewhere', `${planted.id}.json`), join(folder, `${planted.id}.json`));
    await writeFile(join(data, 'runs', 'stray.txt'), 'not a folder');
    const big = run();
    await writeFile(join(folder, `${big.id}.json`), ' '.repeat(MAX_RUN_FILE_BYTES + 1));
    expect((await store.list()).map((r) => r.id)).toEqual([good.id]);
    expect(await store.get(planted.id)).toBeUndefined();
    expect((await store.get(good.id))?.id).toBe(good.id);

    // With the runs folder itself a link, nothing is read through it.
    await rm(join(data, 'runs'), { recursive: true });
    await mkdir(join(dir, 'theirs', good.startedAt.slice(0, 10)), { recursive: true });
    await writeFile(
      join(dir, 'theirs', good.startedAt.slice(0, 10), `${good.id}.json`),
      JSON.stringify(good),
    );
    await symlink(join(dir, 'theirs'), join(data, 'runs'));
    expect(await store.list()).toEqual([]);
    expect(await store.get(good.id)).toBeUndefined();
    expect(await store.prune(0, new Date('2100-01-01'))).toBe(0);
    expect(await readdir(join(dir, 'theirs'))).toHaveLength(1);
    await rm(dir, { recursive: true, force: true });
  });

  it('says nothing when the data folder is gone, as when the demo cleans up', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-gone-'));
    const log = new EventLog(join(dir, 'gone', '.systemscope'), redactor, 1);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await log.append({ type: 'run.started', at: '2026-11-29T10:00:00.000Z', run: run() } as never);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
    await rm(dir, { recursive: true, force: true });
  });
});
