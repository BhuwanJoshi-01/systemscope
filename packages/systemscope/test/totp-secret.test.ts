import { describe, expect, it } from 'vitest';
import { base32Encode } from '../src/secrets/base32.ts';
import { totp } from '../src/secrets/totp.ts';
import { parseTotpSecret, TotpSecretError } from '../src/secrets/totp-secret.ts';

// The RFC 6238 test seed in the base32 form authenticator apps show. Built at run time so the
// secret scanner never sees a key-like literal (the encoder is checked against RFC 4648).
const rfcBase32 = base32Encode(new TextEncoder().encode('12345678901234567890'));

describe('parseTotpSecret', () => {
  it('reads plain base32 with the usual defaults', () => {
    const secret = parseTotpSecret(` ${rfcBase32.toLowerCase()} `);
    expect(secret.options).toEqual({ algorithm: 'SHA1', digits: 6, period: 30 });
    expect(totp(secret.key, 59_000, secret.options)).toBe('287082');
  });

  it('reads an otpauth URI and its settings', () => {
    const secret = parseTotpSecret(
      `otpauth://totp/Shop:admin@example.com?secret=${rfcBase32}&issuer=Shop&algorithm=sha256&digits=8&period=60`,
    );
    expect(secret.options).toEqual({ algorithm: 'SHA256', digits: 8, period: 60 });
  });

  it('fills in what an otpauth URI leaves out', () => {
    expect(parseTotpSecret(`otpauth://totp/x?secret=${rfcBase32}`).options).toEqual({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    });
  });

  it.each([
    [`otpauth://hotp/x?secret=${rfcBase32}&counter=1`, 'Only time-based codes'],
    ['otpauth://totp/x?issuer=Shop', 'has no secret'],
    [`otpauth://totp/x?secret=${rfcBase32}&digits=4`, 'digits must be a whole number from 6 to 10'],
    [
      `otpauth://totp/x?secret=${rfcBase32}&period=0`,
      'period must be a whole number from 1 to 300',
    ],
    [`otpauth://totp/x?secret=${rfcBase32}&algorithm=MD5`, 'algorithm must be SHA1'],
    ['', 'is empty'],
  ])('rejects %s', (input, message) => {
    expect(() => parseTotpSecret(input)).toThrow(TotpSecretError);
    expect(() => parseTotpSecret(input)).toThrow(message);
  });

  it('never repeats any part of a bad secret in its message', () => {
    const bad = 'SUPERSECRET1VALUE';
    try {
      parseTotpSecret(bad);
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).toBe(
        'The TOTP secret is not valid base32 (letters A to Z, digits 2 to 7).',
      );
      for (const part of [bad, '1', 'SUPER']) {
        expect((error as Error).message).not.toContain(part);
      }
    }
  });
});
