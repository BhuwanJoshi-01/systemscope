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

  it('lists the folders that have a dependency file, with the names they give themselves', () => {
    expect(result.modules).toEqual([
      { path: 'api', files: ['package.json'] },
      { path: 'ml', files: ['pyproject.toml', 'requirements.txt'], name: 'ml' },
      { path: 'svc', files: ['go.mod'], name: 'example.com/svc' },
      { path: 'web', files: ['package.json'] },
    ]);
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

describe('JVM, Ruby, PHP, .NET, Rust and Dart projects', () => {
  let other: ScanResult;
  let otherDir = '';
  const OTHER: Record<string, string> = {
    'orders/pom.xml': [
      '<project>',
      '  <parent>',
      '    <groupId>org.springframework.boot</groupId>',
      '    <artifactId>spring-boot-starter-parent</artifactId>',
      '    <version>3.3.2</version>',
      '  </parent>',
      '  <properties><java.version>21</java.version></properties>',
      '  <dependencies>',
      '    <dependency>',
      '      <groupId>org.springframework.boot</groupId>',
      '      <artifactId>spring-boot-starter-web</artifactId>',
      '    </dependency>',
      '    <dependency>',
      '      <groupId>org.postgresql</groupId>',
      '      <artifactId>postgresql</artifactId>',
      '      <version>${postgres.version}</version>',
      '    </dependency>',
      '    <dependency>',
      '      <groupId>org.mongodb</groupId>',
      '      <artifactId>mongodb-driver-sync</artifactId>',
      '      <version>5.1.0</version>',
      '    </dependency>',
      '  </dependencies>',
      '</project>',
    ].join('\n'),
    'billing/build.gradle.kts': [
      'plugins { id("org.springframework.boot") version "3.2.5" }',
      'java { toolchain { languageVersion = JavaLanguageVersion.of(17) } }',
      'dependencies {',
      '  implementation("org.apache.kafka:kafka-clients:3.7.0")',
      "  implementation 'com.stripe:stripe-java:26.0.0'",
      '}',
    ].join('\n'),
    'shop/Gemfile': "ruby '3.3.0'\ngem 'rails', '~> 7.1'\ngem 'sidekiq'\ngem 'pg'\ngem 'devise'\n",
    'shop/Gemfile.lock':
      'GEM\n  specs:\n    pg (1.5.6)\n    rails (7.1.3.4)\n    sidekiq (7.2.4)\n',
    'blog/composer.json': JSON.stringify({
      require: { php: '^8.2', 'laravel/framework': '^11.0', 'predis/predis': '^2.2' },
    }),
    'Api/Api.csproj': [
      '<Project Sdk="Microsoft.NET.Sdk.Web">',
      '  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>',
      '  <ItemGroup>',
      '    <PackageReference Include="Npgsql.EntityFrameworkCore.PostgreSQL" Version="8.0.4" />',
      '    <PackageReference Include="StackExchange.Redis" Version="2.8.0" />',
      '  </ItemGroup>',
      '</Project>',
    ].join('\n'),
    'engine/Cargo.toml': [
      '[package]',
      'name = "engine"',
      'rust-version = "1.78"',
      '',
      '[dependencies]',
      'axum = "0.7.5"',
      'tonic = { version = "0.12", features = ["tls"] }',
      'serde = "1"',
    ].join('\n'),
    'app/pubspec.yaml': [
      'name: app',
      'environment:',
      "  sdk: '>=3.3.0 <4.0.0'",
      'dependencies:',
      '  flutter:',
      '    sdk: flutter',
      '  supabase_flutter: ^2.5.0',
      '  http: ^1.2.0',
    ].join('\n'),
  };

  beforeAll(async () => {
    otherDir = await mkdtemp(join(tmpdir(), 'ss-scan-tech-more-'));
    for (const [path, content] of Object.entries(OTHER)) {
      await mkdir(dirname(join(otherDir, path)), { recursive: true });
      await writeFile(join(otherDir, path), content);
    }
    other = await scanProject(otherDir);
  });
  afterAll(() => rm(otherDir, { recursive: true, force: true }));

  const found = (id: string) => other.tech.find((t) => t.id === id);

  it('names the parts of each project', () => {
    expect(other.tech.map((t) => t.id)).toEqual([
      'aspnet',
      'axum',
      'flutter',
      'grpc',
      'kafka',
      'laravel',
      'mongodb',
      'postgresql',
      'rails',
      'redis',
      'sidekiq',
      'spring',
      'stripe',
      'supabase',
    ]);
  });

  it('keeps the versions each file gives, and never a property as a version', () => {
    expect(found('spring')?.packages).toEqual([
      { name: 'org.springframework.boot', versions: ['3.2.5'] },
      { name: 'org.springframework.boot:spring-boot-starter-parent', versions: ['3.3.2'] },
      { name: 'org.springframework.boot:spring-boot-starter-web', versions: [] },
    ]);
    expect(found('postgresql')?.packages).toEqual([
      { name: 'Npgsql.EntityFrameworkCore.PostgreSQL', versions: ['8.0.4'] },
      { name: 'org.postgresql:postgresql', versions: [] },
      { name: 'pg', versions: ['1.5.6'] },
    ]);
    expect(found('rails')?.packages).toEqual([{ name: 'rails', versions: ['7.1.3.4', '~>7.1'] }]);
    expect(found('rails')?.where).toEqual(['shop/Gemfile', 'shop/Gemfile.lock']);
    expect(found('laravel')?.packages).toEqual([{ name: 'laravel/framework', versions: ['11.0'] }]);
    expect(found('axum')?.packages).toEqual([{ name: 'axum', versions: ['0.7.5'] }]);
    expect(found('grpc')?.packages).toEqual([{ name: 'tonic', versions: ['0.12'] }]);
    expect(found('flutter')?.where).toEqual(['app/pubspec.yaml']);
    expect(found('supabase')?.packages).toEqual([
      { name: 'supabase_flutter', versions: ['2.5.0'] },
    ]);
  });

  it('reads the runtimes each ecosystem asks for', () => {
    expect(other.runtimes.map((r) => [r.id, r.versions])).toEqual([
      ['dart', ['>=3.3.0<4.0.0']],
      ['dotnet', ['8.0']],
      ['java', ['17', '21']],
      ['php', ['^8.2']],
      ['ruby', ['3.3.0']],
      ['rust', ['1.78']],
    ]);
  });
});

describe('pyproject.toml', () => {
  it('reads the whole dependency list, with extras, comments, ranges and markers', async () => {
    const pyDir = await mkdtemp(join(tmpdir(), 'ss-scan-pyproject-'));
    try {
      await writeFile(
        join(pyDir, 'pyproject.toml'),
        [
          '[project]  # the service',
          'name = "app"',
          'dependencies = [',
          '    "fastapi[standard]>=0.141.1,<1.0.0",',
          '    # "flask>=3", commented out',
          "    'psycopg[binary]<4.0.0,>=3.3.6',",
          '    "redis>=5 ; python_version >= \'3.9\'",',
          '    "celery~=5.4",',
          ']',
          '',
          '[tool.hatch.envs.default]',
          'dependencies = ["django>=5"]',
        ].join('\n'),
      );
      const scan = await scanProject(pyDir);
      expect(
        scan.tech.map((t) => [t.id, t.packages.map((p) => `${p.name} ${p.versions}`)]),
      ).toEqual([
        ['celery', ['celery 5.4']],
        ['fastapi', ['fastapi >=0.141.1']],
        ['postgresql', ['psycopg >=3.3.6']],
        ['redis', ['redis >=5']],
      ]);
    } finally {
      await rm(pyDir, { recursive: true, force: true });
    }
  });
});

describe('dependency files of tests', () => {
  it('leaves out the tooling of tests and the projects in their fixtures', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'ss-scan-tech-tests-'));
    try {
      const files: Record<string, string> = {
        'package.json': JSON.stringify({ dependencies: { express: '^5.1.0' } }),
        'test/fixtures/rails/Gemfile': 'gem "sidekiq", "~> 8.0"\n',
        'e2e/package.json': JSON.stringify({ devDependencies: { '@playwright/test': '1.55.0' } }),
        'tests/requirements.txt': 'fastapi==0.115.0\n',
      };
      for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(testDir, path)), { recursive: true });
        await writeFile(join(testDir, path), content);
      }
      const scan = await scanProject(testDir);
      expect(scan.tech.map((t) => t.id)).toEqual(['express']);
      expect(scan.modules.map((m) => m.path)).toEqual(['.']);
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  });
});
