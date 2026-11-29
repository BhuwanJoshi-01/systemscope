import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { EditError } from '@systemscope/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { planEdits } from '../src/edit/plan.ts';

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const ROOT = [
  'version: 1',
  'name: Shop',
  'include: [parts/workers.yaml]',
  'nodes:',
  '  api:',
  '    kind: service',
  '    label: API',
  '',
].join('\n');
const WORKERS = ['nodes:', '  worker:', '    kind: worker', '    label: Order worker', ''].join(
  '\n',
);

async function shop(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ss-plan-'));
  made.push(dir);
  await mkdir(join(dir, 'parts'));
  await writeFile(join(dir, 'systemscope.yaml'), ROOT);
  await writeFile(join(dir, 'parts/workers.yaml'), WORKERS);
  return join(dir, 'systemscope.yaml');
}

const names = (plan: Awaited<ReturnType<typeof planEdits>>) =>
  plan.files.map((file) => file.path.split('/').slice(-2).join('/'));

describe('planning edits across files', () => {
  it('edits the file that defines what changes, and only that file', async () => {
    const plan = await planEdits(await shop(), [
      { op: 'set', path: ['nodes', 'worker', 'label'], value: 'Jobs' },
    ]);
    expect(names(plan)).toEqual(['parts/workers.yaml']);
    expect(plan.files[0]?.after).toBe(WORKERS.replace('Order worker', 'Jobs'));
    expect(plan.base).toMatch(/^[0-9a-f]{16}$/);
    expect(plan.problems).toEqual([]);
    expect(plan.next.manifest?.nodes.worker?.label).toBe('Jobs');
  });

  it('puts a new entry in the file it names, and later edits to it follow it there', async () => {
    const plan = await planEdits(await shop(), [
      {
        op: 'set',
        path: ['nodes', 'mailer'],
        value: { kind: 'worker' },
        file: 'parts/workers.yaml',
      },
      { op: 'set', path: ['nodes', 'mailer', 'label'], value: 'Mailer' },
      { op: 'set', path: ['nodes', 'db'], value: { kind: 'database' } },
    ]);
    expect(plan.files.map((file) => basename(file.path)).sort()).toEqual([
      'systemscope.yaml',
      'workers.yaml',
    ]);
    const workers = plan.files.find((f) => f.path.endsWith('workers.yaml'))?.after;
    expect(workers).toBe(`${WORKERS}  mailer:\n    kind: worker\n    label: Mailer\n`);
    const root = plan.files.find((f) => f.path.endsWith('systemscope.yaml'))?.after;
    expect(root).toBe(`${ROOT}  db:\n    kind: database\n`);
  });

  it('adds the section a file does not have yet', async () => {
    const plan = await planEdits(await shop(), [
      {
        op: 'set',
        path: ['tests', 'worker-up'],
        value: { type: 'health', target: 'worker' },
        file: 'parts/workers.yaml',
      },
    ]);
    expect(plan.files[0]?.after).toBe(
      `${WORKERS}tests:\n  worker-up: { type: health, target: worker }\n`,
    );
    expect(plan.next.manifest?.tests?.['worker-up']).toMatchObject({ target: 'worker' });
  });

  it('says which errors an edit would cause, and where', async () => {
    const plan = await planEdits(await shop(), [
      { op: 'set', path: ['nodes', 'api', 'kind'], value: 'nonsense' },
    ]);
    expect(plan.problems.length).toBeGreaterThan(0);
    expect(plan.problems[0]).toMatchObject({ severity: 'error', path: ['nodes', 'api', 'kind'] });
    expect(plan.problems[0]?.file?.endsWith('systemscope.yaml')).toBe(true);
  });

  it('refuses what it cannot place', async () => {
    const path = await shop();
    await expect(
      planEdits(path, [
        { op: 'set', path: ['nodes', 'x'], value: { kind: 'worker' }, file: 'elsewhere.yaml' },
      ]),
    ).rejects.toThrow(EditError);
    await expect(
      planEdits(path, [
        { op: 'set', path: ['nodes', 'x'], value: { kind: 'worker' }, file: 'elsewhere.yaml' },
      ]),
    ).rejects.toThrow("elsewhere.yaml is not one of this manifest's files.");
    await expect(planEdits(path, [{ op: 'set', path: ['nodes'], value: {} }])).rejects.toThrow(
      'nodes is shared by several files: change its entries one by one.',
    );
    await expect(
      planEdits(path, [{ op: 'set', path: ['nodes', 'ghost', 'label'], value: 'x' }]),
    ).rejects.toThrow('nodes.ghost.label: there is nothing at ghost.');
  });
});
