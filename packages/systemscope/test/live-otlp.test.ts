import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  answerJson,
  answerProtobuf,
  decodeJson,
  decodeProtobuf,
  MAX_SPANS,
  msOf,
  type ReceivedSpan,
} from '../src/live/otlp.ts';
import { Reader, WireError } from '../src/live/protobuf.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/otlp/${name}`, import.meta.url));

const TRACE = '5b8efff798038103d269b633813fc60c';
const T0 = 1_700_000_000_000_000_000n;
const at = (ms: number) => T0 + BigInt(ms * 1_000_000);

/** What every exporter wrote, whatever its language: see fixtures/otlp/generators. */
const TRACE_SPANS = [
  {
    service: 'web-shop',
    spanId: '1111111111111111',
    name: 'GET',
    kind: 'client',
    startNs: at(0),
    endNs: at(25),
    status: 'unset',
    attributes: {
      'http.request.method': 'GET',
      'url.full': 'http://127.0.0.1:4401/products/42?session=abc',
      'server.address': '127.0.0.1',
      'server.port': 4401,
    },
  },
  {
    service: 'shop-api',
    spanId: '2222222222222222',
    parentSpanId: '1111111111111111',
    name: 'GET /products/:id',
    kind: 'server',
    startNs: at(2),
    endNs: at(22),
    status: 'unset',
    attributes: {
      'http.request.method': 'GET',
      'http.route': '/products/:id',
      'url.path': '/products/42',
      'http.response.status_code': 200,
    },
  },
  {
    service: 'shop-api',
    spanId: '3333333333333333',
    parentSpanId: '2222222222222222',
    name: 'SELECT shop.products',
    kind: 'client',
    startNs: at(4),
    endNs: at(9),
    status: 'ok',
    attributes: {
      'db.system.name': 'postgresql',
      'db.query.text': 'SELECT * FROM products WHERE id = $1',
      'server.address': 'db',
      'server.port': 5432,
    },
  },
  {
    service: 'shop-api',
    spanId: '4444444444444444',
    parentSpanId: '2222222222222222',
    name: 'POST',
    kind: 'client',
    startNs: at(10),
    endNs: at(18),
    status: 'error',
    statusMessage: 'Payment Required',
    attributes: {
      'http.method': 'POST',
      'http.url': 'https://api.stripe.com/v1/charges?api_key=sk_test_fixture',
      'net.peer.name': 'api.stripe.com',
      'http.status_code': 402,
    },
  },
  {
    service: 'shop-api',
    spanId: '5555555555555555',
    parentSpanId: '2222222222222222',
    name: 'orders publish',
    kind: 'producer',
    startNs: at(19),
    endNs: at(20),
    status: 'unset',
    attributes: {
      'messaging.system': 'kafka',
      'messaging.destination.name': 'orders',
      'messaging.operation': 'publish',
    },
  },
  {
    service: 'shop-api',
    spanId: '6666666666666666',
    parentSpanId: '2222222222222222',
    name: 'price',
    kind: 'internal',
    startNs: at(20),
    endNs: at(21),
    status: 'unset',
    attributes: {
      'test.string': 'x',
      'test.bool': true,
      'test.int': 42,
      'test.negative': -5,
      'test.double': 2.5,
      'test.array': ['a', 'b'],
    },
  },
];

/** A span reduced to what the fixtures pin down, attributes copied into plain objects. */
const summary = (span: ReceivedSpan) => ({
  service: span.resource['service.name'],
  spanId: span.spanId,
  ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
  name: span.name,
  kind: span.kind,
  startNs: span.startNs,
  endNs: span.endNs,
  status: span.status,
  ...(span.statusMessage ? { statusMessage: span.statusMessage } : {}),
  attributes: JSON.parse(JSON.stringify(span.attributes)),
});

const decoded = (spans: ReceivedSpan[]) => {
  expect(new Set(spans.map((span) => span.traceId))).toEqual(new Set([TRACE]));
  return spans.map(summary).sort((a, b) => a.spanId.localeCompare(b.spanId));
};

describe('decoding OTLP traces', () => {
  it('reads what the JavaScript SDK sends, in protobuf and in JSON', () => {
    const binary = decodeProtobuf(fixture('node.pb'));
    const json = decodeJson(fixture('node.json').toString('utf8'));
    expect(binary.rejected).toBe(0);
    expect(json.rejected).toBe(0);
    expect(decoded(binary.spans)).toEqual(TRACE_SPANS);
    expect(decoded(json.spans)).toEqual(TRACE_SPANS);
  });

  it('reads what the Python SDK sends, an int64 past 2^53 included', () => {
    const { spans, rejected } = decodeProtobuf(fixture('python.pb'));
    expect(rejected).toBe(0);
    const expected = structuredClone(TRACE_SPANS);
    Object.assign(expected[5]?.attributes ?? {}, { 'test.big': '9007199254740993' });
    expect(decoded(spans)).toEqual(expected);
  });

  it("reads Go's official OTLP types, with maps and bytes", () => {
    const { spans, rejected } = decodeProtobuf(fixture('go.pb'));
    expect(rejected).toBe(0);
    const expected = structuredClone(TRACE_SPANS);
    Object.assign(expected[5]?.attributes ?? {}, {
      'test.big': '9007199254740993',
      'test.map': { tier: 'gold', seats: 3 },
      'test.bytes': 'cafe',
    });
    expect(decoded(spans)).toEqual(expected);
  });

  it('turns nanoseconds into milliseconds, to the microsecond', () => {
    expect(msOf(1_700_000_000_123_456_789n)).toBe(1_700_000_000_123.456);
  });

  it('refuses a protobuf body cut short, and JSON that is not an export', () => {
    const body = fixture('node.pb');
    expect(() => decodeProtobuf(body.subarray(0, body.length - 7))).toThrow(WireError);
    expect(() => decodeJson('{"resourceSpans": [')).toThrow('The body is not JSON.');
    expect(() => decodeJson('[]')).toThrow('An OTLP export is a JSON object.');
    expect(decodeJson('{}')).toEqual({ spans: [], rejected: 0 });
  });

  it('leaves out spans whose ids are the wrong size, and counts them', () => {
    const span = (traceId: string, spanId: string) => ({ traceId, spanId, name: 'x' });
    const { spans, rejected } = decodeJson(
      JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  span(TRACE, '1111111111111111'),
                  span('abc', '1111111111111111'),
                  span(TRACE, '00000000000000000'),
                  span('00000000000000000000000000000000', '1111111111111111'),
                  'not a span',
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(spans.map((each) => each.spanId)).toEqual(['1111111111111111']);
    expect(rejected).toBe(4);
  });

  it('accepts what older exporters wrote: base64 ids, enum names, instrumentation libraries', () => {
    const { spans } = decodeJson(
      JSON.stringify({
        resourceSpans: [
          {
            instrumentationLibrarySpans: [
              {
                spans: [
                  {
                    traceId: Buffer.from(TRACE, 'hex').toString('base64'),
                    spanId: Buffer.from('2222222222222222', 'hex').toString('base64'),
                    name: 'old',
                    kind: 'SPAN_KIND_SERVER',
                    startTimeUnixNano: 1_700_000_000_000_000_000,
                    status: { code: 'STATUS_CODE_ERROR' },
                  },
                ],
              },
            ],
          },
        ],
      }),
    );
    expect(spans).toMatchObject([
      { traceId: TRACE, spanId: '2222222222222222', kind: 'server', status: 'error' },
    ]);
  });

  it('keeps an attribute called __proto__ as just an attribute', () => {
    const { spans } = decodeJson(
      `{"resourceSpans":[{"scopeSpans":[{"spans":[{"traceId":"${TRACE}","spanId":"1111111111111111","attributes":[{"key":"__proto__","value":{"stringValue":"x"}},{"key":"constructor","value":{"stringValue":"y"}}]}]}]}]}`,
    );
    const attributes = spans[0]?.attributes ?? {};
    expect(Object.getPrototypeOf(attributes)).toBe(null);
    expect(Object.keys(attributes)).toEqual(['__proto__', 'constructor']);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it(`takes at most ${MAX_SPANS.toLocaleString('en')} spans from one request`, () => {
    const spans = Array.from({ length: MAX_SPANS + 3 }, (_, n) => ({
      traceId: TRACE,
      spanId: (n + 1).toString(16).padStart(16, '0'),
    }));
    const result = decodeJson(JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }));
    expect(result.spans).toHaveLength(MAX_SPANS);
    expect(result.rejected).toBe(3);
  });
});

describe('answering an exporter', () => {
  it('says nothing on success, and how many spans were left out otherwise', () => {
    expect(answerProtobuf(0, '')).toEqual(new Uint8Array(0));
    expect(answerJson(0, '')).toBe('{}');
    expect(JSON.parse(answerJson(3, 'Too many spans'))).toEqual({
      partialSuccess: { rejectedSpans: '3', errorMessage: 'Too many spans' },
    });
    // ExportTraceServiceResponse { partial_success = 1 { rejected_spans = 1, error_message = 2 } }
    const outer = new Reader(answerProtobuf(3, 'Too many spans'));
    expect(outer.tag().field).toBe(1);
    const partial = outer.message();
    expect(partial.tag().field).toBe(1);
    expect(partial.int64()).toBe(3n);
    expect(partial.tag().field).toBe(2);
    expect(partial.string()).toBe('Too many spans');
  });
});
