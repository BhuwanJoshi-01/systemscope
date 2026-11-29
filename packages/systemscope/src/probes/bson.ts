/**
 * Just enough BSON for a health probe to speak to MongoDB: small documents of strings and
 * numbers out, and whatever a reply holds back. A probe can reach any server, so nothing that
 * comes back is trusted: every length is checked against what is there, nesting is capped, and a
 * type this does not know stops the reading with an error, never a guess.
 */

/** A value read from BSON. */
export type BsonValue =
  | string
  | number
  | bigint
  | boolean
  | null
  | Date
  | Uint8Array
  | BsonValue[]
  | BsonDocument;

export interface BsonDocument {
  [key: string]: BsonValue;
}

/** Data that is not BSON, or not BSON this can read. */
export class BsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BsonError';
  }
}

/** Documents inside documents, at most: deeper than any reply a probe needs. */
const MAX_DEPTH = 32;

function cstring(name: string): Buffer {
  if (name.includes('\0')) throw new BsonError('A BSON key cannot hold a zero byte.');
  return Buffer.from(`${name}\0`, 'utf8');
}

/** Encodes a flat document of strings, booleans and numbers: what a probe's commands need. */
export function encodeDocument(
  document: Readonly<Record<string, string | number | boolean>>,
): Buffer {
  const parts: Buffer[] = [];
  for (const [key, value] of Object.entries(document)) {
    if (typeof value === 'string') {
      const text = Buffer.from(value, 'utf8');
      const length = Buffer.alloc(4);
      length.writeInt32LE(text.length + 1);
      parts.push(Buffer.from([0x02]), cstring(key), length, text, Buffer.from([0]));
    } else if (typeof value === 'boolean') {
      parts.push(Buffer.from([0x08]), cstring(key), Buffer.from([value ? 1 : 0]));
    } else if (Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31) {
      const number = Buffer.alloc(4);
      number.writeInt32LE(value);
      parts.push(Buffer.from([0x10]), cstring(key), number);
    } else {
      const number = Buffer.alloc(8);
      number.writeDoubleLE(value);
      parts.push(Buffer.from([0x01]), cstring(key), number);
    }
  }
  const body = Buffer.concat(parts);
  const out = Buffer.alloc(4 + body.length + 1);
  out.writeInt32LE(out.length, 0);
  body.copy(out, 4);
  return out;
}

/** Sets a key on an object as its own property, even one named `__proto__`. */
function own(target: BsonDocument, key: string, value: BsonValue): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Reads the document that starts at `offset`. Returns it and where it ends. Throws a BsonError
 * for anything short, too long, unknown or too deep.
 */
export function decodeDocument(
  buffer: Uint8Array,
  offset = 0,
  depth = 0,
): { document: BsonDocument; end: number } {
  const { elements, end } = readElements(buffer, offset, depth);
  const document: BsonDocument = {};
  for (const [key, value] of elements) own(document, key, value);
  return { document, end };
}

function readElements(
  buffer: Uint8Array,
  offset: number,
  depth: number,
): { elements: [string, BsonValue][]; end: number } {
  if (depth > MAX_DEPTH) throw new BsonError(`Documents nest deeper than ${MAX_DEPTH}.`);
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const need = (at: number, bytes: number, limit: number) => {
    if (at + bytes > limit) throw new BsonError('A BSON value runs past its document.');
  };
  need(offset, 5, buffer.length);
  const size = view.getInt32(offset, true);
  const end = offset + size;
  if (size < 5 || end > buffer.length) throw new BsonError('A BSON document has a wrong size.');
  if (buffer[end - 1] !== 0) throw new BsonError('A BSON document does not end where it says.');
  const utf8 = (from: number, to: number) =>
    Buffer.from(buffer.subarray(from, to)).toString('utf8');
  const hex = (from: number, to: number) => Buffer.from(buffer.subarray(from, to)).toString('hex');
  const elements: [string, BsonValue][] = [];
  let at = offset + 4;
  while (at < end - 1) {
    const type = buffer[at] as number;
    at += 1;
    const nameEnd = buffer.indexOf(0, at);
    if (nameEnd === -1 || nameEnd >= end - 1) throw new BsonError('A BSON key does not end.');
    const name = utf8(at, nameEnd);
    at = nameEnd + 1;
    let value: BsonValue;
    switch (type) {
      case 0x01:
        need(at, 8, end - 1);
        value = view.getFloat64(at, true);
        at += 8;
        break;
      case 0x02:
      case 0x0d:
      case 0x0e: {
        need(at, 4, end - 1);
        const length = view.getInt32(at, true);
        at += 4;
        if (length < 1 || at + length > end - 1 || buffer[at + length - 1] !== 0) {
          throw new BsonError('A BSON string has a wrong length.');
        }
        value = utf8(at, at + length - 1);
        at += length;
        break;
      }
      case 0x03:
      case 0x04: {
        const inner = readElements(buffer, at, depth + 1);
        if (inner.end > end - 1) throw new BsonError('A BSON value runs past its document.');
        if (type === 0x04) value = inner.elements.map(([, item]) => item);
        else {
          const document: BsonDocument = {};
          for (const [key, item] of inner.elements) own(document, key, item);
          value = document;
        }
        at = inner.end;
        break;
      }
      case 0x05: {
        need(at, 5, end - 1);
        const length = view.getInt32(at, true);
        at += 5;
        if (length < 0 || at + length > end - 1)
          throw new BsonError('A BSON binary has a wrong length.');
        // A copy of its own: nothing read keeps the whole reply alive.
        value = new Uint8Array(buffer.subarray(at, at + length));
        at += length;
        break;
      }
      case 0x06:
      case 0x0a:
      case 0x7f:
      case 0xff:
        value = null;
        break;
      case 0x07:
        need(at, 12, end - 1);
        value = hex(at, at + 12);
        at += 12;
        break;
      case 0x08: {
        need(at, 1, end - 1);
        const byte = buffer[at];
        if (byte !== 0 && byte !== 1) throw new BsonError('A BSON boolean is neither 0 nor 1.');
        value = byte === 1;
        at += 1;
        break;
      }
      case 0x09:
        need(at, 8, end - 1);
        value = new Date(Number(view.getBigInt64(at, true)));
        at += 8;
        break;
      case 0x0b: {
        // A regular expression: its pattern and its flags, as two strings.
        const pattern = buffer.indexOf(0, at);
        const flags = pattern === -1 ? -1 : buffer.indexOf(0, pattern + 1);
        if (flags === -1 || flags >= end - 1) throw new BsonError('A BSON pattern does not end.');
        value = `/${utf8(at, pattern)}/${utf8(pattern + 1, flags)}`;
        at = flags + 1;
        break;
      }
      case 0x10:
        need(at, 4, end - 1);
        value = view.getInt32(at, true);
        at += 4;
        break;
      case 0x11:
      case 0x12:
        need(at, 8, end - 1);
        value = type === 0x11 ? view.getBigUint64(at, true) : view.getBigInt64(at, true);
        at += 8;
        break;
      case 0x13:
        need(at, 16, end - 1);
        value = hex(at, at + 16);
        at += 16;
        break;
      default:
        throw new BsonError(`BSON type 0x${type.toString(16)} is not one this reads.`);
    }
    elements.push([name, value]);
  }
  if (at !== end - 1) throw new BsonError('A BSON document does not end where it says.');
  return { elements, end };
}
