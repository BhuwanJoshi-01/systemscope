import { describe, expect, it } from 'vitest';
import { Reader, Wire, WireError, Writer } from '../src/live/protobuf.ts';

/** Bytes from hex, spaces allowed: "08 96 01". */
const hex = (text: string) =>
  Uint8Array.from((text.replace(/\s+/g, '').match(/../g) ?? []).map((pair) => parseInt(pair, 16)));

describe('reading protobuf', () => {
  it('reads varints, tags and nested messages', () => {
    // field 1, varint 150 (the protobuf docs' own example), then field 2, the string "hi"
    const reader = new Reader(hex('08 9601 12 02 6869'));
    expect(reader.tag()).toEqual({ field: 1, wire: Wire.varint });
    expect(reader.varint()).toBe(150);
    expect(reader.tag()).toEqual({ field: 2, wire: Wire.bytes });
    expect(reader.string()).toBe('hi');
    expect(reader.done).toBe(true);
  });

  it('reads fixed-width numbers little-endian, and int64 in full', () => {
    const reader = new Reader(
      hex(
        '04030201' + // fixed32 0x01020304
          '15cd853dfe9c9717' + // fixed64 1_700_000_000_123_456_789 (nanoseconds)
          '000000000000f83f' + // double 1.5
          'ffffffffffffffffff01', // int64 -1: ten bytes of two's complement
      ),
    );
    expect(reader.fixed32()).toBe(0x01020304);
    expect(reader.fixed64()).toBe(1_700_000_000_123_456_789n);
    expect(reader.double()).toBe(1.5);
    expect(reader.int64()).toBe(-1n);
    expect(reader.done).toBe(true);
  });

  it('skips fields it does not need, of every wire type', () => {
    const reader = new Reader(
      Uint8Array.from([
        ...new Writer().varint(1, 7).string(2, 'skipped').varint(9, 42).finish(),
        ...hex('19 0102030405060708'), // field 3, fixed64
        ...hex('25 01020304'), // field 4, fixed32
        ...hex('28 05'), // field 5, varint 5
      ]),
    );
    const seen: number[] = [];
    while (!reader.done) {
      const { field, wire } = reader.tag();
      if (field === 5) seen.push(reader.varint());
      else reader.skip(wire);
    }
    expect(seen).toEqual([5]);
  });

  it('refuses messages that are cut short or not protobuf at all', () => {
    const fails = (input: string, read: (reader: Reader) => unknown) =>
      expect(() => read(new Reader(hex(input)))).toThrow(WireError);
    // a string that claims 5 bytes but has 2
    fails('0a 05 6869', (r) => {
      r.tag();
      return r.bytes();
    });
    // a varint whose last byte says more follows
    fails('08 96', (r) => {
      r.tag();
      return r.varint();
    });
    // eleven continuation bytes
    fails('ffffffffffffffffffffff', (r) => r.int64());
    // a fixed64 with 3 bytes left
    fails('010203', (r) => r.fixed64());
    // field number 0, and the group wire types protobuf 3 never uses
    fails('00', (r) => r.tag());
    fails('0b', (r) => r.skip(r.tag().wire));
  });
});

describe('writing protobuf', () => {
  it('writes what the reader reads back', () => {
    const written = new Writer()
      .message(1, (inner) => inner.varint(1, 3).string(2, 'too many spans'))
      .finish();
    const outer = new Reader(written);
    expect(outer.tag()).toEqual({ field: 1, wire: Wire.bytes });
    const inner = outer.message();
    expect(inner.tag().field).toBe(1);
    expect(inner.int64()).toBe(3n);
    expect(inner.tag().field).toBe(2);
    expect(inner.string()).toBe('too many spans');
  });

  it('writes negative int64 as ten bytes, as protobuf does', () => {
    expect(new Writer().varint(1, -1n).finish()).toEqual(hex('08 ffffffffffffffffff01'));
  });
});
