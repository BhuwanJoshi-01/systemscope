const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export class Base32Error extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Base32Error';
  }
}

/**
 * Decodes RFC 4648 base32, the way authenticator apps show TOTP secrets. Case, spaces,
 * hyphens and trailing `=` padding are ignored, as people copy secrets in many shapes.
 */
export function base32Decode(text: string): Uint8Array {
  const clean = text.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const value = ALPHABET.indexOf(char);
    if (value === -1) {
      throw new Base32Error(`"${char}" is not a base32 character (A to Z and 2 to 7).`);
    }
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  // Leftover bits must be zero padding; anything else means the text was cut short.
  if (bits >= 5 || (buffer & ((1 << bits) - 1)) !== 0) {
    throw new Base32Error('The base32 text ends in the middle of a byte. Is part of it missing?');
  }
  return Uint8Array.from(bytes);
}

/** Encodes bytes as unpadded RFC 4648 base32 (used by tests and by `init` examples). */
export function base32Encode(bytes: Uint8Array): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}
