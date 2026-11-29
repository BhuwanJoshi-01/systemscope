import { randomBytes } from 'node:crypto';

/** Random bytes as hex, never all zeros: W3C trace context gives all zeros no meaning. */
function randomId(bytes: number): string {
  for (;;) {
    const id = randomBytes(bytes).toString('hex');
    if (!/^0+$/.test(id)) return id;
  }
}

/** A new W3C trace id: 16 random bytes, as 32 hex digits. */
export const newTraceId = (): string => randomId(16);

/** A new W3C span id: 8 random bytes, as 16 hex digits. */
export const newSpanId = (): string => randomId(8);
