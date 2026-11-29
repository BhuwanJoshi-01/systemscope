import { describe, expect, it } from 'vitest';
import { cancelLoad, fetchK6 } from './load.ts';

const answer = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );

describe('load requests', () => {
  it('stops a run, or says why it could not', async () => {
    const asked: string[] = [];
    const fetcher = ((url: string, init?: RequestInit) => {
      asked.push(`${init?.method} ${url}`);
      return url.includes('gone')
        ? answer(409, { error: 'That run is not a load test that is still running.' })
        : answer(200, { cancelling: true });
    }) as typeof fetch;
    expect(await cancelLoad('01J/x', fetcher)).toBeUndefined();
    expect(asked).toEqual(['POST /api/runs/01J%2Fx/cancel']);
    expect(await cancelLoad('gone', fetcher)).toBe(
      'That run is not a load test that is still running.',
    );
  });

  it('asks for a k6 script by environment and tests', async () => {
    let asked = '';
    const fetcher = ((url: string) => {
      asked = url;
      return answer(200, { script: '// k6', notes: [], filename: 'shop-local-k6.js' });
    }) as typeof fetch;
    expect(await fetchK6('local', ['busy', 'other'], fetcher)).toEqual({
      script: '// k6',
      notes: [],
      filename: 'shop-local-k6.js',
    });
    expect(asked).toBe('/api/export/k6?env=local&tests=busy%2Cother');
  });
});
