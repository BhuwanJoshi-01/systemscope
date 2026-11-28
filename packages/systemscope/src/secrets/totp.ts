import { createHmac } from 'node:crypto';

export type TotpAlgorithm = 'SHA1' | 'SHA256' | 'SHA512';

export interface TotpOptions {
  algorithm: TotpAlgorithm;
  /** Length of each code: 6 for nearly every service, sometimes 8. */
  digits: number;
  /** Seconds each code stays valid. */
  period: number;
}

/** What authenticator apps assume when a secret says nothing else. */
export const DEFAULT_TOTP: TotpOptions = { algorithm: 'SHA1', digits: 6, period: 30 };

const HMAC: Record<TotpAlgorithm, string> = { SHA1: 'sha1', SHA256: 'sha256', SHA512: 'sha512' };

/** RFC 4226 HOTP: the one-time code for one counter value. */
export function hotp(
  key: Uint8Array,
  counter: bigint,
  digits = DEFAULT_TOTP.digits,
  algorithm: TotpAlgorithm = DEFAULT_TOTP.algorithm,
): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(counter);
  const mac = createHmac(HMAC[algorithm], key).update(message).digest();
  // Dynamic truncation: the last 4 bits pick where to read 31 bits from.
  const offset = mac.readUInt8(mac.length - 1) & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** The time step a moment falls in: codes change when it does. */
export function totpCounter(nowMs: number, period = DEFAULT_TOTP.period): bigint {
  return BigInt(Math.floor(nowMs / 1000 / period));
}

/** RFC 6238 TOTP: the code that is valid at `nowMs`. */
export function totp(key: Uint8Array, nowMs: number, options: Partial<TotpOptions> = {}): string {
  const { algorithm, digits, period } = { ...DEFAULT_TOTP, ...options };
  return hotp(key, totpCounter(nowMs, period), digits, algorithm);
}

/** Milliseconds until the next time step begins and a new code is valid. */
export function msUntilNextCode(nowMs: number, period = DEFAULT_TOTP.period): number {
  const step = period * 1000;
  return step - (nowMs % step);
}
