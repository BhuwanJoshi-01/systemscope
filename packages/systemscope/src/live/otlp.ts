import { Reader, Wire, WireError, Writer } from './protobuf.ts';

/**
 * OpenTelemetry trace exports (OTLP), decoded from protobuf or from JSON into one shape. Only
 * what live mode can use is read; everything else, such as span events and links, is skipped.
 * Field numbers are from opentelemetry-proto: collector/trace/v1, trace/v1, common/v1.
 */

export type AttributeValue =
  | string
  | number
  | boolean
  | AttributeValue[]
  | { [key: string]: AttributeValue };

/** Span kinds, by their protobuf number. */
export const SPAN_KINDS = [
  'unspecified',
  'internal',
  'server',
  'client',
  'producer',
  'consumer',
] as const;
export type SpanKind = (typeof SPAN_KINDS)[number];

const STATUSES = ['unset', 'ok', 'error'] as const;
export type SpanStatus = (typeof STATUSES)[number];

/** A span as it arrived, decoded. */
export interface ReceivedSpan {
  /** 32 lowercase hex digits. */
  traceId: string;
  /** 16 lowercase hex digits. */
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: SpanKind;
  /** Unix time, in nanoseconds. */
  startNs: bigint;
  endNs: bigint;
  attributes: Record<string, AttributeValue>;
  status: SpanStatus;
  statusMessage?: string;
  /** The attributes of the resource that sent it: `service.name` and the like. */
  resource: Record<string, AttributeValue>;
}

export interface DecodedTraces {
  spans: ReceivedSpan[];
  /** Spans left out: ids of the wrong length, or more spans than one request may carry. */
  rejected: number;
}

/** Most spans one request may carry; the rest are rejected, and the exporter told so. */
export const MAX_SPANS = 10_000;
/** How deep arrays and maps inside an attribute may nest before the attribute is dropped. */
const MAX_DEPTH = 8;

/** An object with no prototype, so that no key, `__proto__` included, can change one. */
const record = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;

const hexOf = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

/** An int64 as a number when it fits exactly, else as its decimal digits. */
const int64Value = (value: bigint): number | string =>
  value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(value)
    : value.toString();

class Collector {
  readonly spans: ReceivedSpan[] = [];
  rejected = 0;

  add(span: ReceivedSpan | undefined): void {
    if (!span || this.spans.length >= MAX_SPANS) this.rejected++;
    else this.spans.push(span);
  }
}

// ---- protobuf ----------------------------------------------------------------------------------

function expect(wire: number, expected: number, what: string): void {
  if (wire !== expected) throw new WireError(`${what} has the wrong wire type.`);
}

function anyValue(reader: Reader, depth: number): AttributeValue | undefined {
  let value: AttributeValue | undefined;
  while (!reader.done) {
    const { field, wire } = reader.tag();
    switch (field) {
      case 1:
        expect(wire, Wire.bytes, 'A string value');
        value = reader.string();
        break;
      case 2:
        expect(wire, Wire.varint, 'A bool value');
        value = reader.varint() !== 0;
        break;
      case 3:
        expect(wire, Wire.varint, 'An int value');
        value = int64Value(reader.int64());
        break;
      case 4:
        expect(wire, Wire.fixed64, 'A double value');
        value = reader.double();
        break;
      case 5: {
        expect(wire, Wire.bytes, 'An array value');
        const items = reader.message();
        const list: AttributeValue[] = [];
        while (!items.done) {
          const item = items.tag();
          if (item.field === 1 && item.wire === Wire.bytes && depth < MAX_DEPTH) {
            const inner = anyValue(items.message(), depth + 1);
            if (inner !== undefined) list.push(inner);
          } else items.skip(item.wire);
        }
        value = depth < MAX_DEPTH ? list : undefined;
        break;
      }
      case 6: {
        expect(wire, Wire.bytes, 'A key-value list');
        const entries = reader.message();
        const map = record<AttributeValue>();
        while (!entries.done) {
          const entry = entries.tag();
          if (entry.field === 1 && entry.wire === Wire.bytes && depth < MAX_DEPTH) {
            const pair = keyValue(entries.message(), depth + 1);
            if (pair) map[pair[0]] = pair[1];
          } else entries.skip(entry.wire);
        }
        value = depth < MAX_DEPTH ? map : undefined;
        break;
      }
      case 7:
        expect(wire, Wire.bytes, 'A bytes value');
        value = hexOf(reader.bytes());
        break;
      default:
        reader.skip(wire);
    }
  }
  return value;
}

function keyValue(reader: Reader, depth: number): [string, AttributeValue] | undefined {
  let key: string | undefined;
  let value: AttributeValue | undefined;
  while (!reader.done) {
    const { field, wire } = reader.tag();
    if (field === 1) {
      expect(wire, Wire.bytes, 'An attribute key');
      key = reader.string();
    } else if (field === 2) {
      expect(wire, Wire.bytes, 'An attribute value');
      value = anyValue(reader.message(), depth);
    } else reader.skip(wire);
  }
  return key !== undefined && value !== undefined ? [key, value] : undefined;
}

/** Reads the key-value message under the reader into `into`, when it is a complete one. */
function attribute(reader: Reader, into: Record<string, AttributeValue>): void {
  const pair = keyValue(reader.message(), 0);
  if (pair) into[pair[0]] = pair[1];
}

function spanFromProtobuf(
  reader: Reader,
  resource: Record<string, AttributeValue>,
): ReceivedSpan | undefined {
  let traceId: Uint8Array | undefined;
  let spanId: Uint8Array | undefined;
  let parent: Uint8Array | undefined;
  let name = '';
  let kind = 0;
  let startNs = 0n;
  let endNs = 0n;
  let status = 0;
  let statusMessage: string | undefined;
  const attributes = record<AttributeValue>();
  while (!reader.done) {
    const { field, wire } = reader.tag();
    switch (field) {
      case 1:
        expect(wire, Wire.bytes, 'A trace id');
        traceId = reader.bytes();
        break;
      case 2:
        expect(wire, Wire.bytes, 'A span id');
        spanId = reader.bytes();
        break;
      case 4:
        expect(wire, Wire.bytes, 'A parent span id');
        parent = reader.bytes();
        break;
      case 5:
        expect(wire, Wire.bytes, 'A span name');
        name = reader.string();
        break;
      case 6:
        expect(wire, Wire.varint, 'A span kind');
        kind = reader.varint();
        break;
      case 7:
        expect(wire, Wire.fixed64, 'A start time');
        startNs = reader.fixed64();
        break;
      case 8:
        expect(wire, Wire.fixed64, 'An end time');
        endNs = reader.fixed64();
        break;
      case 9:
        expect(wire, Wire.bytes, 'A span attribute');
        attribute(reader, attributes);
        break;
      case 15: {
        expect(wire, Wire.bytes, 'A span status');
        const inner = reader.message();
        while (!inner.done) {
          const tag = inner.tag();
          if (tag.field === 2 && tag.wire === Wire.bytes) statusMessage = inner.string();
          else if (tag.field === 3 && tag.wire === Wire.varint) status = inner.varint();
          else inner.skip(tag.wire);
        }
        break;
      }
      default:
        reader.skip(wire);
    }
  }
  return toSpan(
    traceId && hexOf(traceId),
    spanId && hexOf(spanId),
    parent && parent.length > 0 ? hexOf(parent) : undefined,
    { name, kind, startNs, endNs, status, statusMessage, attributes, resource },
  );
}

/** Reads an `ExportTraceServiceRequest` in protobuf. Throws `WireError` on broken input. */
export function decodeProtobuf(body: Uint8Array): DecodedTraces {
  const out = new Collector();
  const request = new Reader(body);
  while (!request.done) {
    const { field, wire } = request.tag();
    if (field !== 1) {
      request.skip(wire);
      continue;
    }
    expect(wire, Wire.bytes, 'Resource spans');
    // Fields may come in any order: the resource can follow the spans it describes.
    const resourceSpans = request.message();
    const resource = record<AttributeValue>();
    const scopes: Reader[] = [];
    while (!resourceSpans.done) {
      const tag = resourceSpans.tag();
      if (tag.field === 1 && tag.wire === Wire.bytes) {
        const inner = resourceSpans.message();
        while (!inner.done) {
          const attr = inner.tag();
          if (attr.field === 1 && attr.wire === Wire.bytes) attribute(inner, resource);
          else inner.skip(attr.wire);
        }
      } else if (tag.field === 2 && tag.wire === Wire.bytes) scopes.push(resourceSpans.message());
      else resourceSpans.skip(tag.wire);
    }
    for (const scope of scopes) {
      while (!scope.done) {
        const tag = scope.tag();
        if (tag.field === 2 && tag.wire === Wire.bytes) {
          out.add(spanFromProtobuf(scope.message(), resource));
        } else scope.skip(tag.wire);
      }
    }
  }
  return { spans: out.spans, rejected: out.rejected };
}

// ---- JSON --------------------------------------------------------------------------------------

/** Thrown for JSON that is not an OTLP export. */
export class OtlpJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OtlpJsonError';
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A trace or span id: hex, as OTLP JSON writes them, or base64, as plain protobuf JSON would. */
function idFromJson(value: unknown, bytes: number): string | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  if (value.length === bytes * 2 && /^[0-9a-f]+$/i.test(value)) return value.toLowerCase();
  const decoded = Buffer.from(value, 'base64');
  return decoded.length === bytes ? decoded.toString('hex') : 'invalid';
}

function int64FromJson(value: unknown): bigint {
  if (typeof value === 'number' && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  return 0n;
}

/** An enum, as OTLP JSON writes it (a number), or by name, as some exporters did. */
function enumFromJson(value: unknown, names: readonly string[], prefix: string): number {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string') {
    const index = names.indexOf(value.toLowerCase().replace(prefix, ''));
    return index === -1 ? 0 : index;
  }
  return 0;
}

function anyValueFromJson(value: unknown, depth: number): AttributeValue | undefined {
  if (!isObject(value) || depth > MAX_DEPTH) return undefined;
  if (typeof value.stringValue === 'string') return value.stringValue;
  if (typeof value.boolValue === 'boolean') return value.boolValue;
  if (value.intValue !== undefined) return int64Value(int64FromJson(value.intValue));
  if (value.doubleValue !== undefined) {
    const number = Number(value.doubleValue);
    return Number.isNaN(number) ? undefined : number;
  }
  if (isObject(value.arrayValue)) {
    return list(value.arrayValue.values).flatMap((item) => {
      const inner = anyValueFromJson(item, depth + 1);
      return inner === undefined ? [] : [inner];
    });
  }
  if (isObject(value.kvlistValue)) return attributesFromJson(value.kvlistValue.values, depth + 1);
  if (typeof value.bytesValue === 'string') {
    return Buffer.from(value.bytesValue, 'base64').toString('hex');
  }
  return undefined;
}

function attributesFromJson(values: unknown, depth = 0): Record<string, AttributeValue> {
  const out = record<AttributeValue>();
  for (const entry of list(values)) {
    if (!isObject(entry) || typeof entry.key !== 'string') continue;
    const value = anyValueFromJson(entry.value, depth);
    if (value !== undefined) out[entry.key] = value;
  }
  return out;
}

/** Reads an `ExportTraceServiceRequest` in OTLP JSON. Throws on JSON that is not one. */
export function decodeJson(text: string): DecodedTraces {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new OtlpJsonError('The body is not JSON.');
  }
  if (!isObject(body)) throw new OtlpJsonError('An OTLP export is a JSON object.');
  const out = new Collector();
  for (const resourceSpans of list(body.resourceSpans)) {
    if (!isObject(resourceSpans)) continue;
    const resource = attributesFromJson(
      isObject(resourceSpans.resource) ? resourceSpans.resource.attributes : undefined,
    );
    // Exporters before OTLP 0.15 called scopes "instrumentation libraries".
    const scopes = [
      ...list(resourceSpans.scopeSpans),
      ...list(resourceSpans.instrumentationLibrarySpans),
    ];
    for (const scope of scopes) {
      if (!isObject(scope)) continue;
      for (const span of list(scope.spans)) {
        if (!isObject(span)) {
          out.add(undefined);
          continue;
        }
        const status = isObject(span.status) ? span.status : {};
        out.add(
          toSpan(
            idFromJson(span.traceId, 16),
            idFromJson(span.spanId, 8),
            idFromJson(span.parentSpanId, 8),
            {
              name: typeof span.name === 'string' ? span.name : '',
              kind: enumFromJson(span.kind, SPAN_KINDS, 'span_kind_'),
              startNs: int64FromJson(span.startTimeUnixNano),
              endNs: int64FromJson(span.endTimeUnixNano),
              status: enumFromJson(status.code, STATUSES, 'status_code_'),
              statusMessage: typeof status.message === 'string' ? status.message : undefined,
              attributes: attributesFromJson(span.attributes),
              resource,
            },
          ),
        );
      }
    }
  }
  return { spans: out.spans, rejected: out.rejected };
}

// ---- both --------------------------------------------------------------------------------------

/** A span from its decoded parts, or nothing when its ids are not the size OTLP requires. */
function toSpan(
  traceId: string | undefined,
  spanId: string | undefined,
  parentSpanId: string | undefined,
  rest: {
    name: string;
    kind: number;
    startNs: bigint;
    endNs: bigint;
    status: number;
    statusMessage: string | undefined;
    attributes: Record<string, AttributeValue>;
    resource: Record<string, AttributeValue>;
  },
): ReceivedSpan | undefined {
  const valid = (id: string | undefined, digits: number) =>
    id !== undefined && id.length === digits && /^[0-9a-f]+$/.test(id) && !/^0+$/.test(id);
  if (!valid(traceId, 32) || !valid(spanId, 16)) return undefined;
  return {
    traceId: traceId as string,
    spanId: spanId as string,
    ...(valid(parentSpanId, 16) ? { parentSpanId } : {}),
    name: rest.name,
    kind: SPAN_KINDS[rest.kind] ?? 'unspecified',
    startNs: rest.startNs,
    // biome-ignore lint/complexity/useMathMinMax: these are bigints, which Math.max does not take.
    endNs: rest.endNs < rest.startNs ? rest.startNs : rest.endNs,
    attributes: rest.attributes,
    status: STATUSES[rest.status] ?? 'unset',
    ...(rest.statusMessage ? { statusMessage: rest.statusMessage } : {}),
    resource: rest.resource,
  };
}

/** Milliseconds since the Unix epoch, to the microsecond, from nanoseconds. */
export const msOf = (ns: bigint): number => Number(ns / 1_000n) / 1000;

/**
 * The answer an exporter expects, in the encoding it sent: empty on success, or how many spans
 * were left out and why. OTLP clients must not send those again.
 */
export function answerProtobuf(rejected: number, message: string): Uint8Array {
  if (rejected === 0) return new Uint8Array(0);
  return new Writer()
    .message(1, (partial) => partial.varint(1, rejected).string(2, message))
    .finish();
}

export function answerJson(rejected: number, message: string): string {
  if (rejected === 0) return '{}';
  return JSON.stringify({
    partialSuccess: { rejectedSpans: String(rejected), errorMessage: message },
  });
}
