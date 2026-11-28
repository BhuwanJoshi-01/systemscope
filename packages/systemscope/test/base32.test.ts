import { describe, expect, it } from 'vitest';
import { Base32Error, base32Decode, base32Encode } from '../src/secrets/base32.ts';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const bytes = (value: string) => new TextEncoder().encode(value);

describe('base32', () => {
  // RFC 4648, section 10.
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ])('round-trips the RFC 4648 vector %j', (plain, encoded) => {
    expect(base32Encode(bytes(plain))).toBe(encoded);
    expect(text(base32Decode(encoded))).toBe(plain);
  });

  it('accepts padding, lower case, spaces and hyphens', () => {
    expect(text(base32Decode('MZXW6YQ='))).toBe('foob');
    expect(text(base32Decode('mzxw 6ytb-oi'))).toBe('foobar');
  });

  it('rejects characters outside the alphabet', () => {
    expect(() => base32Decode('MZXW1')).toThrow(Base32Error);
    expect(() => base32Decode('MZXW1')).toThrow('"1" is not a base32 character');
  });

  it('rejects text that stops in the middle of a byte', () => {
    expect(() => base32Decode('MZX')).toThrow('ends in the middle of a byte');
    // Valid length, but the spare bits are not zero.
    expect(() => base32Decode('MZ')).toThrow('ends in the middle of a byte');
  });

  it('decodes the secret of the RFC 6238 test key', () => {
    expect(text(base32Decode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'))).toBe('12345678901234567890');
  });
});
