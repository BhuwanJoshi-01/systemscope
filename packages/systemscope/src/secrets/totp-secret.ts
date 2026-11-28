import { base32Decode } from './base32.ts';
import { DEFAULT_TOTP, type TotpAlgorithm, type TotpOptions } from './totp.ts';

export interface TotpSecret {
  key: Uint8Array;
  options: TotpOptions;
}

/** A secret that cannot be used. Messages never include any part of the secret itself. */
export class TotpSecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TotpSecretError';
  }
}

const ALGORITHMS: readonly TotpAlgorithm[] = ['SHA1', 'SHA256', 'SHA512'];

function decode(base32: string): Uint8Array {
  let key: Uint8Array;
  try {
    key = base32Decode(base32);
  } catch {
    // The decoder names the bad character; a secret must not leak even one.
    throw new TotpSecretError(
      'The TOTP secret is not valid base32 (letters A to Z, digits 2 to 7).',
    );
  }
  if (key.length === 0) throw new TotpSecretError('The TOTP secret is empty.');
  return key;
}

function whole(value: string | null, name: string, fallback: number, min: number, max: number) {
  if (value === null) return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new TotpSecretError(
      `The otpauth URI's ${name} must be a whole number from ${min} to ${max}.`,
    );
  }
  return number;
}

function fromUri(uri: string): TotpSecret {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new TotpSecretError('The otpauth URI could not be read.');
  }
  if (url.hostname.toLowerCase() !== 'totp') {
    throw new TotpSecretError(
      'Only time-based codes are supported: the URI must start with otpauth://totp/.',
    );
  }
  const secret = url.searchParams.get('secret');
  if (!secret) throw new TotpSecretError('The otpauth URI has no secret.');
  const algorithm = (url.searchParams.get('algorithm') ?? DEFAULT_TOTP.algorithm)
    .toUpperCase()
    .replace('-', '') as TotpAlgorithm;
  if (!ALGORITHMS.includes(algorithm)) {
    throw new TotpSecretError("The otpauth URI's algorithm must be SHA1, SHA256 or SHA512.");
  }
  return {
    key: decode(secret),
    options: {
      algorithm,
      digits: whole(url.searchParams.get('digits'), 'digits', DEFAULT_TOTP.digits, 6, 10),
      period: whole(url.searchParams.get('period'), 'period', DEFAULT_TOTP.period, 1, 300),
    },
  };
}

/**
 * Reads a TOTP secret the way services hand them out: the base32 text shown under a QR code,
 * or the `otpauth://totp/…?secret=…` URI inside it, which may also set the algorithm, the
 * number of digits and the step length.
 */
export function parseTotpSecret(text: string): TotpSecret {
  const trimmed = text.trim();
  if (/^otpauth:/i.test(trimmed)) return fromUri(trimmed);
  return { key: decode(trimmed), options: { ...DEFAULT_TOTP } };
}
