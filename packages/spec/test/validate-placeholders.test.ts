import { describe, expect, it } from 'vitest';
import { Manifest, validateManifest } from '../src/index.ts';
import { detectSecretLiteral, looksRandom } from '../src/validate-placeholders.ts';

const nodes = {
  api: {
    kind: 'service',
    endpoints: {
      login: { method: 'POST', path: '/login', safe: true },
      'orders.create': { method: 'POST', path: '/orders' },
      'orders.get': { method: 'GET', path: '/orders/{id}' },
    },
  },
};

function check(input: Record<string, unknown>) {
  return validateManifest(Manifest.parse({ version: 1, name: 'shop', nodes, ...input }));
}
const codes = (input: Record<string, unknown>) => check(input).map((d) => d.code);

// Fake credentials are assembled at runtime so that no secret-shaped literal
// exists in the source: the repository's own secret scanner stays strict.
const FAKE_JWT = [
  'eyJhbGciOiJIUzI1NiJ9',
  'eyJzdWIiOiJ0ZXN0LXVzZXIifQ',
  'c2lnbmF0dXJlLW5vdC1yZWFs',
].join('.');
const FAKE_STRIPE = ['sk', 'live', '51FakeKeyForTests'].join('_');

describe('detectSecretLiteral', () => {
  it.each([
    [FAKE_JWT, 'a JSON Web Token'],
    [FAKE_STRIPE, 'a Stripe key'],
    ['AKIAIOSFODNN7EXAMPLE', 'an AWS access key'],
    ['postgres://app:hunter2@db:5432/shop', 'a password inside a URL'],
    ['-----BEGIN RSA PRIVATE KEY-----', 'a private key'],
  ])('%s is %s', (value, kind) => {
    expect(detectSecretLiteral(value)).toBe(kind);
  });

  it('flags random tokens only in secret fields', () => {
    const token = 'Bearer 9fQ2-xL7pA0zR4mK8vW1nB6tY3cE5hJd';
    expect(detectSecretLiteral(token, 'Authorization')).toBe('a token');
    expect(detectSecretLiteral(token, 'description')).toBeUndefined();
  });

  it('ignores placeholders and ordinary text', () => {
    expect(detectSecretLiteral('${env:STRIPE_KEY}')).toBeUndefined();
    expect(detectSecretLiteral('postgres://app:${env:DB_PASSWORD}@db/shop')).toBeUndefined();
    expect(detectSecretLiteral('postgres://db:5432/shop')).toBeUndefined();
    expect(detectSecretLiteral('A short description of the endpoint.', 'value')).toBeUndefined();
    expect(looksRandom('aaaaaaaaaaaaaaaaaaaaaaaa')).toBe(false);
  });
});

describe('validateManifest: placeholders and secrets', () => {
  it('accepts correct placeholder use', () => {
    expect(
      check({
        vars: { tenant: 'demo' },
        environments: { local: { vars: { page: 2 }, connections: { api: '${env:API_URL}' } } },
        auth: {
          user: {
            type: 'login',
            steps: [
              {
                call: 'api.login',
                body: { tenant: '${vars.tenant}' },
                extract: { challenge: '$.c' },
              },
              {
                call: 'api.login',
                body: { code: '${totp:env:TOTP}', c: '${challenge}' },
                extract: { token: '$.t' },
              },
            ],
            apply: { header: 'Authorization', value: 'Bearer ${token}' },
          },
        },
        flows: {
          buy: {
            steps: [
              {
                id: 'order',
                call: 'api.orders.create',
                body: { page: '${vars.page}' },
                extract: { id: '$.id' },
              },
              { call: 'api.orders.get', params: { id: '${steps.order.id}' } },
              { call: 'api.orders.get', params: { id: '${id}' } },
            ],
          },
        },
      }),
    ).toEqual([]);
  });

  it('reports placeholder syntax errors', () => {
    const [d] = check({ vars: { x: 'broken ${' } });
    expect(d).toMatchObject({ code: 'SS300', path: ['vars', 'x'] });
  });

  it('rejects secrets in vars', () => {
    expect(codes({ vars: { key: '${env:API_KEY}' } })).toEqual(['SS301']);
    expect(codes({ environments: { local: { vars: { key: '${file:keys.json#/k}' } } } })).toEqual([
      'SS301',
    ]);
  });

  it('warns about unknown vars', () => {
    expect(
      codes({
        flows: { f: { steps: [{ call: 'api.orders.get', params: { id: '${vars.nope}' } }] } },
      }),
    ).toEqual(['SS303']);
  });

  it('checks step references and extracted names', () => {
    const list = check({
      flows: {
        f: {
          steps: [
            { call: 'api.orders.get', params: { id: '${steps.later.id}' } },
            { id: 'later', call: 'api.orders.create', extract: { orderId: '$.id' } },
            { call: 'api.orders.get', params: { id: '${steps.later.id}' } },
            { call: 'api.orders.get', params: { id: '${token}' } },
          ],
        },
      },
    });
    expect(list.map((d) => d.code)).toEqual(['SS211', 'SS304', 'SS304']);
  });

  it('checks login flows and their apply values', () => {
    const list = check({
      auth: {
        user: {
          type: 'login',
          steps: [{ call: 'api.login', body: { c: '${challenge}' } }],
          apply: { header: 'Authorization', value: 'Bearer ${token}' },
        },
      },
    });
    expect(list.map((d) => d.code)).toEqual(['SS304', 'SS304']);
  });

  it('warns about hard-coded credentials', () => {
    const list = check({
      auth: { admin: { type: 'bearer', token: 'Bearer 9fQ2-xL7pA0zR4mK8vW1nB6tY3cE5hJd' } },
      environments: { local: { connections: { api: 'postgres://app:hunter2@localhost/shop' } } },
    });
    expect(list.map((d) => [d.code, d.severity])).toEqual([
      ['SS302', 'warning'],
      ['SS302', 'warning'],
    ]);
  });
});
