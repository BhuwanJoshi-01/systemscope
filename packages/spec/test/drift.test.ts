import { describe, expect, it } from 'vitest';
import { endpointId, fingerprint } from '../src/drift.ts';

describe('endpointId', () => {
  it.each([
    ['GET', '/v1/users', 'v1.users.list'],
    ['GET', '/v1/users/{id}', 'v1.users.get'],
    ['POST', '/orders', 'orders.create'],
    ['PATCH', '/orders/{id}', 'orders.update'],
    ['DELETE', '/orders/{id}', 'orders.delete'],
    ['PUT', '/settings', 'settings.replace'],
    ['ALL', '/files/{*}', 'files.any'],
    ['GET', '/health', 'health'],
    ['GET', '/status', 'status'],
    ['POST', '/v1/auth/login', 'v1.auth.login'],
    ['DELETE', '/v1/auth/session', 'v1.auth.session.delete'],
    ['GET', '/', 'root'],
    ['POST', '/', 'root.create'],
    ['GET', '/2fa/codes', 'r2fa.codes.list'],
    ['GET', '/Weird Path!/x', 'weird-path.x'],
  ])('%s %s is %s', (method, path, id) => {
    expect(endpointId(method, path)).toBe(id);
  });

  it('never repeats an id that is taken', () => {
    expect(endpointId('GET', '/users', new Set(['users.list', 'users.list-2']))).toBe(
      'users.list-3',
    );
  });
});

describe('fingerprint', () => {
  it('is short, stable and different for different facts', () => {
    expect(fingerprint('a', 'b')).toMatch(/^[0-9a-f]{12}$/);
    expect(fingerprint('a', 'b')).toBe(fingerprint('a', 'b'));
    expect(fingerprint('a', 'b')).not.toBe(fingerprint('a', 'c'));
    expect(fingerprint('ab')).not.toBe(fingerprint('a', 'b'));
  });
});
