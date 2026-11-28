import { describe, expect, it } from 'vitest';
import { hotp, msUntilNextCode, totp, totpCounter } from '../src/secrets/totp.ts';

const ascii = (value: string) => new TextEncoder().encode(value);

describe('hotp', () => {
  // RFC 4226, appendix D.
  const key = ascii('12345678901234567890');
  it.each([
    [0, '755224'],
    [1, '287082'],
    [2, '359152'],
    [3, '969429'],
    [4, '338314'],
    [5, '254676'],
    [6, '287922'],
    [7, '162583'],
    [8, '399871'],
    [9, '520489'],
  ])('counter %i gives %s', (counter, code) => {
    expect(hotp(key, BigInt(counter))).toBe(code);
  });
});

describe('totp', () => {
  // RFC 6238, appendix B: 8-digit codes, 30-second steps, one seed per algorithm.
  const seeds = {
    SHA1: ascii('12345678901234567890'),
    SHA256: ascii('12345678901234567890123456789012'),
    SHA512: ascii('1234567890123456789012345678901234567890123456789012345678901234'),
  } as const;
  it.each([
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ])('at %i s gives %s, %s and %s', (seconds, sha1, sha256, sha512) => {
    const at = seconds * 1000;
    expect(totp(seeds.SHA1, at, { digits: 8, algorithm: 'SHA1' })).toBe(sha1);
    expect(totp(seeds.SHA256, at, { digits: 8, algorithm: 'SHA256' })).toBe(sha256);
    expect(totp(seeds.SHA512, at, { digits: 8, algorithm: 'SHA512' })).toBe(sha512);
  });

  it('defaults to 6 digits, SHA-1 and 30-second steps like authenticator apps', () => {
    expect(totp(seeds.SHA1, 59_000)).toBe('287082');
  });

  it('keeps leading zeros', () => {
    expect(totp(seeds.SHA1, 1111111109_000, { digits: 8 })).toMatch(/^0/);
  });
});

describe('time steps', () => {
  it('changes counter every period', () => {
    expect(totpCounter(29_999)).toBe(0n);
    expect(totpCounter(30_000)).toBe(1n);
    expect(totpCounter(59_000, 60)).toBe(0n);
  });

  it('says how long until the next code', () => {
    expect(msUntilNextCode(0)).toBe(30_000);
    expect(msUntilNextCode(29_000)).toBe(1_000);
    expect(msUntilNextCode(30_000)).toBe(30_000);
    expect(msUntilNextCode(65_500, 60)).toBe(54_500);
  });
});
