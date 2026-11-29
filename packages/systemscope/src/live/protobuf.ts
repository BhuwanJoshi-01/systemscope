/**
 * Just enough of the protobuf wire format to read OpenTelemetry exports, and to write the small
 * answers OTLP expects. Every length is checked against what is left, so a truncated or hostile
 * message throws instead of reading past its end.
 */

/** Thrown for input that is not a valid protobuf message. */
export class WireError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WireError';
  }
}

/** Wire types: how each field's value is laid out. */
export const Wire = { varint: 0, fixed64: 1, bytes: 2, fixed32: 5 } as const;

const utf8 = new TextDecoder('utf-8');

/** Reads one message. Nested messages are read by a new reader over their bytes. */
export class Reader {
  readonly #buf: Uint8Array;
  readonly #view: DataView;
  #pos = 0;

  constructor(buf: Uint8Array) {
    this.#buf = buf;
    this.#view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get done(): boolean {
    return this.#pos >= this.#buf.length;
  }

  #need(count: number): void {
    if (count < 0 || this.#pos + count > this.#buf.length) {
      throw new WireError('The message ends in the middle of a field.');
    }
  }

  /** The next field's number and wire type. */
  tag(): { field: number; wire: number } {
    const tag = this.varint();
    const field = Math.floor(tag / 8);
    if (field === 0) throw new WireError('A field number of 0 is not allowed.');
    return { field, wire: tag % 8 };
  }

  /** A varint up to 2^53, as a number: lengths, enums, counts, booleans. */
  varint(): number {
    let result = 0;
    let scale = 1;
    for (let i = 0; i < 10; i++) {
      this.#need(1);
      const byte = this.#buf[this.#pos++] as number;
      result += (byte & 0x7f) * scale;
      if (byte < 0x80) {
        if (!Number.isSafeInteger(result)) throw new WireError('A number is too large.');
        return result;
      }
      scale *= 128;
    }
    throw new WireError('A number runs past ten bytes.');
  }

  /** A varint read in full, as a signed 64-bit integer: int64 values. */
  int64(): bigint {
    let result = 0n;
    for (let i = 0n; i < 10n; i++) {
      this.#need(1);
      const byte = this.#buf[this.#pos++] as number;
      result |= BigInt(byte & 0x7f) << (7n * i);
      if (byte < 0x80) return BigInt.asIntN(64, result);
    }
    throw new WireError('A number runs past ten bytes.');
  }

  fixed32(): number {
    this.#need(4);
    const value = this.#view.getUint32(this.#pos, true);
    this.#pos += 4;
    return value;
  }

  fixed64(): bigint {
    this.#need(8);
    const value = this.#view.getBigUint64(this.#pos, true);
    this.#pos += 8;
    return value;
  }

  double(): number {
    this.#need(8);
    const value = this.#view.getFloat64(this.#pos, true);
    this.#pos += 8;
    return value;
  }

  /** A length-delimited field: bytes, a string, or a nested message. */
  bytes(): Uint8Array {
    const length = this.varint();
    this.#need(length);
    const value = this.#buf.subarray(this.#pos, this.#pos + length);
    this.#pos += length;
    return value;
  }

  string(): string {
    return utf8.decode(this.bytes());
  }

  /** A nested message, read by a reader of its own. */
  message(): Reader {
    return new Reader(this.bytes());
  }

  /** Moves past a field this reader does not need. */
  skip(wire: number): void {
    switch (wire) {
      case Wire.varint:
        this.varint();
        return;
      case Wire.fixed64:
        this.#need(8);
        this.#pos += 8;
        return;
      case Wire.bytes:
        this.bytes();
        return;
      case Wire.fixed32:
        this.#need(4);
        this.#pos += 4;
        return;
      default:
        // Groups (3 and 4) were never used by OTLP; anything else is not protobuf.
        throw new WireError(`Wire type ${wire} is not supported.`);
    }
  }
}

/** Writes a message, for the answers OTLP expects. */
export class Writer {
  readonly #parts: number[] = [];

  #varint(value: number | bigint): void {
    let rest = BigInt.asUintN(64, BigInt(value));
    while (rest >= 0x80n) {
      this.#parts.push(Number(rest & 0x7fn) | 0x80);
      rest >>= 7n;
    }
    this.#parts.push(Number(rest));
  }

  #tag(field: number, wire: number): void {
    this.#varint(field * 8 + wire);
  }

  varint(field: number, value: number | bigint): this {
    this.#tag(field, Wire.varint);
    this.#varint(value);
    return this;
  }

  bytes(field: number, value: Uint8Array): this {
    this.#tag(field, Wire.bytes);
    this.#varint(value.length);
    for (const byte of value) this.#parts.push(byte);
    return this;
  }

  string(field: number, value: string): this {
    return this.bytes(field, new TextEncoder().encode(value));
  }

  message(field: number, write: (inner: Writer) => void): this {
    const inner = new Writer();
    write(inner);
    return this.bytes(field, inner.finish());
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.#parts);
  }
}
