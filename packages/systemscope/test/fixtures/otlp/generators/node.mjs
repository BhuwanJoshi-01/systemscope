// Writes OTLP trace fixtures with the OpenTelemetry JS SDK's own serializers:
//   node.pb    ProtobufTraceSerializer: what OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf sends
//   node.json  JsonTraceSerializer: what http/json sends
//
// It is not part of the build. To write the fixtures again, from an empty folder:
//   npm install @opentelemetry/api@1.10.0 @opentelemetry/sdk-trace@3.1.1 \
//     @opentelemetry/resources@3.1.1 @opentelemetry/core@3.1.1 @opentelemetry/otlp-transformer@0.301.2
//   node <this file> <fixtures folder>
//
// Two services in one trace: web-shop calls shop-api, which reads Postgres (new attribute
// names), calls Stripe (old names, and fails), publishes to Kafka and does some work of its own.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT_CONTEXT, SpanKind, SpanStatusCode, TraceFlags, trace } from '@opentelemetry/api';
import { JsonTraceSerializer, ProtobufTraceSerializer } from '@opentelemetry/otlp-transformer';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';

const out = process.argv[2];
if (!out) throw new Error('Say where to write the fixtures.');

const TRACE = '5b8efff798038103d269b633813fc60c';
const T0 = 1_700_000_000;
/** A time `ms` after the trace started, as the SDK's [seconds, nanoseconds]. */
const at = (ms) => [T0, Math.round(ms * 1_000_000)];

function service(name, spanIds) {
  const exporter = new InMemorySpanExporter();
  const ids = [...spanIds];
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ 'service.name': name, 'service.version': '1.4.2' }),
    idGenerator: { generateTraceId: () => TRACE, generateSpanId: () => ids.shift() },
    // SDK 3 takes options: { exporter }.
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  return { tracer: provider.getTracer('fixture', '1.0.0'), exporter, provider };
}

const web = service('web-shop', ['1111111111111111']);
const api = service('shop-api', [
  '2222222222222222',
  '3333333333333333',
  '4444444444444444',
  '5555555555555555',
  '6666666666666666',
]);

// web-shop: the browser's fetch.
const fetchSpan = web.tracer.startSpan(
  'GET',
  {
    kind: SpanKind.CLIENT,
    startTime: at(0),
    attributes: {
      'http.request.method': 'GET',
      'url.full': 'http://127.0.0.1:4401/products/42?session=abc',
      'server.address': '127.0.0.1',
      'server.port': 4401,
    },
  },
  ROOT_CONTEXT,
);
fetchSpan.end(at(25));

// shop-api: the request, its parent the fetch, as a traceparent header would make it.
const remote = trace.setSpanContext(ROOT_CONTEXT, {
  traceId: TRACE,
  spanId: '1111111111111111',
  traceFlags: TraceFlags.SAMPLED,
  isRemote: true,
});
const server = api.tracer.startSpan(
  'GET /products/:id',
  {
    kind: SpanKind.SERVER,
    startTime: at(2),
    attributes: {
      'http.request.method': 'GET',
      'http.route': '/products/:id',
      'url.path': '/products/42',
      'http.response.status_code': 200,
    },
    links: [
      { context: { traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331', traceFlags: 1 } },
    ],
  },
  remote,
);
server.addEvent('cache.miss', { key: 'products:42' }, at(3));
const inServer = trace.setSpan(remote, server);

const child = (name, kind, from, to, attributes, status) => {
  const span = api.tracer.startSpan(name, { kind, startTime: at(from), attributes }, inServer);
  if (status) span.setStatus(status);
  span.end(at(to));
};
child(
  'SELECT shop.products',
  SpanKind.CLIENT,
  4,
  9,
  {
    'db.system.name': 'postgresql',
    'db.query.text': 'SELECT * FROM products WHERE id = $1',
    'server.address': 'db',
    'server.port': 5432,
  },
  { code: SpanStatusCode.OK },
);
child(
  'POST',
  SpanKind.CLIENT,
  10,
  18,
  {
    'http.method': 'POST',
    'http.url': 'https://api.stripe.com/v1/charges?api_key=sk_test_fixture',
    'net.peer.name': 'api.stripe.com',
    'http.status_code': 402,
  },
  { code: SpanStatusCode.ERROR, message: 'Payment Required' },
);
child('orders publish', SpanKind.PRODUCER, 19, 20, {
  'messaging.system': 'kafka',
  'messaging.destination.name': 'orders',
  'messaging.operation': 'publish',
});
child('price', SpanKind.INTERNAL, 20, 21, {
  'test.string': 'x',
  'test.bool': true,
  'test.int': 42,
  'test.negative': -5,
  'test.double': 2.5,
  'test.array': ['a', 'b'],
});
server.end(at(22));

// The span processor hands spans over a moment after they end.
await Promise.all([web.provider.forceFlush(), api.provider.forceFlush()]);
const spans = [...web.exporter.getFinishedSpans(), ...api.exporter.getFinishedSpans()];
writeFileSync(join(out, 'node.pb'), ProtobufTraceSerializer.serializeRequest(spans));
writeFileSync(join(out, 'node.json'), JsonTraceSerializer.serializeRequest(spans));
console.log(`wrote node.pb and node.json: ${spans.length} spans`);
