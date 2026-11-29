# Live mode: OpenTelemetry

Live mode shows real traffic on the map: every call between parts moves along its arrow as it
happens, a flow's waterfall shows what each service did for each step, and what the traffic
shows that the map lacks comes up in the map's tray, with the line to add.

**Only set this up when the user asks for it.** It changes how their services start, and some
recipes add packages. Never instrument code they did not ask you to.

## How it works

Services send OpenTelemetry traces to the SystemScope runner, which takes OTLP/HTTP at its own
address: `http://127.0.0.1:7357/v1/traces` (the port `systemscope serve` printed). Nothing is
written to disk; spans stay in memory for 15 minutes.

A span finds its part on the map by `service.name`: it must be the part's id, or the part's
`otel.serviceName` when they differ:

```yaml
nodes:
  api:
    kind: service
    otel: { serviceName: shop-api }
```

## Settings every service takes

The OpenTelemetry SDKs read these environment variables; most services need no code at all.

```bash
OTEL_SERVICE_NAME=shop-api                       # the part's id or otel.serviceName
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:7357
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_TRACES_EXPORTER=otlp
OTEL_BSP_SCHEDULE_DELAY=500                      # send every half second, so the map keeps up
```

A service in a container cannot reach the runner's `127.0.0.1`. Start the runner with a second
address that takes spans only, and point the service there:

```bash
systemscope serve --otlp-listen 0.0.0.0:4318
# in the container:
OTEL_EXPORTER_OTLP_ENDPOINT=http://host.docker.internal:4318
```

Anything that can reach that address may send spans: say so to the user.

## Node.js

```bash
npm install --save @opentelemetry/auto-instrumentations-node
node --require @opentelemetry/auto-instrumentations-node/register server.js
```

With the settings above, HTTP servers and clients, Express, Fastify, Postgres, MySQL, Redis,
MongoDB, AMQP and more are traced, and the `traceparent` header is passed on.

## Python

```bash
pip install opentelemetry-distro opentelemetry-exporter-otlp
opentelemetry-bootstrap -a install     # instrumentation for the libraries it finds
opentelemetry-instrument python app.py
```

`opentelemetry-instrument` wraps any start command: `opentelemetry-instrument uvicorn app:app`,
`opentelemetry-instrument gunicorn app:app`, `opentelemetry-instrument celery -A tasks worker`.

## Go

Go has no automatic instrumentation: the service sets up a tracer once and wraps its handlers
and clients.

```bash
go get go.opentelemetry.io/otel go.opentelemetry.io/otel/sdk \
  go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracehttp \
  go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp
```

```go
// The exporter and the resource read the OTEL_* settings above.
exporter, err := otlptracehttp.New(ctx)
if err != nil {
	log.Fatal(err)
}
provider := sdktrace.NewTracerProvider(
	sdktrace.WithBatcher(exporter, sdktrace.WithBatchTimeout(500*time.Millisecond)),
	sdktrace.WithResource(resource.Default()),
)
defer provider.Shutdown(ctx)
otel.SetTracerProvider(provider)
otel.SetTextMapPropagator(propagation.TraceContext{})

// Requests in, and calls out.
http.ListenAndServe(":8080", otelhttp.NewHandler(mux, "server"))
client := &http.Client{Transport: otelhttp.NewTransport(http.DefaultTransport)}
```

## Java, .NET and others

Use the language's OpenTelemetry agent or distribution with the same settings: the Java agent
(`-javaagent:opentelemetry-javaagent.jar`), .NET automatic instrumentation, and so on. They all
read `OTEL_EXPORTER_OTLP_ENDPOINT` and `OTEL_EXPORTER_OTLP_PROTOCOL`.

## Browsers

A web frontend can send spans too, from the page, with the OpenTelemetry web SDK and an OTLP/HTTP
exporter. The runner takes spans from a browser only when the page's origin is one of the map's
frontends at the URL an environment gives it (`environments.local.urls.web`).

## Checking it works

- `systemscope serve` prints the endpoint (`Spans OTEL_EXPORTER_OTLP_ENDPOINT=…`).
- The map's top bar shows **Traces** while spans arrive; open it for how many are kept.
- Calls move along the arrows, and the tray lists anything the traffic shows the map lacks:
  a service with no part (add it, or set `otel.serviceName` on the right part), a call with no
  arrow, a route with no endpoint, a host no part has.

## What is kept

Only what places a span on the map and helps read it: method, route, status, path, the address
a call went to, the database system and operation, the messaging system and destination. SQL
text, full URLs with their query strings, headers and bodies are never kept, and secrets the
runner knows are hidden. A manifest can keep more with `live.attributes`.
