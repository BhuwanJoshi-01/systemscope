import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { ScanResult } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanProject } from '../src/scan/scan.ts';
import { cleanVersion } from '../src/scan/tech.ts';

let dir = '';
let result: ScanResult;

const FILES: Record<string, string> = {
  'web/package.json': JSON.stringify({
    dependencies: { react: '18.3.1', vite: '^5.4.0', '@auth0/auth0-react': '^2.2.0' },
    devDependencies: { typescript: '^5.6.0' },
  }),
  'api/package.json': JSON.stringify({
    dependencies: {
      express: '^4.21.2',
      pg: '~8.13.0',
      ioredis: '^5.4.1',
      bullmq: 'latest',
      'left-pad': '1.3.0',
    },
    engines: { node: '>= 20' },
  }),
  'api/.nvmrc': 'v20.11.1\n',
  'api/Dockerfile':
    'FROM --platform=linux/amd64 node:20-alpine AS build\nRUN npm ci\nFROM docker.io/library/node:20.11-slim\n',
  'ml/requirements.txt':
    '# serving\nfastapi==0.110.0\ncelery[redis]>=5.3,<6\npsycopg2-binary\n-r more.txt\nnumpy==1.26.4\n',
  'ml/pyproject.toml': [
    '[project]',
    'name = "ml"',
    'requires-python = ">=3.11"',
    'dependencies = [',
    '  "Django>=5.0",',
    '  "stripe",',
    ']',
    '',
    '[tool.poetry.dependencies]',
    'python = "^3.11"',
    'openai = "^1.40"',
    'anthropic = { version = "0.34.0", optional = true }',
  ].join('\n'),
  'ml/.python-version': '3.12.4\n',
  'ml/Dockerfile.worker': 'FROM python:3.12-slim\n',
  'svc/go.mod': [
    'module example.com/svc',
    '',
    'go 1.22',
    '',
    'require github.com/gin-gonic/gin v1.10.0',
    '',
    'require (',
    '\tgithub.com/jackc/pgx/v5 v5.6.0',
    '\tgithub.com/redis/go-redis/v9 v9.5.1 // indirect',
    '\tgolang.org/x/text v0.16.0',
    ')',
  ].join('\n'),
  '.tool-versions': 'nodejs 20.11.1\ngolang 1.22.3 # pinned\n',
  'node_modules/express/package.json': JSON.stringify({ dependencies: { koa: '1.0.0' } }),
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ss-scan-tech-'));
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  result = await scanProject(dir);
});

afterAll(() => rm(dir, { recursive: true, force: true }));

const tech = (id: string) => result.tech.find((t) => t.id === id);

describe('the tech a project uses', () => {
  it('names frameworks, datastores, queues and services from npm, PyPI and Go', () => {
    expect(result.tech.map((t) => t.id)).toEqual([
      'anthropic',
      'auth0',
      'bullmq',
      'celery',
      'django',
      'express',
      'fastapi',
      'gin',
      'openai',
      'postgresql',
      'react',
      'redis',
      'stripe',
      'vite',
    ]);
  });

  it('keeps each package with the versions declared for it, and where', () => {
    expect(tech('express')).toEqual({
      id: 'express',
      packages: [{ name: 'express', versions: ['4.21.2'] }],
      where: ['api/package.json'],
    });
    // A version belongs to its package: pg 8.13.0 is the client, not PostgreSQL itself.
    expect(tech('postgresql')).toEqual({
      id: 'postgresql',
      packages: [
        { name: 'github.com/jackc/pgx/v5', versions: ['5.6.0'] },
        { name: 'pg', versions: ['8.13.0'] },
        { name: 'psycopg2-binary', versions: [] },
      ],
      where: ['api/package.json', 'ml/requirements.txt', 'svc/go.mod'],
    });
    const versions = (id: string) => tech(id)?.packages.flatMap((p) => p.versions);
    expect(versions('celery')).toEqual(['>=5.3']);
    expect(versions('bullmq')).toEqual([]);
    expect(versions('fastapi')).toEqual(['0.110.0']);
    expect(tech('django')).toMatchObject({
      packages: [{ name: 'django', versions: ['>=5.0'] }],
      where: ['ml/pyproject.toml'],
    });
    expect(versions('openai')).toEqual(['>=1.40']);
    expect(versions('anthropic')).toEqual(['0.34.0']);
    expect(tech('auth0')?.packages.map((p) => p.name)).toEqual(['@auth0/auth0-react']);
    expect(versions('gin')).toEqual(['1.10.0']);
    // go-redis is only an indirect requirement of svc: a dependency of a dependency.
    expect(tech('redis')?.where).toEqual(['api/package.json']);
  });

  it('leaves out libraries that name no part of a system, and dependency folders', () => {
    expect(result.tech.flatMap((t) => t.packages.map((p) => p.name))).not.toContain('left-pad');
    expect(tech('koa')).toBeUndefined();
  });

  it('reads the runtimes a project asks for', () => {
    expect(result.runtimes).toEqual([
      {
        id: 'go',
        versions: ['1.22', '1.22.3'],
        where: ['.tool-versions', 'svc/go.mod'],
      },
      {
        id: 'node',
        versions: ['20', '20.11', '20.11.1', '>=20'],
        where: ['.tool-versions', 'api/.nvmrc', 'api/Dockerfile', 'api/package.json'],
      },
      {
        id: 'python',
        versions: ['3.12', '3.12.4', '>=3.11'],
        where: ['ml/.python-version', 'ml/Dockerfile.worker', 'ml/pyproject.toml'],
      },
    ]);
  });
});

describe('cleanVersion', () => {
  it.each([
    ['^4.21.2', '4.21.2'],
    ['~8.13.0', '8.13.0'],
    ['v1.10.0', '1.10.0'],
    ['1.0.0-beta.2', '1.0.0-beta.2'],
    ['>= 5', '>=5'],
    ['workspace:*', undefined],
    ['latest', undefined],
    ['git+https://example.com/x.git', undefined],
    [undefined, undefined],
  ])('%s gives %s', (raw, version) => {
    expect(cleanVersion(raw)).toBe(version);
  });
});
