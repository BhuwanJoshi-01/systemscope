import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { checkCommand } from '../src/cli/check.ts';
import { initCommand } from '../src/cli/init.ts';
import { ExitCode } from '../src/exit-codes.ts';
import { loadManifest } from '../src/manifest/load.ts';
import { healthRoute } from '../src/scan/starter.ts';

const EXPRESS = fileURLToPath(new URL('./fixtures/scan/express/', import.meta.url));
const COMPOSE = fileURLToPath(new URL('./fixtures/scan/compose/', import.meta.url));
const KUBERNETES = fileURLToPath(new URL('./fixtures/scan/kubernetes/', import.meta.url));
const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

const output = () => {
  const out = {
    text: '',
    color: false,
    write(t: string) {
      out.text += t;
    },
  };
  return out;
};

async function project(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ss-init-scan-'));
  made.push(dir);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

describe('systemscope init --scan', () => {
  it('maps what Kubernetes runs, offering the addresses Ingresses give', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-init-k8s-'));
    made.push(dir);
    await cp(KUBERNETES, dir, { recursive: true });
    await mkdir(join(dir, 'api'));
    await writeFile(
      join(dir, 'api', 'package.json'),
      JSON.stringify({ name: 'shop-api', dependencies: { express: '^4.21.2', pg: '^8.13.0' } }),
    );
    expect(await initCommand(dir, { scan: true, cwd: dir, name: 'shop' }, output())).toBe(
      ExitCode.Ok,
    );
    const loaded = await loadManifest(dir);
    expect(loaded.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const nodes = loaded.manifest?.nodes ?? {};
    expect(Object.keys(nodes).sort()).toEqual(['api', 'cache', 'db', 'web']);
    // The api workload is the api folder's part: its code's pg client reaches the StatefulSet.
    expect(nodes.api?.uses?.map((use) => [use.to, use.protocol, use.evidence])).toEqual([
      ['db', 'sql', 'api/package.json'],
      ['cache', 'redis', 'k8s/api.yaml:1'],
    ]);
    expect(nodes.db).toMatchObject({ kind: 'database', evidence: 'k8s/stores.yaml:1' });
    expect(nodes.web).toMatchObject({ kind: 'gateway', tech: ['nginx'] });
    const yaml = await readFile(join(dir, 'systemscope.yaml'), 'utf8');
    expect(yaml).toContain(
      '  # Also run: nightly (k8s/web.yaml). Add it here if it is part of the system.',
    );
    expect(yaml).toContain(
      '  # urls: { api: https://shop.example.com/api, web: https://shop.example.com }',
    );
    expect(yaml).not.toContain('not-for-the-map');
  });

  it('names what Docker Compose runs as Compose does, with arrows and local addresses', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-init-compose-'));
    made.push(dir);
    await cp(COMPOSE, dir, { recursive: true });
    expect(await initCommand(dir, { scan: true, cwd: dir, name: 'shop' }, output())).toBe(
      ExitCode.Ok,
    );
    const loaded = await loadManifest(dir);
    expect(loaded.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const nodes = loaded.manifest?.nodes ?? {};
    expect(Object.keys(nodes).sort()).toEqual(['api', 'bullmq', 'cache', 'db', 'search', 'worker']);
    // The code's Postgres client points at the database Compose runs, by Compose's name.
    expect(nodes.api?.uses?.map((use) => [use.to, use.protocol, use.evidence])).toEqual([
      ['db', 'sql', 'api/package.json'],
      ['cache', 'redis', 'docker-compose.yml:5'],
      ['search', 'http', 'docker-compose.yml:5'],
    ]);
    expect(nodes.db).toMatchObject({
      kind: 'database',
      tech: ['postgresql'],
      evidence: 'docker-compose.yml:33',
    });
    expect(nodes.worker?.uses?.map((use) => use.to)).toEqual(['bullmq', 'cache']);
    expect(loaded.manifest?.environments?.local).toMatchObject({
      kind: 'local',
      default: true,
      urls: { api: 'http://127.0.0.1:4001' },
      connections: { cache: 'redis://127.0.0.1:6380', db: 'postgres://127.0.0.1:5432' },
    });
    const yaml = await readFile(join(dir, 'systemscope.yaml'), 'utf8');
    expect(yaml).toContain(
      '  # Also run: web (docker-compose.yml). Add it here if it is part of the system.',
    );
    expect(yaml).not.toContain('also-secret');
  });

  it('writes a valid map of the code that check passes at once', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-init-scan-'));
    made.push(dir);
    await cp(EXPRESS, dir, { recursive: true });
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    pkg.dependencies = { ...pkg.dependencies, ioredis: '^5.4.1', stripe: '^16.0.0' };
    await writeFile(join(dir, 'package.json'), JSON.stringify(pkg));

    const out = output();
    expect(await initCommand(dir, { scan: true, cwd: dir }, out)).toBe(ExitCode.Ok);
    expect(out.text).toContain(
      'Created systemscope.yaml for "express-fixture" from the code: 1 service or app, 13 endpoints, 2 datastore or outside services.',
    );
    const loaded = await loadManifest(dir);
    expect(loaded.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(loaded.manifest?.nodes['express-fixture']).toMatchObject({
      kind: 'service',
      code: '.',
      health: { path: '/health' },
      uses: [
        { to: 'redis', protocol: 'redis', confidence: 'inferred' },
        { to: 'stripe', protocol: 'http', confidence: 'inferred' },
      ],
    });
    expect(loaded.manifest?.nodes.redis).toMatchObject({ kind: 'cache', tech: ['redis'] });
    expect(loaded.manifest?.nodes.stripe).toMatchObject({ kind: 'external' });
    const yaml = await readFile(join(dir, 'systemscope.yaml'), 'utf8');
    expect(yaml).toContain(
      '      v1.auth.login: { method: POST, path: /v1/auth/login, evidence: "src/routes/auth.ts:6", confidence: confirmed }',
    );
    expect(yaml).toContain('      health: { method: GET, path: /health,');
    expect(yaml).toContain('confidence: confirmed }  # answers every method');

    const check = output();
    expect(await checkCommand(undefined, { cwd: dir }, check)).toBe(ExitCode.Ok);
    expect(check.text).toBe('✔ The map matches the code: 1 part and 13 routes compared.\n');
  });

  it('keeps the map outside the code with --out, and check still compares the code', async () => {
    const code = await mkdtemp(join(tmpdir(), 'ss-init-scan-code-'));
    const maps = await mkdtemp(join(tmpdir(), 'ss-init-scan-maps-'));
    made.push(code, maps);
    await cp(EXPRESS, code, { recursive: true });

    const out = output();
    const options = { scan: true, cwd: maps, out: 'private' };
    expect(await initCommand(code, options, out)).toBe(ExitCode.Ok);
    expect(out.text).toContain('  3. Run `systemscope check private` to see what still differs');
    const yaml = await readFile(join(maps, 'private/systemscope.yaml'), 'utf8');
    expect(yaml).toMatch(/\nproject:\n {2}root: \.\.\/\.\.\/ss-init-scan-code-\w+\n/);
    await expect(readFile(join(code, 'systemscope.yaml'))).rejects.toThrow();

    const check = output();
    expect(await checkCommand('private', { cwd: maps }, check)).toBe(ExitCode.Ok);
    expect(check.text).toBe('✔ The map matches the code: 1 part and 13 routes compared.\n');

    // What to add is named from where check runs, not from the code's folder.
    const lines = yaml.split('\n');
    await writeFile(
      join(maps, 'private/systemscope.yaml'),
      lines.filter((line) => !line.includes('v1.auth.login:')).join('\n'),
    );
    const drifted = output();
    expect(await checkCommand('private', { cwd: maps }, drifted)).toBe(ExitCode.Failed);
    expect(drifted.text).toContain(
      'add under nodes.express-fixture.endpoints in private/systemscope.yaml:',
    );
  });

  it('maps a monorepo: apps, services, workers and what they use', async () => {
    const dir = await project({
      'package.json': JSON.stringify({ name: 'shop', devDependencies: { typescript: '^5' } }),
      'apps/web/package.json': JSON.stringify({
        name: '@shop/web',
        dependencies: { react: '^18', vite: '^5' },
      }),
      'services/api/package.json': JSON.stringify({
        name: '@shop/api',
        dependencies: { express: '^4', pg: '^8' },
      }),
      'services/api/src/app.ts': [
        "import express from 'express';",
        'const app = express();',
        "app.get('/orders', (req, res) => res.json([]));",
      ].join('\n'),
      'services/worker/package.json': JSON.stringify({
        name: 'worker',
        dependencies: { bullmq: '^5', pg: '^8' },
      }),
    });
    const out = output();
    await initCommand(dir, { scan: true, cwd: dir }, out);
    const loaded = await loadManifest(dir);
    expect(loaded.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    const nodes = loaded.manifest?.nodes ?? {};
    expect(Object.keys(nodes)).toEqual(['web', 'api', 'worker', 'bullmq', 'postgresql']);
    expect(nodes.web).toMatchObject({
      kind: 'frontend',
      label: 'web',
      code: 'apps/web',
      tech: ['react', 'vite'],
    });
    expect(nodes.api).toMatchObject({
      kind: 'service',
      code: 'services/api',
      tech: ['express'],
      uses: [{ to: 'postgresql', protocol: 'sql' }],
    });
    expect(nodes.worker).toMatchObject({
      kind: 'worker',
      uses: [
        { to: 'bullmq', protocol: 'redis' },
        { to: 'postgresql', protocol: 'sql' },
      ],
    });
    expect(nodes.bullmq).toMatchObject({ kind: 'queue' });
    expect(nodes.postgresql).toMatchObject({ kind: 'database' });
  });

  it('falls back to the template when the scan finds nothing to map', async () => {
    const dir = await project({ 'notes.txt': 'nothing here\n' });
    const out = output();
    expect(await initCommand(dir, { scan: true, cwd: dir }, out)).toBe(ExitCode.Ok);
    expect(out.text).toContain(
      'The scan found no services or datastores, so this is the template.',
    );
    expect(await readFile(join(dir, 'systemscope.yaml'), 'utf8')).toContain('label: My app');
  });
});

describe('the starter health check', () => {
  const route = (
    path: string,
    method = 'GET',
    confidence: 'confirmed' | 'inferred' = 'confirmed',
  ) => ({
    method,
    path,
    canonical: path,
    framework: 'flask',
    evidence: 'app.py:1',
    confidence,
  });
  const pick = (...routes: ReturnType<typeof route>[]) => healthRoute(routes)?.path;

  it('prefers health over ping, and a short path over a long one', () => {
    expect(pick(route('/api/v2/ping'), route('/health'))).toBe('/health');
    expect(pick(route('/api/v1/health'), route('/health'))).toBe('/health');
    expect(pick(route('/status'), route('/healthz'))).toBe('/healthz');
  });

  it('finds health checks under any fixed prefix, but status and ping only at the root', () => {
    expect(pick(route('/api/v1/utils/health-check/'))).toBe('/api/v1/utils/health-check/');
    expect(pick(route('/jobs/status'), route('/orders/ping'))).toBeUndefined();
    expect(pick(route('/users/{id}/health'))).toBeUndefined();
    expect(pick(route('/v1/status'))).toBe('/v1/status');
  });

  it('takes Django views that answer every method, and trusts confirmed routes first', () => {
    expect(pick(route('/health/', 'ALL'))).toBe('/health/');
    expect(pick(route('/health', 'POST'))).toBeUndefined();
    expect(pick(route('/health', 'GET', 'inferred'), route('/ping'))).toBe('/ping');
  });
});
