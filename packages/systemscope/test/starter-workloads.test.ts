import type { ScanWorkload } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { workloadsAsServices } from '../src/scan/starter.ts';

const workload = (over: Partial<ScanWorkload> & { name: string }): ScanWorkload => ({
  kind: 'Deployment',
  evidence: `k8s/${over.name}.yaml:1`,
  images: [],
  services: [],
  talksTo: [],
  env: [],
  routes: [],
  ...over,
});

describe('Kubernetes workloads, read as Compose services', () => {
  it('names the workload behind each Service, and the folder a workload is built from', () => {
    const services = workloadsAsServices(
      [
        workload({
          name: 'orders',
          images: ['ghcr.io/acme/orders:1'],
          services: ['orders-svc'],
          talksTo: ['pg'],
        }),
        workload({
          name: 'database',
          images: ['postgres:16'],
          tech: 'postgresql',
          services: ['pg'],
        }),
        workload({
          name: 'web',
          talksTo: ['orders-svc', 'web-svc', 'elsewhere'],
          services: ['web-svc'],
        }),
      ],
      [
        { path: 'services/orders', name: '@shop/orders' },
        { path: 'apps/storefront', name: 'web' },
      ],
    );
    expect(services).toEqual([
      {
        name: 'orders',
        evidence: 'k8s/orders.yaml:1',
        image: 'ghcr.io/acme/orders:1',
        build: 'services/orders',
        ports: [],
        dependsOn: [],
        talksTo: ['database'],
        env: [],
      },
      {
        name: 'database',
        evidence: 'k8s/database.yaml:1',
        image: 'postgres:16',
        tech: 'postgresql',
        ports: [],
        dependsOn: [],
        talksTo: [],
        env: [],
      },
      {
        // Its own Service is not something it talks to; a name no Service has is kept as is.
        name: 'web',
        evidence: 'k8s/web.yaml:1',
        build: 'apps/storefront',
        ports: [],
        dependsOn: [],
        talksTo: ['elsewhere', 'orders'],
        env: [],
      },
    ]);
  });
});
