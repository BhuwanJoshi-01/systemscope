import { describe, expect, it } from 'vitest';
import { Environment, environmentPolicy } from '../src/schema/environment.ts';

describe('Environment', () => {
  it('accepts urls, connections, secrets and safety settings', () => {
    const result = Environment.safeParse({
      kind: 'staging',
      label: 'Staging',
      urls: { api: 'https://api.staging.example.com' },
      connections: { db: '${env:DATABASE_URL}' },
      dotenv: ['.env.staging'],
      vars: { tenant: 'demo', page_size: 20 },
      auth: { admin: { type: 'bearer', token: '${env:STAGING_TOKEN}' } },
      hosts: ['cdn.example.com'],
      readOnly: true,
      confirm: 'all',
      limits: { rps: 20, concurrency: 5, duration: '1m' },
      allowLoad: false,
      propagateTrace: true,
      tls: { insecure: false },
    });
    expect(result.success).toBe(true);
  });

  it('rejects bad node ids, var names and confirm modes', () => {
    expect(Environment.safeParse({ urls: { 'My API': 'http://x' } }).success).toBe(false);
    expect(Environment.safeParse({ vars: { 'page-size': 20 } }).success).toBe(false);
    expect(Environment.safeParse({ confirm: 'sometimes' }).success).toBe(false);
    expect(Environment.safeParse({ kind: 'prod' }).success).toBe(false);
  });
});

describe('environmentPolicy', () => {
  it('locks production and makes it read-only by default', () => {
    expect(environmentPolicy({ kind: 'production' })).toEqual({
      readOnly: true,
      locked: true,
      confirm: 'mutating',
      allowLoad: false,
      propagateTrace: false,
    });
  });
  it('lets explicit settings win', () => {
    expect(environmentPolicy({ kind: 'production', locked: false, allowLoad: true }).locked).toBe(
      false,
    );
  });
  it('asks before mutating everywhere except local', () => {
    expect(environmentPolicy({ kind: 'local' }).confirm).toBe('none');
    expect(environmentPolicy({ kind: 'staging' }).confirm).toBe('mutating');
    expect(environmentPolicy({}).confirm).toBe('mutating');
  });
  it('sends trace context on this machine only, unless set', () => {
    expect(environmentPolicy({ kind: 'local' }).propagateTrace).toBe(true);
    expect(environmentPolicy({ kind: 'staging' }).propagateTrace).toBe(false);
    expect(environmentPolicy({}).propagateTrace).toBe(false);
    expect(environmentPolicy({ kind: 'staging', propagateTrace: true }).propagateTrace).toBe(true);
    expect(environmentPolicy({ kind: 'local', propagateTrace: false }).propagateTrace).toBe(false);
  });
  it('leaves load permission to the hosts unless set', () => {
    expect(environmentPolicy({ kind: 'local' }).allowLoad).toBe('auto');
    expect(environmentPolicy({ kind: 'staging', allowLoad: true }).allowLoad).toBe(true);
  });
});
