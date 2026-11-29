// Writes go.pb: the trace node.mjs writes, built from the official generated Go types of the OTLP
// protos and encoded by google.golang.org/protobuf. It adds the attribute kinds the JS and Python
// SDKs cannot make: a key-value list, bytes, and an int64 past 2^53.
//
// It is not part of the build. To write the fixture again, from this folder:
//
//	go run . <fixtures folder>
package main

import (
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"

	coltrace "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	common "go.opentelemetry.io/proto/otlp/common/v1"
	resource "go.opentelemetry.io/proto/otlp/resource/v1"
	tracepb "go.opentelemetry.io/proto/otlp/trace/v1"
	"google.golang.org/protobuf/proto"
)

const t0 = uint64(1_700_000_000) * 1_000_000_000

// at is a time ms after the trace started, in nanoseconds.
func at(ms float64) uint64 { return t0 + uint64(ms*1_000_000) }

func id(text string) []byte {
	value, err := hex.DecodeString(text)
	if err != nil {
		panic(err)
	}
	return value
}

func attr(key string, value *common.AnyValue) *common.KeyValue {
	return &common.KeyValue{Key: key, Value: value}
}
func text(value string) *common.AnyValue {
	return &common.AnyValue{Value: &common.AnyValue_StringValue{StringValue: value}}
}
func integer(value int64) *common.AnyValue {
	return &common.AnyValue{Value: &common.AnyValue_IntValue{IntValue: value}}
}

var traceID = id("5b8efff798038103d269b633813fc60c")

func span(spanID, parentID, name string, kind tracepb.Span_SpanKind, from, to float64, attrs ...*common.KeyValue) *tracepb.Span {
	s := &tracepb.Span{
		TraceId:           traceID,
		SpanId:            id(spanID),
		Name:              name,
		Kind:              kind,
		StartTimeUnixNano: at(from),
		EndTimeUnixNano:   at(to),
		Attributes:        attrs,
		Flags:             0x301, // sampled; the parent is known to be remote, or not
		Status:            &tracepb.Status{},
	}
	if parentID != "" {
		s.ParentSpanId = id(parentID)
	}
	return s
}

func service(name string, spans ...*tracepb.Span) *tracepb.ResourceSpans {
	return &tracepb.ResourceSpans{
		Resource: &resource.Resource{Attributes: []*common.KeyValue{
			attr("service.name", text(name)),
			attr("service.version", text("1.4.2")),
		}},
		ScopeSpans: []*tracepb.ScopeSpans{{
			Scope: &common.InstrumentationScope{Name: "fixture", Version: "1.0.0"},
			Spans: spans,
		}},
	}
}

func main() {
	if len(os.Args) < 2 {
		panic("say where to write the fixture")
	}

	fetch := span("1111111111111111", "", "GET", tracepb.Span_SPAN_KIND_CLIENT, 0, 25,
		attr("http.request.method", text("GET")),
		attr("url.full", text("http://127.0.0.1:4401/products/42?session=abc")),
		attr("server.address", text("127.0.0.1")),
		attr("server.port", integer(4401)),
	)
	fetch.Flags = 0x101

	server := span("2222222222222222", "1111111111111111", "GET /products/:id", tracepb.Span_SPAN_KIND_SERVER, 2, 22,
		attr("http.request.method", text("GET")),
		attr("http.route", text("/products/:id")),
		attr("url.path", text("/products/42")),
		attr("http.response.status_code", integer(200)),
	)
	server.Events = []*tracepb.Span_Event{{
		TimeUnixNano: at(3),
		Name:         "cache.miss",
		Attributes:   []*common.KeyValue{attr("key", text("products:42"))},
	}}
	server.Links = []*tracepb.Span_Link{{
		TraceId: id("0af7651916cd43dd8448eb211c80319c"),
		SpanId:  id("b7ad6b7169203331"),
	}}

	db := span("3333333333333333", "2222222222222222", "SELECT shop.products", tracepb.Span_SPAN_KIND_CLIENT, 4, 9,
		attr("db.system.name", text("postgresql")),
		attr("db.query.text", text("SELECT * FROM products WHERE id = $1")),
		attr("server.address", text("db")),
		attr("server.port", integer(5432)),
	)
	db.Status = &tracepb.Status{Code: tracepb.Status_STATUS_CODE_OK}

	stripe := span("4444444444444444", "2222222222222222", "POST", tracepb.Span_SPAN_KIND_CLIENT, 10, 18,
		attr("http.method", text("POST")),
		attr("http.url", text("https://api.stripe.com/v1/charges?api_key=sk_test_fixture")),
		attr("net.peer.name", text("api.stripe.com")),
		attr("http.status_code", integer(402)),
	)
	stripe.Status = &tracepb.Status{Code: tracepb.Status_STATUS_CODE_ERROR, Message: "Payment Required"}

	publish := span("5555555555555555", "2222222222222222", "orders publish", tracepb.Span_SPAN_KIND_PRODUCER, 19, 20,
		attr("messaging.system", text("kafka")),
		attr("messaging.destination.name", text("orders")),
		attr("messaging.operation", text("publish")),
	)

	price := span("6666666666666666", "2222222222222222", "price", tracepb.Span_SPAN_KIND_INTERNAL, 20, 21,
		attr("test.string", text("x")),
		attr("test.bool", &common.AnyValue{Value: &common.AnyValue_BoolValue{BoolValue: true}}),
		attr("test.int", integer(42)),
		attr("test.negative", integer(-5)),
		attr("test.double", &common.AnyValue{Value: &common.AnyValue_DoubleValue{DoubleValue: 2.5}}),
		attr("test.array", &common.AnyValue{Value: &common.AnyValue_ArrayValue{ArrayValue: &common.ArrayValue{
			Values: []*common.AnyValue{text("a"), text("b")},
		}}}),
		attr("test.big", integer(9007199254740993)),
		attr("test.map", &common.AnyValue{Value: &common.AnyValue_KvlistValue{KvlistValue: &common.KeyValueList{
			Values: []*common.KeyValue{attr("tier", text("gold")), attr("seats", integer(3))},
		}}}),
		attr("test.bytes", &common.AnyValue{Value: &common.AnyValue_BytesValue{BytesValue: []byte{0xca, 0xfe}}}),
	)

	request := &coltrace.ExportTraceServiceRequest{ResourceSpans: []*tracepb.ResourceSpans{
		service("web-shop", fetch),
		service("shop-api", server, db, stripe, publish, price),
	}}
	body, err := proto.Marshal(request)
	if err != nil {
		panic(err)
	}
	if err := os.WriteFile(filepath.Join(os.Args[1], "go.pb"), body, 0o644); err != nil {
		panic(err)
	}
	fmt.Println("wrote go.pb: 6 spans")
}
