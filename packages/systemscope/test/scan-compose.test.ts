import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { hostsIn, imageParts, interpolate, isComposeFile, portsOf } from '../src/scan/compose.ts';
import { scanProject } from '../src/scan/scan.ts';

const shop = fileURLToPath(new URL('./fixtures/scan/compose', import.meta.url));
const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('Compose files in a scan', () => {
  it('reads the services they run, with override files folded in', async () => {
    const { services } = await scanProject(shop);
    expect(services).toEqual([
      {
        name: 'api',
        evidence: 'docker-compose.yml:5',
        build: 'api',
        ports: [
          { host: 4001, container: 3000 },
          { host: 4002, container: 3001 },
          { host: 9100, container: 9100 },
          { host: 9229, container: 9229 },
        ],
        dependsOn: ['cache', 'db'],
        talksTo: ['cache', 'db', 'search'],
        env: [
          'DATABASE_URL',
          'FEATURE_FLAGS',
          'NODE_ENV',
          'REDIS_HOST',
          'SEARCH_URL',
          'SECRET_KEY',
        ],
      },
      {
        name: 'cache',
        evidence: 'docker-compose.yml:39',
        image: 'docker.io/library/redis:7',
        tech: 'redis',
        ports: [{ host: 6380, container: 6379 }],
        dependsOn: [],
        talksTo: [],
        env: [],
      },
      {
        name: 'db',
        evidence: 'docker-compose.yml:33',
        image: 'postgres:16-alpine',
        tech: 'postgresql',
        ports: [{ host: 5432, container: 5432 }],
        dependsOn: [],
        talksTo: [],
        env: ['POSTGRES_PASSWORD'],
      },
      {
        name: 'search',
        evidence: 'docker-compose.yml:45',
        image: 'getmeili/meilisearch:v1.8',
        tech: 'meilisearch',
        ports: [],
        dependsOn: [],
        talksTo: [],
        env: [],
      },
      {
        // Built from a git address, not a folder here: no folder is guessed.
        name: 'web',
        evidence: 'docker-compose.yml:48',
        ports: [{ host: 8080, container: 80 }],
        dependsOn: [],
        talksTo: [],
        env: [],
      },
      {
        name: 'worker',
        evidence: 'docker-compose.yml:24',
        build: 'worker',
        ports: [],
        dependsOn: ['cache'],
        talksTo: ['cache'],
        env: ['LOG_LEVEL', 'QUEUE_URL'],
      },
    ]);
  });

  it('keeps no value of any environment', async () => {
    const text = JSON.stringify(await scanProject(shop));
    for (const value of ['do-not-keep-me', 'also-secret', 'shop:', 'development', '"on"']) {
      expect(text, value).not.toContain(value);
    }
  });

  it('counts the images it knows as the project’s tech', async () => {
    const { tech } = await scanProject(shop);
    expect(tech.find((t) => t.id === 'postgresql')).toEqual({
      id: 'postgresql',
      packages: [
        { name: 'pg', versions: ['8.13.0'] },
        { name: 'postgres', versions: ['16-alpine'] },
      ],
      where: ['api/package.json', 'docker-compose.yml'],
    });
    expect(tech.find((t) => t.id === 'redis')?.packages).toEqual([
      { name: 'redis', versions: ['7'] },
    ]);
  });

  it('is the same every time', async () => {
    expect(JSON.stringify(await scanProject(shop))).toBe(JSON.stringify(await scanProject(shop)));
  });

  it('skips a file that is not YAML, or that is made to explode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-compose-'));
    made.push(dir);
    const bomb = [
      'a: &a ["x","x","x","x","x","x","x","x","x"]',
      ...'bcdefgh'
        .split('')
        .map((c, i) => `${c}: &${c} [${Array(9).fill(`*${'abcdefgh'[i]}`).join(',')}]`),
      'services: { boom: { image: postgres, environment: { X: *h } } }',
    ].join('\n');
    await writeFile(join(dir, 'compose.yaml'), bomb);
    await writeFile(join(dir, 'docker-compose.dev.yml'), 'services: [unclosed');
    const result = await scanProject(dir);
    expect(result.services).toEqual([]);
  });
});

describe('reading a Compose file', () => {
  it('knows Compose files by name', () => {
    for (const name of [
      'compose.yaml',
      'docker-compose.yml',
      'infra/docker-compose.dev.yml',
      'compose.override.yaml',
    ]) {
      expect(isComposeFile(name), name).toBe(true);
    }
    for (const name of [
      'composer.json',
      'my-compose.yml',
      'compose.json',
      'docker-compose.yml.bak',
    ]) {
      expect(isComposeFile(name), name).toBe(false);
    }
  });

  it('fills in defaults, and drops what only the environment could say', () => {
    expect(interpolate('${PORT:-3000}:3000')).toBe('3000:3000');
    expect(interpolate('${PORT-80}')).toBe('80');
    expect(interpolate('$$HOME')).toBe('$HOME');
    expect(interpolate('${PORT}:3000')).toBeUndefined();
    expect(interpolate('pg://u:${PASS}@db/x', '')).toBe('pg://u:@db/x');
  });

  it('reads published ports in every form, leaving out ports with no fixed host port', () => {
    expect(
      portsOf([
        '80:8080',
        '127.0.0.1:5000:5000/udp',
        '[::1]:6000:6000',
        '9000-9002:9000-9002',
        '3000',
        3001,
        { target: 5432, published: 5433 },
        { target: 5432 },
        '70000:1',
      ]),
    ).toEqual([
      { host: 80, container: 8080 },
      { host: 5000, container: 5000 },
      { host: 6000, container: 6000 },
      { host: 9000, container: 9000 },
      { host: 5433, container: 5432 },
    ]);
  });

  it('names an image without its registry and tag', () => {
    expect(imageParts('postgres:16')).toEqual({ name: 'postgres', tag: '16' });
    expect(imageParts('docker.io/library/redis:latest')).toEqual({ name: 'redis' });
    expect(imageParts('localhost:5000/team/api:2.1')).toEqual({
      name: 'localhost:5000/team/api',
      tag: '2.1',
    });
    expect(imageParts('bitnami/postgresql@sha256:abc123')).toEqual({ name: 'bitnami/postgresql' });
  });

  it('finds host names in URLs, host:port pairs and whole values', () => {
    expect(hostsIn('postgres://user:${PASS}@db:5432/app').sort()).toEqual(['db']);
    expect(hostsIn('redis://cache:6379/0')).toEqual(['cache']);
    expect(hostsIn('search:7700')).toEqual(['search']);
    expect(hostsIn('cache')).toEqual(['cache']);
    expect(hostsIn('hello world')).toEqual([]);
  });
});
