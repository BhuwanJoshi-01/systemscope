import { describe, expect, it } from 'vitest';
import { keepAttributes } from '../src/live/attributes.ts';
import { Redactor } from '../src/secrets/redact.ts';

describe('the attributes live mode keeps', () => {
  it('keeps what places a span and helps read it, and nothing else', () => {
    expect(
      keepAttributes({
        'http.request.method': 'GET',
        'http.route': '/products/:id',
        'http.response.status_code': 200,
        'db.system.name': 'postgresql',
        'db.query.text': 'SELECT * FROM users WHERE email = $1',
        'db.statement': "SELECT * FROM users WHERE email = 'someone@example.com'",
        'http.request.header.authorization': 'Bearer abc',
        'user.id': 'u-42',
        'test.array': ['a', 'b'],
      }),
    ).toEqual({
      'http.request.method': 'GET',
      'http.route': '/products/:id',
      'http.response.status_code': 200,
      'db.system.name': 'postgresql',
    });
  });

  it('never keeps a full URL or a query string, but keeps the path and host', () => {
    expect(
      keepAttributes({
        'http.url': 'https://api.stripe.com:8443/v1/charges?api_key=sk_test_fixture',
        'http.target': '/v1/charges?api_key=sk_test_fixture',
      }),
    ).toEqual({
      'http.target': '/v1/charges',
      'url.path': '/v1/charges',
      'server.address': 'api.stripe.com',
      'server.port': 8443,
    });
    // What the exporter said itself wins over what the URL says.
    expect(
      keepAttributes({ 'url.full': 'http://10.0.0.5/a?x=1', 'server.address': 'orders.internal' }),
    ).toEqual({ 'server.address': 'orders.internal', 'url.path': '/a' });
  });

  it('keeps names the manifest adds, unless they sound like secrets', () => {
    const redactor = new Redactor();
    expect(
      keepAttributes(
        { 'app.tenant': 'acme', 'app.api_key': 'k-123', 'app.weight': 3 },
        new Set(['app.tenant', 'app.api_key', 'app.weight']),
        redactor,
      ),
    ).toEqual({ 'app.tenant': 'acme', 'app.weight': 3 });
  });

  it('hides secrets the runner knows, before cutting long text', () => {
    const redactor = new Redactor();
    // Built at run time: a literal that looks like a key would trip the secret scanner.
    const tracked = ['t', 'o', 'k', '-', ...'0123456789'].join('');
    redactor.track(tracked);
    const long = `${'x'.repeat(250)}${tracked}`;
    const kept = keepAttributes(
      { 'url.path': `/reset/${tracked}`, 'db.name': long },
      new Set(),
      redactor,
    );
    expect(kept['url.path']).toBe('/reset/[redacted]');
    // Cut at 256 characters, and the secret that straddled the cut is hidden all the same.
    expect(kept['db.name']).toBe(`${'x'.repeat(250)}[redac…`);
    expect(JSON.stringify(kept)).not.toContain(tracked.slice(4));
  });

  it('keeps an attribute called __proto__ out of every prototype', () => {
    const attributes = JSON.parse('{"__proto__": "x", "http.method": "GET"}');
    const kept = keepAttributes(attributes, new Set(['__proto__']));
    expect(Object.getPrototypeOf(kept)).toBe(null);
    expect(kept['http.method']).toBe('GET');
  });
});
