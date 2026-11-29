import { readFileSync } from 'node:fs';
import { Manifest } from '@systemscope/spec';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { hostOf, reachCovers, reachOf } from '../src/trust/reach.ts';

const demo = Manifest.parse(
  parse(
    readFileSync(new URL('../../../examples/demo-shop/systemscope.yaml', import.meta.url), 'utf8'),
  ),
);

const manifest = Manifest.parse({
  version: 1,
  name: 'reach',
  nodes: {
    api: { kind: 'service' },
    db: { kind: 'database' },
    pay: { kind: 'external', hosts: ['API.Payments.example'] },
  },
  environments: {
    local: {
      urls: { api: 'http://127.0.0.1:4401' },
      connections: { db: '${env:DATABASE_URL}' },
      dotenv: ['.env.local'],
      hosts: ['cdn.example.com'],
    },
    staging: { urls: { api: 'https://${vars.region}.api.example.com' } },
  },
  auth: {
    admin: {
      type: 'login',
      steps: [
        {
          call: 'api:POST /login',
          body: {
            email: '${file:secrets/admin.json#/email}',
            code: '${totp:file:~/keys/admin.txt}',
            password: '${env:ADMIN_PASSWORD}',
          },
          extract: { token: '$.token' },
        },
      ],
      apply: { header: 'Authorization', value: 'Bearer ${token}' },
    },
    machine: {
      type: 'oauth2',
      tokenUrl: 'https://auth.example.com/oauth/token',
      clientId: '${env:CLIENT_ID}',
      clientSecret: '${env:CLIENT_SECRET}',
    },
  },
});

describe('reachOf', () => {
  it('lists every host, hidden address, file and variable', () => {
    expect(reachOf(manifest, '/work/shop')).toEqual({
      projectRoot: '/work/shop',
      hosts: ['127.0.0.1:4401', 'api.payments.example', 'auth.example.com', 'cdn.example.com'],
      hiddenAddresses: [
        'api (staging): https://${vars.region}.api.example.com',
        'db (local): ${env:DATABASE_URL}',
      ],
      files: ['.env.local', 'secrets/admin.json', '~/keys/admin.txt'],
      envVars: ['ADMIN_PASSWORD', 'CLIENT_ID', 'CLIENT_SECRET', 'DATABASE_URL'],
    });
  });

  it('describes the demo shop', () => {
    const reach = reachOf(demo, '/work/demo');
    expect(reach.hosts).toContain('127.0.0.1:4401');
    expect(reach.hosts).toContain('api.staging.demo-shop.example');
    expect(reach.envVars).toEqual(['DEMO_ADMIN_TOKEN', 'DEMO_PASSWORD']);
  });
});

describe('hostOf', () => {
  it('keeps host and port, drops credentials and paths', () => {
    expect(hostOf('postgres://user:pw@DB.example.com:5432/shop')).toBe('db.example.com:5432');
    expect(hostOf('redis://127.0.0.1:6379')).toBe('127.0.0.1:6379');
    expect(hostOf('https://api.example.com/v1')).toBe('api.example.com');
    expect(hostOf('not a url')).toBeUndefined();
  });
});

describe('reachCovers', () => {
  it('needs every host, address, file and variable of the narrower reach', () => {
    const base = reachOf(manifest, '/work/shop');
    expect(reachCovers(base, base)).toBe(true);
    expect(reachCovers(base, { ...base, hosts: base.hosts.slice(1) })).toBe(true);
    expect(reachCovers(base, { ...base, hosts: [...base.hosts, 'evil.example'] })).toBe(false);
    expect(reachCovers(base, { ...base, files: ['~/.ssh/id_ed25519'] })).toBe(false);
  });

  it('needs the same project folder: the same names there are other files', () => {
    const base = reachOf(manifest, '/work/shop');
    expect(reachCovers(base, { ...base, projectRoot: '/work' })).toBe(false);
    // Trust saved before the folder was part of it covers nothing, so it asks again.
    const { projectRoot: _old, ...saved } = base;
    expect(reachCovers(saved as typeof base, base)).toBe(false);
  });
});
