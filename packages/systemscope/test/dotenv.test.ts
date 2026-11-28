import { describe, expect, it } from 'vitest';
import { parseDotenv } from '../src/secrets/dotenv.ts';

const values = (text: string) => Object.fromEntries(parseDotenv(text).values);

describe('parseDotenv', () => {
  it('reads keys, values, comments and export', () => {
    expect(
      values(
        [
          '# local settings',
          'API_URL=http://127.0.0.1:4401',
          '',
          'export DEMO_EMAIL=demo@example.com',
          'EMPTY=',
          '  SPACED  =  padded value  ',
          'PORT=4401 # the API',
          'HASH=abc#def',
        ].join('\n'),
      ),
    ).toEqual({
      API_URL: 'http://127.0.0.1:4401',
      DEMO_EMAIL: 'demo@example.com',
      EMPTY: '',
      SPACED: 'padded value',
      PORT: '4401',
      HASH: 'abc#def',
    });
  });

  it('takes single-quoted and backtick values as written', () => {
    expect(values("A='keep \\n and # and $HOME'\nB=`also $HOME`")).toEqual({
      A: 'keep \\n and # and $HOME',
      B: 'also $HOME',
    });
  });

  it('understands escapes inside double quotes only', () => {
    expect(values('A="line one\\nline two\\t\\"quoted\\" \\\\ done" # note')).toEqual({
      A: 'line one\nline two\t"quoted" \\ done',
    });
  });

  it('reads quoted values that span lines, with Windows line endings too', () => {
    const file = 'KEY="-----BEGIN-----\r\nabc\r\n-----END-----"\r\nNEXT=1\r\n';
    expect(values(file)).toEqual({ KEY: '-----BEGIN-----\nabc\n-----END-----', NEXT: '1' });
  });

  it('does not expand references and lets the later line win', () => {
    expect(values('A=1\nB=$A\nC=${A}\nA=2')).toEqual({ A: '2', B: '$A', C: '${A}' });
  });

  it('ignores a byte order mark', () => {
    const bom = String.fromCharCode(0xfeff);
    expect(values(`${bom}A=1`)).toEqual({ A: '1' });
  });

  it('reports lines it cannot read, by line number, without their values', () => {
    const { values: read, problems } = parseDotenv(
      ['GOOD=1', 'just some words', '1BAD=x', 'OPEN="s3cr3t-value'].join('\n'),
    );
    expect(Object.fromEntries(read)).toEqual({ GOOD: '1' });
    expect(problems).toEqual([
      { line: 2, message: 'Expected KEY=value.' },
      {
        line: 3,
        message: 'A key must start with a letter or _ and contain only letters, digits, _ . and -.',
      },
      { line: 4, message: 'The value of OPEN has no closing ".' },
    ]);
    expect(JSON.stringify(problems)).not.toContain('s3cr3t');
  });

  it('lets an unclosed quote run on to the next quote, and reports it where the value starts', () => {
    expect(parseDotenv('OPEN="abc\nNEXT="1"\nLAST=2').problems).toEqual([
      { line: 1, message: 'Unexpected text after the closing " in the value of OPEN.' },
    ]);
  });

  it('reports text after a closing quote', () => {
    expect(parseDotenv('TAIL="ok" extra').problems).toEqual([
      { line: 1, message: 'Unexpected text after the closing " in the value of TAIL.' },
    ]);
  });
});
