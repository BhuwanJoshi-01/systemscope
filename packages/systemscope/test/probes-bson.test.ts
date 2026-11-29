import { describe, expect, it } from 'vitest';
import { BsonError, decodeDocument, encodeDocument } from '../src/probes/bson.ts';

/** Bytes of a document from its elements, as a server would send them. */
function doc(...elements: Buffer[]): Buffer {
  const body = Buffer.concat(elements);
  const out = Buffer.alloc(4 + body.length + 1);
  out.writeInt32LE(out.length, 0);
  body.copy(out, 4);
  return out;
}
const el = (type: number, name: string, payload: Buffer) =>
  Buffer.concat([Buffer.from([type]), Buffer.from(`${name}\0`), payload]);
const int32 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeInt32LE(value);
  return out;
};
const int64 = (value: bigint) => {
  const out = Buffer.alloc(8);
  out.writeBigInt64LE(value);
  return out;
};
const double = (value: number) => {
  const out = Buffer.alloc(8);
  out.writeDoubleLE(value);
  return out;
};
const string = (value: string) =>
  Buffer.concat([int32(Buffer.byteLength(value) + 1), Buffer.from(value), Buffer.from([0])]);
const read = (bytes: Buffer) => decodeDocument(bytes).document;

describe('BSON for a probe', () => {
  it('writes the small documents a probe sends, and reads them back', () => {
    const bytes = encodeDocument({ hello: 1, $db: 'admin', big: 3e10, half: 1.5, yes: true });
    expect(read(bytes)).toEqual({ hello: 1, $db: 'admin', big: 3e10, half: 1.5, yes: true });
    expect(() => encodeDocument({ 'a\0b': 1 })).toThrow(BsonError);
  });

  it('reads every kind of value a hello or buildInfo reply holds', () => {
    const when = new Date('2026-11-29T10:00:00Z');
    const bytes = doc(
      el(0x01, 'ok', double(1)),
      el(0x02, 'version', string('7.0.4')),
      el(0x03, 'topologyVersion', doc(el(0x07, 'processId', Buffer.alloc(12, 0xab)))),
      el(
        0x04,
        'hosts',
        doc(el(0x02, '0', string('db1:27017')), el(0x02, '1', string('db2:27017'))),
      ),
      el(0x05, 'raw', Buffer.concat([int32(2), Buffer.from([0]), Buffer.from([7, 9])])),
      el(0x08, 'isWritablePrimary', Buffer.from([1])),
      el(0x09, 'localTime', int64(BigInt(when.getTime()))),
      el(0x0a, 'nothing', Buffer.alloc(0)),
      el(0x0b, 'pattern', Buffer.from('^a\0i\0')),
      el(0x10, 'maxWireVersion', int32(21)),
      el(0x11, 'operationTime', int64(5n)),
      el(0x12, 'big', int64(9_007_199_254_740_993n)),
      el(0x13, 'decimal', Buffer.alloc(16, 1)),
      el(0xff, 'min', Buffer.alloc(0)),
    );
    expect(read(bytes)).toEqual({
      ok: 1,
      version: '7.0.4',
      topologyVersion: { processId: 'ab'.repeat(12) },
      hosts: ['db1:27017', 'db2:27017'],
      raw: new Uint8Array([7, 9]),
      isWritablePrimary: true,
      localTime: when,
      nothing: null,
      pattern: '/^a/i',
      maxWireVersion: 21,
      operationTime: 5n,
      big: 9_007_199_254_740_993n,
      decimal: '01'.repeat(16),
      min: null,
    });
  });

  it('refuses anything short, too long, unknown or too deep', () => {
    const good = doc(el(0x02, 'a', string('b')));
    const refuse = (bytes: Buffer) => expect(() => read(bytes)).toThrow(BsonError);
    refuse(good.subarray(0, good.length - 2));
    refuse(Buffer.concat([int32(500), good.subarray(4)]));
    refuse(Buffer.concat([good.subarray(0, good.length - 1), Buffer.from([1])]));
    refuse(doc(el(0x02, 'a', Buffer.concat([int32(99), Buffer.from('b\0')]))));
    refuse(doc(el(0x08, 'flag', Buffer.from([2]))));
    refuse(doc(el(0x0c, 'pointer', Buffer.alloc(12))));
    let deep = doc(el(0x10, 'x', int32(1)));
    for (let level = 0; level < 40; level++) deep = doc(el(0x03, 'in', deep));
    refuse(deep);
    expect(() => read(Buffer.alloc(3))).toThrow(BsonError);
  });

  it('keeps a key named __proto__ as a plain field, never as the prototype', () => {
    const value = read(doc(el(0x03, '__proto__', doc(el(0x08, 'polluted', Buffer.from([1]))))));
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(Object.keys(value)).toEqual(['__proto__']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
