import { describe, expect, it } from 'vitest';
import { curlFor, variableName } from './curl.ts';

describe('curlFor', () => {
  it('writes a plain GET', () => {
    expect(
      curlFor({
        method: 'GET',
        url: 'http://127.0.0.1:4401/products?page=1',
        headers: { accept: 'application/json', 'user-agent': 'SystemScope/0.0.0' },
      }),
    ).toBe("curl 'http://127.0.0.1:4401/products?page=1' \\\n  -H 'accept: application/json'");
  });

  it('turns hidden values into variables named after where they were', () => {
    const command = curlFor({
      method: 'POST',
      url: 'http://127.0.0.1:4401/auth/login?token=%5Bredacted%5D',
      headers: { authorization: 'Bearer [redacted]', 'content-type': 'application/json' },
      body: '{"email":"shopper@example.com","password":"[redacted]"}',
    });
    expect(command).toBe(
      [
        '# Set first: TOKEN=… AUTHORIZATION=… PASSWORD=…',
        `curl -X POST "http://127.0.0.1:4401/auth/login?token=\${TOKEN}" \\`,
        `  -H "authorization: Bearer \${AUTHORIZATION}" \\`,
        "  -H 'content-type: application/json' \\",
        `  --data-raw "{\\"email\\":\\"shopper@example.com\\",\\"password\\":\\"\${PASSWORD}\\"}"`,
      ].join('\n'),
    );
    expect(command).not.toContain('[redacted]');
  });

  it('quotes awkward characters safely', () => {
    const command = curlFor({
      method: 'POST',
      url: 'http://127.0.0.1:4401/notes',
      headers: {},
      body: `it's $HOME and \`ls\``,
    });
    expect(command).toBe(
      "curl -X POST 'http://127.0.0.1:4401/notes' \\\n  --data-raw 'it'\\''s $HOME and `ls`'",
    );
  });

  it('repeats headers that hold several values, and skips ones curl sets itself', () => {
    const command = curlFor({
      method: 'GET',
      url: 'http://x/',
      headers: {
        cookie: ['a=1', 'b=2'],
        'content-length': '10',
        host: 'x',
        traceparent: '00-5b8efff798038103d269b633813fc60c-1111111111111111-01',
      },
    });
    expect(command).toBe("curl 'http://x/' \\\n  -H 'cookie: a=1' \\\n  -H 'cookie: b=2'");
  });
});

describe('variableName', () => {
  it.each([
    ['x-api-key', 'X_API_KEY'],
    ['password', 'PASSWORD'],
    ['2fa', 'V_2FA'],
    ['---', 'SECRET'],
  ])('%s gives %s', (context, name) => {
    expect(variableName(context)).toBe(name);
  });
});
