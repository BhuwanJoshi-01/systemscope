/**
 * Probes against real database servers. These run only when a URL is given, for example:
 *
 *   SS_TEST_POSTGRES_URL=postgres://user:pw@127.0.0.1:55432/db pnpm exec vitest run probes-real
 *
 * Start one server at a time (see CONTRIBUTING.md); CI skips them.
 */
import { describe, expect, it } from 'vitest';
import { probeRedis } from '../src/probes/redis.ts';
import { probeMysql, probePostgres, type SqlTarget, sqlTarget } from '../src/probes/sql.ts';

const env = process.env;

function target(url: string, port: number): SqlTarget {
  const sql = sqlTarget(new URL(url), port);
  if (!sql) throw new Error('The test URL needs a user name.');
  return sql;
}

describe.skipIf(!env.SS_TEST_POSTGRES_URL)('a real Postgres', () => {
  const url = env.SS_TEST_POSTGRES_URL ?? '';
  it('signs in and reads the server version', async () => {
    const result = await probePostgres(target(url, 5432));
    expect(result).toMatchObject({ ok: true, detail: `signed in as ${target(url, 5432).user}` });
    expect(result.version).toMatch(/^\d+(\.\d+)?$/);
    expect(Object.keys(result.timings)).toEqual(['dns', 'signIn', 'query']);
  });

  it('explains a wrong password and a missing database, never quoting the password', async () => {
    const wrong = await probePostgres({ ...target(url, 5432), password: 'not-the-password' });
    expect(wrong.error).toMatch(/refused the password for/);
    expect(JSON.stringify(wrong)).not.toContain('not-the-password');
    const missing = await probePostgres({ ...target(url, 5432), database: 'nowhere' });
    expect(missing.error).toMatch(/has no database nowhere\.$/);
  });
});

for (const [name, key] of [
  ['MySQL', 'SS_TEST_MYSQL_URL'],
  ['MariaDB', 'SS_TEST_MARIADB_URL'],
] as const) {
  describe.skipIf(!env[key])(`a real ${name}`, () => {
    const url = env[key] ?? '';
    it('signs in and reads the server version', async () => {
      const result = await probeMysql(target(url, 3306));
      expect(result).toMatchObject({ ok: true });
      expect(result.version).toMatch(
        name === 'MariaDB' ? /^\d+\.\d+\.\d+-MariaDB$/ : /^\d+\.\d+\.\d+$/,
      );
    });

    it('explains a wrong password and a missing database', async () => {
      const wrong = await probeMysql({ ...target(url, 3306), password: 'not-the-password' });
      expect(wrong.error).toMatch(/refused the credentials for/);
      expect(JSON.stringify(wrong)).not.toContain('not-the-password');
      const missing = await probeMysql({ ...target(url, 3306), database: 'nowhere' });
      expect(missing.error).toMatch(/(has no database nowhere|does not let .* use nowhere)\.$/);
    });
  });
}

for (const [name, key] of [
  ['Redis', 'SS_TEST_REDIS_URL'],
  ['Valkey', 'SS_TEST_VALKEY_URL'],
] as const) {
  describe.skipIf(!env[key])(`a real ${name}`, () => {
    const url = env[key] ?? '';
    it('signs in, pings and reads the version', async () => {
      const result = await probeRedis(url);
      expect(result).toMatchObject({ ok: true, detail: 'PONG' });
      expect(result.version).toMatch(/^\d+\.\d+\.\d+$/);
    });

    it('explains a wrong password and a missing one', async () => {
      const parsed = new URL(url);
      parsed.password = 'not-the-password';
      const wrong = await probeRedis(parsed.href);
      expect(wrong.error).toMatch(/refused the credentials/);
      expect(JSON.stringify(wrong)).not.toContain('not-the-password');
      parsed.password = '';
      parsed.username = '';
      expect((await probeRedis(parsed.href)).error).toMatch(/needs a password/);
    });
  });
}
