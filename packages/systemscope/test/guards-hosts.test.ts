import { describe, expect, it } from 'vitest';
import {
  HostAllowlist,
  isBlockedAddress,
  isBlockedHost,
  isThisMachine,
  normalizeHost,
  resolveForLoad,
} from '../src/guards/hosts.ts';

const allow = new HostAllowlist([
  'http://127.0.0.1:4401',
  'https://api.staging.example.com',
  'postgres://user:pw@db.internal/shop',
  'redis://127.0.0.1:6379',
  'cdn.example.com',
  'payments.example:8443',
  '[::1]:7000',
]);
const ok = (url: string) => allow.check(url).ok;

describe('HostAllowlist', () => {
  it('allows the exact host and port of each URL, with default ports filled in', () => {
    expect(ok('http://127.0.0.1:4401/orders')).toBe(true);
    expect(ok('https://api.staging.example.com/v1')).toBe(true);
    expect(ok('https://api.staging.example.com:443/v1')).toBe(true);
    expect(ok('tcp://db.internal:5432')).toBe(true);
    expect(ok('redis://127.0.0.1:6379')).toBe(true);
    expect(ok('http://[::1]:7000/')).toBe(true);
  });

  it('refuses other ports on hosts that came from URLs', () => {
    expect(ok('http://127.0.0.1:22')).toBe(false);
    expect(ok('http://api.staging.example.com')).toBe(false);
    expect(ok('https://payments.example')).toBe(false);
  });

  it('lets a bare host name use any port', () => {
    expect(ok('https://cdn.example.com/a.js')).toBe(true);
    expect(ok('http://CDN.Example.com.:8080/')).toBe(true);
  });

  it('refuses hosts that are not listed, saying how to allow them', () => {
    const verdict = allow.check('https://evil.example/collect');
    expect(verdict).toEqual({
      ok: false,
      reason: 'not-allowed',
      message:
        "evil.example:443 is not one of this environment's hosts. To allow it, add it to the environment's urls, connections or hosts.",
    });
  });

  it('never calls metadata or link-local addresses, even when listed', () => {
    const risky = new HostAllowlist([
      'http://169.254.169.254',
      'http://metadata.google.internal',
      '100.100.100.200',
    ]);
    for (const url of [
      'http://169.254.169.254/latest/meta-data/',
      'http://169.254.170.2/v2/credentials',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://METADATA.GOOGLE.INTERNAL./x',
      'http://100.100.100.200/latest/meta-data',
      'http://[fd00:ec2::254]/latest/meta-data/',
      'http://[fd00:ec2::23]/v1/credentials',
      'http://[fd20:ce::254]/computeMetadata/v1/',
      'http://[fe80::1]/',
      'http://[::ffff:169.254.169.254]/',
    ]) {
      const verdict = risky.check(url);
      expect(verdict.ok, url).toBe(false);
      if (!verdict.ok) expect(verdict.reason, url).toBe('blocked-address');
    }
  });

  it('reports bad URLs', () => {
    expect(allow.check('not a url')).toMatchObject({ ok: false, reason: 'bad-url' });
  });

  it('lists what it allows', () => {
    expect(allow.list()).toEqual([
      '127.0.0.1:4401',
      '127.0.0.1:6379',
      '[::1]:7000',
      'api.staging.example.com:443',
      'cdn.example.com',
      'db.internal:5432',
      'payments.example:8443',
    ]);
  });
});

describe('isBlockedAddress', () => {
  it.each([
    ['169.254.169.254', true],
    ['169.254.170.2', true],
    ['::ffff:169.254.169.254', true],
    ['::ffff:a9fe:a9fe', true],
    ['fd00:ec2::254', true],
    ['fd00:ec2::23', true],
    ['fd20:ce::254', true],
    ['fe80::abcd', true],
    ['127.0.0.1', false],
    ['10.0.0.5', false],
    ['192.168.1.10', false],
    ['::1', false],
    ['::ffff:127.0.0.1', false],
    ['example.com', false],
  ])('%s blocked: %s', (address, blocked) => {
    expect(isBlockedAddress(address)).toBe(blocked);
  });

  it('knows metadata host names', () => {
    expect(isBlockedHost('metadata.google.internal.')).toBe(true);
    expect(isBlockedHost('instance-data')).toBe(true);
    expect(isBlockedHost('metadata.example.com')).toBe(false);
  });

  it('normalizes hosts', () => {
    expect(normalizeHost('[::1]')).toBe('::1');
    expect(normalizeHost('API.Example.COM.')).toBe('api.example.com');
  });
});

describe('where a load goes', () => {
  it('knows this machine by its very name or address', () => {
    for (const host of ['localhost', 'api.localhost', '127.0.0.1', '127.8.9.1', '[::1]', '::1']) {
      expect(isThisMachine(host), host).toBe(true);
    }
    for (const host of ['10.0.0.5', '192.168.1.10', 'api', 'loadtarget.example', '0.0.0.0']) {
      expect(isThisMachine(host), host).toBe(false);
    }
  });

  it('looks a host up once, and says whether all of it is private', async () => {
    const answers: Record<string, { address: string; family: number }[]> = {
      api: [{ address: '172.18.0.4', family: 4 }],
      mixed: [
        { address: '10.0.0.5', family: 4 },
        { address: '93.184.216.34', family: 4 },
      ],
      gone: [],
    };
    const lookup = async (host: string) => answers[host] ?? [];
    expect(await resolveForLoad('api', lookup)).toEqual({ addresses: answers.api, private: true });
    expect((await resolveForLoad('mixed', lookup)).private).toBe(false);
    expect((await resolveForLoad('gone', lookup)).private).toBe(false);
    expect(await resolveForLoad('127.0.0.1', lookup)).toEqual({
      addresses: [{ address: '127.0.0.1', family: 4 }],
      private: true,
    });
  });
});
