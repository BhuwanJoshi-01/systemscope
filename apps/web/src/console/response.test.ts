import { describe, expect, it } from 'vitest';
import { formatBytes, prettyBody, statusTone, timingSegments } from './response.ts';

describe('timingSegments', () => {
  it('keeps the phases that happened, in order, with their share', () => {
    const segments = timingSegments({
      dns: 2,
      tcp: 3,
      wait: 40,
      download: 5,
      total: 50,
      reused: false,
    });
    expect(segments.map((s) => [s.phase, s.ms, s.share])).toEqual([
      ['dns', 2, 0.04],
      ['tcp', 3, 0.06],
      ['wait', 40, 0.8],
      ['download', 5, 0.1],
    ]);
  });

  it('copes with a reused connection and a zero total', () => {
    expect(
      timingSegments({ wait: 0, download: 0, total: 0, reused: true }).map((s) => s.share),
    ).toEqual([0, 0]);
  });
});

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [812, '812 B'],
    [1024, '1 KB'],
    [1536, '1.5 KB'],
    [3.4 * 1024 * 1024, '3.4 MB'],
  ])('%i bytes is %s', (bytes, words) => {
    expect(formatBytes(bytes)).toBe(words);
  });
});

describe('prettyBody', () => {
  it('indents JSON and leaves other text alone', () => {
    expect(prettyBody('{"a":1,"b":[2]}')).toEqual({
      text: '{\n  "a": 1,\n  "b": [\n    2\n  ]\n}',
      json: true,
    });
    expect(prettyBody('<html>')).toEqual({ text: '<html>', json: false });
    expect(prettyBody('{ broken')).toEqual({ text: '{ broken', json: false });
    expect(prettyBody(undefined)).toEqual({ text: '', json: false });
  });
});

describe('statusTone', () => {
  it.each([
    [200, 'ok'],
    [204, 'ok'],
    [302, 'info'],
    [404, 'warn'],
    [429, 'warn'],
    [503, 'err'],
  ] as const)('%i is %s', (status, tone) => {
    expect(statusTone(status)).toBe(tone);
  });
});
