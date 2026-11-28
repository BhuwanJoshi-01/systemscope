import { describe, expect, it } from 'vitest';
import {
  collectPlaceholders,
  hasPlaceholders,
  isSecret,
  type Placeholder,
  parseTemplate,
  renderDeep,
  renderTemplate,
  TemplateError,
} from '../src/template.ts';

describe('parseTemplate', () => {
  it('keeps plain text as one token', () => {
    expect(parseTemplate('hello')).toEqual([{ type: 'text', value: 'hello' }]);
  });

  it('splits text and placeholders', () => {
    const tokens = parseTemplate('Bearer ${token}');
    expect(tokens).toEqual([
      { type: 'text', value: 'Bearer ' },
      { type: 'var', name: 'token', raw: '${token}' },
    ]);
  });

  it.each([
    ['${env:API_TOKEN}', { type: 'secret', source: { kind: 'env', name: 'API_TOKEN' } }],
    [
      '${file:~/.config/app/creds.json#/password}',
      {
        type: 'secret',
        source: { kind: 'file', path: '~/.config/app/creds.json', pointer: '/password' },
      },
    ],
    [
      '${file:secrets/key.pem}',
      { type: 'secret', source: { kind: 'file', path: 'secrets/key.pem' } },
    ],
    [
      '${totp:env:ADMIN_TOTP}',
      { type: 'secret', source: { kind: 'totp', secret: { kind: 'env', name: 'ADMIN_TOTP' } } },
    ],
    [
      '${totp:file:creds.json#/totp_secret}',
      {
        type: 'secret',
        source: {
          kind: 'totp',
          secret: { kind: 'file', path: 'creds.json', pointer: '/totp_secret' },
        },
      },
    ],
    ['${vars.tenant}', { type: 'vars', name: 'tenant' }],
    ['${steps.order.orderId}', { type: 'step', step: 'order', name: 'orderId' }],
    ['${uuid()}', { type: 'fn', fn: 'uuid' }],
    ['${ token }', { type: 'var', name: 'token' }],
  ])('parses %s', (input, expected) => {
    const [token] = parseTemplate(input);
    expect(token).toMatchObject(expected);
  });

  it('treats $${ as a literal', () => {
    expect(parseTemplate('cost: $${price}')).toEqual([{ type: 'text', value: 'cost: ${price}' }]);
    expect(hasPlaceholders('cost: $${price}')).toBe(false);
  });

  it.each([
    ['${', 'Unclosed'],
    ['${}', 'Empty'],
    ['${env:bad-name}', 'environment variable'],
    ['${file:#/x}', 'file path'],
    ['${file:a.json#x}', 'pointer'],
    ['${totp:abc}', 'totp'],
    ['${vars.a.b}', 'vars'],
    ['${steps.order}', 'steps'],
    ['${rand()}', 'Unknown function'],
    ['${a-b}', 'Unknown placeholder'],
  ])('rejects %s', (input, message) => {
    expect(() => parseTemplate(input)).toThrow(TemplateError);
    expect(() => parseTemplate(input)).toThrow(message);
  });
});

describe('renderTemplate and renderDeep', () => {
  const values: Record<string, unknown> = { token: 'abc', count: 3, user: { id: 7 } };
  const resolve = (p: Placeholder) => (p.type === 'var' ? values[p.name] : `<${p.type}>`);

  it('keeps the type of a lone placeholder', () => {
    expect(renderTemplate('${count}', resolve)).toBe(3);
    expect(renderTemplate('${user}', resolve)).toEqual({ id: 7 });
  });

  it('joins mixed text as a string', () => {
    expect(renderTemplate('Bearer ${token}', resolve)).toBe('Bearer abc');
    expect(renderTemplate('n=${count}', resolve)).toBe('n=3');
    expect(renderTemplate('u=${user}', resolve)).toBe('u={"id":7}');
  });

  it('renders nested values', () => {
    const out = renderDeep({ auth: 'Bearer ${token}', list: ['${count}', 'x'], n: 1 }, resolve);
    expect(out).toEqual({ auth: 'Bearer abc', list: [3, 'x'], n: 1 });
  });
});

describe('collectPlaceholders and isSecret', () => {
  it('finds placeholders with their paths and reports malformed ones', () => {
    const errors: string[] = [];
    const found = collectPlaceholders(
      { headers: { Authorization: 'Bearer ${env:TOKEN}' }, body: ['${vars.x}', '${broken'] },
      (path) => errors.push(path.join('.')),
    );
    expect(found.map((f) => [f.path.join('.'), f.placeholder.type])).toEqual([
      ['headers.Authorization', 'secret'],
      ['body.0', 'vars'],
    ]);
    expect(errors).toEqual(['body.1']);
    expect(found.filter((f) => isSecret(f.placeholder))).toHaveLength(1);
  });
});
