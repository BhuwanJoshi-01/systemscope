import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { scanProject } from '../src/scan/scan.ts';

const shop = fileURLToPath(new URL('./fixtures/scan/kubernetes', import.meta.url));
const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe('Kubernetes manifests in a scan', () => {
  it('reads the workloads they run, the Services that reach them and the routes to them', async () => {
    const { workloads } = await scanProject(shop);
    expect(workloads).toEqual([
      {
        name: 'api',
        kind: 'Deployment',
        evidence: 'k8s/api.yaml:1',
        namespace: 'shop',
        images: ['ghcr.io/acme/shop-api:1.4.0'],
        services: ['api'],
        // db by its whole cluster name, cache by its short one.
        talksTo: ['cache', 'db'],
        env: ['DATABASE_URL', 'REDIS_HOST', 'SECRET_KEY'],
        routes: ['shop.example.com/api'],
      },
      {
        name: 'cache',
        kind: 'Deployment',
        evidence: 'k8s/stores.yaml:21',
        namespace: 'shop',
        images: ['redis:7-alpine'],
        tech: 'redis',
        services: ['cache'],
        talksTo: [],
        env: [],
        routes: [],
      },
      {
        name: 'db',
        kind: 'StatefulSet',
        evidence: 'k8s/stores.yaml:1',
        namespace: 'shop',
        images: ['postgres:16'],
        tech: 'postgresql',
        services: ['db'],
        talksTo: [],
        env: ['POSTGRES_PASSWORD'],
        routes: [],
      },
      {
        name: 'nightly',
        kind: 'CronJob',
        evidence: 'k8s/web.yaml:15',
        namespace: 'shop',
        images: ['ghcr.io/acme/jobs:2'],
        services: [],
        talksTo: ['cache'],
        env: ['QUEUE'],
        routes: [],
      },
      {
        name: 'web',
        kind: 'Deployment',
        evidence: 'k8s/web.yaml:1',
        namespace: 'shop',
        images: ['nginx:1.27'],
        tech: 'nginx',
        services: ['web'],
        talksTo: [],
        env: [],
        routes: ['shop.example.com/'],
      },
    ]);
  });

  it('keeps no value of any environment, and skips Helm templates and other YAML', async () => {
    const result = await scanProject(shop);
    const text = JSON.stringify(result);
    for (const value of ['not-for-the-map', 'also-not-for-the-map', 'shop:', 'Release']) {
      expect(text, value).not.toContain(value);
    }
    expect(result.workloads.map((w) => w.evidence)).not.toContain(
      expect.stringContaining('charts/'),
    );
  });

  it('counts the images it knows as the project’s tech', async () => {
    const { tech } = await scanProject(shop);
    expect(tech.map((t) => [t.id, t.where])).toEqual([
      ['nginx', ['k8s/web.yaml']],
      ['postgresql', ['k8s/stores.yaml']],
      ['redis', ['k8s/stores.yaml']],
    ]);
  });

  it('matches Services to workloads only in their own namespace, by every selector label', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-k8s-'));
    made.push(dir);
    await writeFile(
      join(dir, 'all.yaml'),
      [
        'apiVersion: apps/v1',
        'kind: Deployment',
        'metadata: { name: a, namespace: one }',
        'spec: { template: { metadata: { labels: { app: a, tier: x } }, spec: { containers: [{ name: a, image: a }] } } }',
        '---',
        'apiVersion: v1',
        'kind: Service',
        'metadata: { name: same-ns, namespace: one }',
        'spec: { selector: { app: a } }',
        '---',
        'apiVersion: v1',
        'kind: Service',
        'metadata: { name: other-ns, namespace: two }',
        'spec: { selector: { app: a } }',
        '---',
        'apiVersion: v1',
        'kind: Service',
        'metadata: { name: other-labels, namespace: one }',
        'spec: { selector: { app: a, tier: y } }',
        '---',
        'apiVersion: v1',
        'kind: Service',
        'metadata: { name: no-selector, namespace: one }',
        'spec: {}',
        '',
      ].join('\n'),
    );
    const { workloads } = await scanProject(dir);
    expect(workloads[0]?.services).toEqual(['same-ns']);
  });

  it('skips a document that is not YAML, or that is made to explode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ss-k8s-'));
    made.push(dir);
    const bomb = [
      'apiVersion: v1',
      'kind: ConfigMap',
      'metadata: { name: boom }',
      'a: &a ["x","x","x","x","x","x","x","x","x"]',
      ...'bcdefgh'
        .split('')
        .map((c, i) => `${c}: &${c} [${Array(9).fill(`*${'abcdefgh'[i]}`).join(',')}]`),
      '---',
      'apiVersion: apps/v1',
      'kind: Deployment',
      'metadata: { name: still-read }',
      'spec: { template: { spec: { containers: [{ name: a, image: "redis:7" }] } } }',
    ].join('\n');
    await writeFile(join(dir, 'bomb.yaml'), bomb);
    await writeFile(join(dir, 'broken.yaml'), 'apiVersion: v1\nkind: Service\nmetadata: [unclosed');
    const { workloads } = await scanProject(dir);
    expect(workloads.map((w) => [w.name, w.tech])).toEqual([['still-read', 'redis']]);
  });
});
