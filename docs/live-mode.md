# Live mode

Live mode shows real traffic on the map. Your services send OpenTelemetry traces to the
SystemScope runner, and:

- every call between parts moves along its arrow as it happens, and the busiest parts glow;
- a flow's waterfall shows what each service did for each step: the server span that answered,
  its database and cache calls, and what a worker did after a queue;
- the map's tray lists what the traffic shows that the map lacks, with the line to add.

Nothing about your services changes unless you set up tracing in them. Spans stay in memory for
15 minutes and are never written to disk.

## Try it

```bash
systemscope demo --live
```

The demo's stand-in services trace their own work, and shoppers use the demo shop now and then,
so the map moves with nobody running a test. The **Traces** pill in the top bar says how many
spans are kept.

## Sending spans

The runner takes OTLP/HTTP at its own address, `POST /v1/traces`, which is where every
OpenTelemetry exporter sends by default. Point your services at it with the standard settings:

```bash
OTEL_SERVICE_NAME=shop-api                        # see "Matching spans to the map"
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:7357 # the port systemscope serve printed
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
OTEL_TRACES_EXPORTER=otlp
OTEL_BSP_SCHEDULE_DELAY=500                       # send every half second
```

Recipes for Node, Python, Go and others are in the agent skill's
[OpenTelemetry reference](../skills/systemscope/references/otel.md).

**Services in containers** cannot reach the runner's `127.0.0.1`, and the runner refuses
requests addressed to other names. Give it a second address that takes spans and nothing else:

```bash
systemscope serve --otlp-listen 0.0.0.0:4318
# in the container:
OTEL_EXPORTER_OTLP_ENDPOINT=http://host.docker.internal:4318
```

Anything that can reach that address may send spans; `serve` says so when it is not on this
machine only.

**What it takes:** protobuf (`application/x-protobuf`) or JSON (`application/json`), plain or
gzipped, up to 4 MB a request and 16 MB unzipped, 10,000 spans an export, 50 exports and 32 MB
unzipped a second on average. It answers as OTLP clients expect: a partial success names the spans
it left out, and a `429` comes with `Retry-After`.

**From a browser:** a web frontend can send its own spans, but only from one of the map's
frontends, at the http or https URL an environment gives it. A page whose origin is `null`, such
as a sandboxed frame, never can; an app in a webview (`capacitor://`) sends through a native
exporter instead.

## Matching spans to the map

A span belongs to the part whose id, or `otel.serviceName`, is its `service.name`:

```yaml
nodes:
  api:
    kind: service
    otel: { serviceName: shop-api }
```

- **A server span** answers the endpoint with its method and `http.route`, or else the endpoint
  whose path its concrete path matches.
- **A call, or a message sent,** goes to the first part these find, most certain first:
  1. `peer.service`, when the exporter sets it;
  2. the server span the call caused, in the same trace;
  3. a database system (`db.system.name` or `db.system`) at its address, or the only part with
     that technology;
  4. a messaging system: the queue whose `topics` list the destination, or the only one of its
     kind;
  5. the address it went to, against every environment's URLs and connections, outside parts'
     `hosts`, and part ids, as Docker Compose and Kubernetes name hosts.
- **A message received** travels from its queue to the part that took it, as a `subscribe`
  arrow is drawn.

Both generations of OpenTelemetry attribute names work: `http.request.method` and
`http.method`, `server.address` and `net.peer.name`, `db.system.name` and `db.system`.

## What the map lacks

What traffic shows that the map does not have comes up in the map's tray, under **Seen live,
not on the map**, with the line to add. **Add** puts it on the map as an unsaved change.

| finding | when |
|---|---|
| a service | spans come from a `service.name` no part is: add the part, or set `otel.serviceName` on the right one |
| an arrow | a call or message goes between two parts with no arrow |
| an endpoint | a server span answers a route that is not one of its part's endpoints |
| a host | a part calls a host no part has: an outside service, most likely |

## Linking runs to real spans

Calls that tests and flows make carry a W3C `traceparent` header: one trace for the run, and a
span of its own for each step. So whatever the services did for a step shows under it in the
waterfall. This is on by default for environments of `kind: local`; elsewhere, set
`propagateTrace: true` on the environment. A call whose manifest sends its own `traceparent`
keeps it. Latency and load tests send none: they repeat one call many times.

## What is kept

Only the attributes that place a span on the map, and help read it: HTTP method, route, status
and path; where a call went; the database system and kind of operation; the messaging system and
destination; RPC; `error.type`. **SQL text, full URLs with their query strings, headers and
bodies are never kept,** and secret values the runner knows are hidden. A manifest can keep
more:

```yaml
live:
  attributes: [app.tenant]
```

A name that sounds like a secret is left out all the same. Spans stay in memory, at most 500
traces and 20,000 spans, for 15 minutes after their trace was last active.

## The runner's API

| route | what |
|---|---|
| `POST /v1/traces` | OTLP/HTTP, for exporters: no session needed |
| `GET /api/live` | whether spans are arriving, how many are kept, where to send them |
| `GET /api/live/traces` | the most recently active traces |
| `GET /api/live/traces/:id` | one trace's spans, each placed on the map |
| `GET /api/live/findings` | what the traffic shows the map lacks, with the lines to add |
| `POST /api/live/clear` | lets go of every span and finding |

The page hears each quarter second's calls as a `live.hops` event on `/api/stream`.
