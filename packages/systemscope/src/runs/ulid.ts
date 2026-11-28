import { randomBytes } from 'node:crypto';

/** Crockford's base32: no I, L, O or U, so ids are easy to read aloud and hard to misread. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_LENGTH = 10;
const RANDOM_LENGTH = 16;

function checkTime(ms: number): void {
  if (!Number.isInteger(ms) || ms < 0 || ms > 2 ** 48 - 1) {
    throw new RangeError('A ULID time must be a whole number of milliseconds within 48 bits.');
  }
}

function encodeTime(ms: number): string {
  let out = '';
  let rest = ms;
  for (let i = 0; i < TIME_LENGTH; i++) {
    out = ALPHABET[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

/** 80 random bits as 16 base32 characters (5 bits each). */
function randomPart(): number[] {
  const bytes = randomBytes(RANDOM_LENGTH);
  return [...bytes].map((byte) => byte & 31);
}

/**
 * Makes ULIDs: 26-character ids that sort by the time they were made. Ids made in the same
 * millisecond keep their order too: the random part counts up instead of starting afresh.
 */
export function ulidFactory(now: () => number = Date.now): () => string {
  // NaN equals nothing, so the first id never counts as "the same millisecond".
  let lastTime = Number.NaN;
  let lastRandom: number[] = [];
  return () => {
    const time = now();
    checkTime(time);
    let random: number[];
    if (time === lastTime) {
      random = [...lastRandom];
      // Add one to the base32 number, carrying to the left.
      let i = random.length - 1;
      while (i >= 0 && random[i] === 31) {
        random[i] = 0;
        i -= 1;
      }
      if (i < 0) throw new Error('Too many ids in one millisecond.');
      random[i] = (random[i] as number) + 1;
    } else {
      random = randomPart();
    }
    lastTime = time;
    lastRandom = random;
    return encodeTime(time) + random.map((n) => ALPHABET[n]).join('');
  };
}

/** A ULID made now. */
export const ulid = ulidFactory();

/** When a ULID was made, in milliseconds since 1970; undefined when it is not a ULID. */
export function ulidTime(id: string): number | undefined {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return undefined;
  let ms = 0;
  for (const char of id.slice(0, TIME_LENGTH)) ms = ms * 32 + ALPHABET.indexOf(char);
  return ms;
}
