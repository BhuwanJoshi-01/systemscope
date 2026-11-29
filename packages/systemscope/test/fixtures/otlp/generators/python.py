"""Writes python.pb: the trace node.mjs writes, encoded by the OpenTelemetry Python SDK's own
OTLP encoder, which opentelemetry-exporter-otlp-proto-http sends. One attribute more: an integer
past 2^53, which JavaScript numbers cannot hold.

It is not part of the build. To write the fixture again, in a new virtual environment:
  pip install opentelemetry-sdk==1.45.2 opentelemetry-exporter-otlp-proto-common==1.45.2
  python <this file> <fixtures folder>
"""

import sys
from pathlib import Path

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.common.trace_encoder import encode_spans
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.sdk.trace.id_generator import IdGenerator
from opentelemetry.trace import (
    Link,
    NonRecordingSpan,
    SpanContext,
    SpanKind,
    Status,
    StatusCode,
    TraceFlags,
)

TRACE = 0x5B8EFFF798038103D269B633813FC60C
T0 = 1_700_000_000 * 1_000_000_000


def at(ms):
    """A time `ms` after the trace started, in nanoseconds."""
    return T0 + round(ms * 1_000_000)


class Fixed(IdGenerator):
    def __init__(self, span_ids):
        self.span_ids = list(span_ids)

    def generate_trace_id(self):
        return TRACE

    def generate_span_id(self):
        return self.span_ids.pop(0)


def service(name, span_ids):
    exporter = InMemorySpanExporter()
    provider = TracerProvider(
        resource=Resource.create({"service.name": name, "service.version": "1.4.2"}),
        id_generator=Fixed(span_ids),
    )
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    return provider.get_tracer("fixture", "1.0.0"), exporter


web, web_spans = service("web-shop", [0x1111111111111111])
api, api_spans = service(
    "shop-api",
    [0x2222222222222222, 0x3333333333333333, 0x4444444444444444, 0x5555555555555555, 0x6666666666666666],
)

fetch = web.start_span(
    "GET",
    context=trace.set_span_in_context(trace.INVALID_SPAN),
    kind=SpanKind.CLIENT,
    start_time=at(0),
    attributes={
        "http.request.method": "GET",
        "url.full": "http://127.0.0.1:4401/products/42?session=abc",
        "server.address": "127.0.0.1",
        "server.port": 4401,
    },
)
fetch.end(end_time=at(25))

remote = trace.set_span_in_context(
    NonRecordingSpan(
        SpanContext(TRACE, 0x1111111111111111, is_remote=True, trace_flags=TraceFlags(TraceFlags.SAMPLED))
    )
)
server = api.start_span(
    "GET /products/:id",
    context=remote,
    kind=SpanKind.SERVER,
    start_time=at(2),
    attributes={
        "http.request.method": "GET",
        "http.route": "/products/:id",
        "url.path": "/products/42",
        "http.response.status_code": 200,
    },
    links=[Link(SpanContext(0x0AF7651916CD43DD8448EB211C80319C, 0xB7AD6B7169203331, is_remote=True))],
)
server.add_event("cache.miss", {"key": "products:42"}, timestamp=at(3))
inside = trace.set_span_in_context(server, remote)


def child(name, kind, start, end, attributes, status=None):
    span = api.start_span(name, context=inside, kind=kind, start_time=at(start), attributes=attributes)
    if status:
        span.set_status(status)
    span.end(end_time=at(end))


child(
    "SELECT shop.products",
    SpanKind.CLIENT,
    4,
    9,
    {
        "db.system.name": "postgresql",
        "db.query.text": "SELECT * FROM products WHERE id = $1",
        "server.address": "db",
        "server.port": 5432,
    },
    Status(StatusCode.OK),
)
child(
    "POST",
    SpanKind.CLIENT,
    10,
    18,
    {
        "http.method": "POST",
        "http.url": "https://api.stripe.com/v1/charges?api_key=sk_test_fixture",
        "net.peer.name": "api.stripe.com",
        "http.status_code": 402,
    },
    Status(StatusCode.ERROR, "Payment Required"),
)
child(
    "orders publish",
    SpanKind.PRODUCER,
    19,
    20,
    {"messaging.system": "kafka", "messaging.destination.name": "orders", "messaging.operation": "publish"},
)
child(
    "price",
    SpanKind.INTERNAL,
    20,
    21,
    {
        "test.string": "x",
        "test.bool": True,
        "test.int": 42,
        "test.negative": -5,
        "test.double": 2.5,
        "test.array": ["a", "b"],
        "test.big": 9007199254740993,
    },
)
server.end(end_time=at(22))

spans = list(web_spans.get_finished_spans()) + list(api_spans.get_finished_spans())
request = encode_spans(spans)
Path(sys.argv[1], "python.pb").write_bytes(request.SerializeToString())
print(f"wrote python.pb: {len(spans)} spans")
