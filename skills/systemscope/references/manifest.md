# Manifest reference

<!-- Generated from the schema by `pnpm gen`. Do not edit by hand. -->

Every section and field of `systemscope.yaml`. For a guided introduction, start with the [example](https://github.com/BhuwanJoshi-01/systemscope/blob/main/examples/demo-shop/systemscope.yaml); for problems reported by `systemscope validate`, see the [diagnostics reference](https://github.com/BhuwanJoshi-01/systemscope/blob/main/docs/diagnostics.md).

## Contents

[Manifest](#manifest) · [Group](#group) · [Node](#node) · [HealthCheck](#healthcheck) · [Endpoint](#endpoint) · [EndpointResponse](#endpointresponse) · [Edge](#edge) · [Environment](#environment) · [AuthProfile](#authprofile) · [BearerAuth](#bearerauth) · [ApiKeyAuth](#apikeyauth) · [BasicAuth](#basicauth) · [CookieAuth](#cookieauth) · [OAuth2Auth](#oauth2auth) · [LoginAuth](#loginauth) · [LoginStep](#loginstep) · [Flow](#flow) · [FlowStep](#flowstep) · [CallStep](#callstep) · [HopStep](#hopstep) · [WaitStep](#waitstep) · [Test](#test) · [HealthTest](#healthtest) · [SmokeTest](#smoketest) · [ContractTest](#contracttest) · [LatencyTest](#latencytest) · [FlowTest](#flowtest) · [LoadTest](#loadtest) · [LoadProfile](#loadprofile) · [Issue](#issue) · [Expect](#expect) · [Until](#until) · [Matcher](#matcher) · [MatcherOps](#matcherops) · [Budget](#budget) · [Limits](#limits) · [Confidence](#confidence) · [ConfirmMode](#confirmmode) · [Duration](#duration) · [EdgeMode](#edgemode) · [EdgeRef](#edgeref) · [EndpointId](#endpointid) · [EndpointRef](#endpointref) · [EnvironmentKind](#environmentkind) · [Evidence](#evidence) · [Extract](#extract) · [ExtractSource](#extractsource) · [HttpMethod](#httpmethod) · [Id](#id) · [IssueStatus](#issuestatus) · [JsonPath](#jsonpath) · [LatencyMatcher](#latencymatcher) · [NodeKind](#nodekind) · [Percent](#percent) · [ProbeKind](#probekind) · [Protocol](#protocol) · [Scalar](#scalar) · [SchemaRef](#schemaref) · [Severity](#severity) · [StatusMatcher](#statusmatcher) · [VariableName](#variablename)

## Manifest

Describes a software system for SystemScope: its parts, how they connect, where they run and how to test them.

| field | type | required | description |
|---|---|---|---|
| `$schema` | text |  | Optional URL of this file's JSON Schema. |
| `version` | `1` | yes | The manifest format version. Always 1 for now. |
| `name` | text | yes | The name of the system this manifest describes. |
| `description` | text |  |  |
| `project` | object |  |  |
| `include` | list of text |  | More manifest files (or globs) to merge in, relative to this file. Each node, flow or test may be defined in only one file. |
| `vars` | map of [Scalar](#scalar) by VariableName |  | Plain values usable as ${vars.name} in every environment. Never put secrets here. |
| `groups` | map of [Group](#group) by Id |  | Frames on the map, by id. |
| `nodes` | map of [Node](#node) by Id | yes | Every part of the system, by id. |
| `environments` | map of [Environment](#environment) by Id |  | Where the system runs, by id. |
| `auth` | map of [AuthProfile](#authprofile) by Id |  | Auth profiles, by id. |
| `flows` | map of [Flow](#flow) by Id |  | Journeys through the system, by id. |
| `tests` | map of [Test](#test) by Id |  | Checks to run, by id. |
| `issues` | map of [Issue](#issue) by Id |  | Known risks pinned to nodes, by id. |
| `drift` | object |  | Settings for `systemscope check`. |
| `redact` | object |  |  |
| `live` | object |  | Settings for OpenTelemetry live mode. |

## Group

A frame drawn around related nodes, for example "Clients", "Core services" or "Data".

| field | type | required | description |
|---|---|---|---|
| `label` | text | yes | Title shown on the frame. |
| `description` | text |  |  |
| `parent` | [Id](#id) |  | A group this one is nested inside. |
| `color` | one of `blue`, `green`, `amber`, `red`, `purple`, `cyan`, … |  | Tint of the frame. |

## Node

A box on the map: an app, a service, a datastore or an outside system.

| field | type | required | description |
|---|---|---|---|
| `kind` | [NodeKind](#nodekind) | yes |  |
| `label` | text |  | Display name (defaults to the id). |
| `description` | text |  |  |
| `group` | [Id](#id) |  | The group (frame) this node is drawn inside. |
| `tech` | list of text |  | Technologies, most specific first: languages, frameworks, engines. Versions are read from lockfiles and probes, not written here. |
| `code` | text |  | Folder of this node's code, relative to project.root. |
| `owner` | text |  | Team or person responsible. |
| `docs` | text |  | A link to documentation. |
| `hosts` | list of text |  | Host names of an external service, for example api.stripe.com. |
| `otel` | object |  | The OpenTelemetry service.name of this node, if it differs from the id. |
| `health` | [HealthCheck](#healthcheck) |  |  |
| `limits` | [Limits](#limits) |  |  |
| `budget` | [Budget](#budget) |  |  |
| `openapi` | text |  | Path or URL of an OpenAPI spec to import endpoints from. Endpoints written here win. |
| `endpoints` | map of [Endpoint](#endpoint) by EndpointId |  | What this node answers, by id. |
| `topics` | list of text |  | Queue or stream topics. |
| `uses` | list of [Edge](#edge) |  | Arrows from this node to the nodes it uses. |
| `envs` | list of [Id](#id) |  | Environments where this node exists. In others it is shown as "not in this environment" and never called. |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `evidence` | [Evidence](#evidence) |  |  |
| `confidence` | [Confidence](#confidence) |  |  |

## HealthCheck

How SystemScope checks that the node is up.

| field | type | required | description |
|---|---|---|---|
| `path` | text (pattern) |  | For HTTP nodes: the path to GET, for example /health. |
| `probe` | [ProbeKind](#probekind) |  | Override the probe picked from the node kind and tech. |
| `expectStatus` | whole number or list of whole number |  | Status codes that count as healthy (default: any 2xx). |
| `budget` | [Budget](#budget) |  |  |
| `skip` | true or false |  | Do not health-check this node (for example an external API you do not own). |

## Endpoint

Something a node answers: an HTTP route, a GraphQL operation or a WebSocket/SSE channel.

| field | type | required | description |
|---|---|---|---|
| `method` | [HttpMethod](#httpmethod) |  |  |
| `path` | text (pattern) |  | The URL path, with parameters in braces: /orders/{id}. |
| `operation` | text |  | For GraphQL: the operation name, instead of method and path. |
| `channel` | text |  | For WebSocket or SSE: the channel or path, instead of method and path. |
| `summary` | text |  | One line about what the endpoint does. |
| `description` | text |  |  |
| `auth` | [Id](#id) |  | The auth profile this endpoint needs, or "none" for public endpoints. |
| `safe` | true or false |  | Mark a POST/PUT/PATCH/DELETE endpoint as safe to call repeatedly (for example a login). Safe endpoints may run in read-only environments without confirmation. |
| `mutating` | true or false |  | Mark an endpoint as changing data even though its method looks harmless (for example a GET that sends an email). |
| `touches` | list of [Id](#id) |  | Downstream nodes this endpoint uses, such as the database and cache. Shown as dim "expected" hops when it runs. |
| `limits` | [Limits](#limits) |  |  |
| `budget` | [Budget](#budget) |  |  |
| `params` | map of [Scalar](#scalar) |  | Example values for path parameters. |
| `query` | map of [Scalar](#scalar) or list of [Scalar](#scalar) |  | Example query parameters. |
| `headers` | map of text |  | Example request headers. |
| `body` | any |  | An example request body. |
| `response` | [EndpointResponse](#endpointresponse) |  |  |
| `handler` | [Evidence](#evidence) |  | Where the handler code lives, as file:line. |
| `deprecated` | true or false |  |  |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `evidence` | [Evidence](#evidence) |  |  |
| `confidence` | [Confidence](#confidence) |  |  |

## EndpointResponse

What a successful response looks like.

| field | type | required | description |
|---|---|---|---|
| `status` | whole number |  | The usual success status, for example 200 or 201. |
| `contentType` | text |  | For example application/json. |
| `schema` | [SchemaRef](#schemaref) |  |  |
| `example` | any |  | An example response body. |

## Edge

An arrow on the map: this node uses another node.

| field | type | required | description |
|---|---|---|---|
| `to` | [Id](#id) | yes | The node this one uses. |
| `protocol` | [Protocol](#protocol) | yes |  |
| `mode` | [EdgeMode](#edgemode) |  | Defaults to a sensible mode for the protocol (http: call, sql: readwrite, amqp: publish…). |
| `name` | [Id](#id) |  | Needed only when this node has two edges to the same target, to tell them apart. |
| `label` | text |  | Short text shown on the arrow. |
| `description` | text |  |  |
| `topic` | text |  | Queue, topic, bucket or table name. |
| `calls` | list of [EndpointId](#endpointid) |  | Endpoint ids on the target node that this node calls (for example the frontend's API calls). |
| `budget` | [Budget](#budget) |  |  |
| `evidence` | [Evidence](#evidence) |  |  |
| `confidence` | [Confidence](#confidence) |  |  |

## Environment

Where the system runs: its URLs, connections, secrets and safety rules.

| field | type | required | description |
|---|---|---|---|
| `kind` | [EnvironmentKind](#environmentkind) |  |  |
| `label` | text |  |  |
| `description` | text |  |  |
| `default` | true or false |  | Select this environment when the UI opens. |
| `urls` | map of text by Id |  | Base URL of each HTTP node in this environment, by node id. |
| `connections` | map of text by Id |  | Connection URL of each datastore, by node id. Use placeholders for passwords: ${env:DATABASE_URL}. |
| `dotenv` | list of text |  | .env files to read ${env:…} values from, relative to the manifest. |
| `vars` | map of [Scalar](#scalar) by VariableName |  | Plain values usable as ${vars.name}. Never put secrets here. |
| `auth` | map of [AuthProfile](#authprofile) by Id |  | Auth profiles that replace the top-level ones in this environment. |
| `hosts` | list of text |  | Extra host names calls may go to, beyond those in urls and connections. |
| `readOnly` | true or false |  | Only allow calls that cannot change data (GET, HEAD, OPTIONS and endpoints marked safe). |
| `locked` | true or false |  | Block every call until someone unlocks the environment by typing its name. |
| `confirm` | [ConfirmMode](#confirmmode) |  |  |
| `limits` | object |  | Caps for load tests in this environment. |
| `allowLoad` | true or false |  | Allow load tests here. By default only environments on this machine or a private network allow them. |
| `propagateTrace` | true or false |  | Send a W3C traceparent header so live mode can link real spans to each test step. |
| `tls` | object |  |  |

## AuthProfile

How to authenticate calls that need it.

Type: [BearerAuth](#bearerauth) or [ApiKeyAuth](#apikeyauth) or [BasicAuth](#basicauth) or [CookieAuth](#cookieauth) or [OAuth2Auth](#oauth2auth) or [LoginAuth](#loginauth)

## BearerAuth

Sends "Authorization: Bearer <token>".

| field | type | required | description |
|---|---|---|---|
| `type` | `bearer` | yes |  |
| `token` | text | yes | The token. Use a placeholder such as ${env:NAME}; never paste the real value. |
| `description` | text |  | What this profile is for. |

## ApiKeyAuth

Sends an API key in a header, query parameter or cookie.

| field | type | required | description |
|---|---|---|---|
| `type` | `apiKey` | yes |  |
| `in` | one of `header`, `query`, `cookie` | yes |  |
| `name` | text | yes | Header, query parameter or cookie name. |
| `value` | text | yes | The key. Use a placeholder such as ${env:NAME}; never paste the real value. |
| `description` | text |  | What this profile is for. |

## BasicAuth

HTTP basic authentication.

| field | type | required | description |
|---|---|---|---|
| `type` | `basic` | yes |  |
| `username` | text | yes |  |
| `password` | text | yes | The password. Use a placeholder such as ${env:NAME}; never paste the real value. |
| `description` | text |  | What this profile is for. |

## CookieAuth

Sends a fixed cookie.

| field | type | required | description |
|---|---|---|---|
| `type` | `cookie` | yes |  |
| `name` | text | yes |  |
| `value` | text | yes | The cookie value. Use a placeholder such as ${env:NAME}; never paste the real value. |
| `description` | text |  | What this profile is for. |

## OAuth2Auth

OAuth 2 client credentials: fetches a token, then sends it as a bearer token.

| field | type | required | description |
|---|---|---|---|
| `type` | `oauth2` | yes |  |
| `grant` | `client_credentials` |  |  |
| `tokenUrl` | text | yes |  |
| `clientId` | text | yes |  |
| `clientSecret` | text | yes | The client secret. Use a placeholder such as ${env:NAME}; never paste the real value. |
| `scope` | text |  |  |
| `audience` | text |  |  |
| `cacheFor` | [Duration](#duration) |  | Reuse the token this long (default: its expiry). |
| `description` | text |  | What this profile is for. |

## LoginAuth

Logs in by calling your own endpoints, then reuses the session.

| field | type | required | description |
|---|---|---|---|
| `type` | `login` | yes |  |
| `steps` | list of [LoginStep](#loginstep) | yes | One to three requests, for example sign in, then send a 2FA code. Values extracted by a step can be used by later steps as ${name}. |
| `apply` | object or object | yes | How the session is sent afterwards: a header built from extracted values, or the cookies the login set. |
| `cacheFor` | [Duration](#duration) |  | Reuse the session this long before logging in again. |
| `refreshOn` | list of whole number |  | Log in again when a call returns one of these statuses, for example [401]. |
| `description` | text |  | What this profile is for. |

## LoginStep

One request of a login flow.

| field | type | required | description |
|---|---|---|---|
| `call` | [EndpointRef](#endpointref) | yes |  |
| `params` | map of [Scalar](#scalar) |  |  |
| `query` | map of [Scalar](#scalar) or list of [Scalar](#scalar) |  |  |
| `headers` | map of text |  |  |
| `body` | any |  |  |
| `extract` | [Extract](#extract) |  |  |
| `expect` | [Expect](#expect) |  |  |
| `waitForFresh` | true or false |  | For one-time codes (TOTP): wait for the next 30-second window if the current code was already used, because servers reject a code twice. |

## Flow

A journey through the system, step by step, for example "a customer places an order". Flows with at least one call can be run.

| field | type | required | description |
|---|---|---|---|
| `label` | text |  |  |
| `description` | text |  |  |
| `actor` | [Id](#id) |  | The node where the journey starts, for example the web app. |
| `budget` | [Budget](#budget) |  | Use "total" for the whole flow. |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `steps` | list of [FlowStep](#flowstep) | yes |  |

## FlowStep

One step of a flow: a call, a hop or a wait.

Type: [CallStep](#callstep) or [HopStep](#hopstep) or [WaitStep](#waitstep)

## CallStep

A step SystemScope runs: one call to an endpoint.

| field | type | required | description |
|---|---|---|---|
| `id` | [Id](#id) |  | Name the step so later steps can use its values as ${steps.<id>.<name>}. |
| `call` | [EndpointRef](#endpointref) | yes |  |
| `label` | text |  |  |
| `note` | text |  |  |
| `from` | [Id](#id) |  | The node making the call (defaults to the flow actor). |
| `auth` | [Id](#id) |  | Auth profile for this call, or "none". |
| `params` | map of [Scalar](#scalar) |  |  |
| `query` | map of [Scalar](#scalar) or list of [Scalar](#scalar) |  |  |
| `headers` | map of text |  |  |
| `body` | any |  |  |
| `extract` | [Extract](#extract) |  |  |
| `expect` | [Expect](#expect) |  |  |
| `until` | [Until](#until) |  |  |

## HopStep

A descriptive step along a declared edge.

| field | type | required | description |
|---|---|---|---|
| `hop` | [EdgeRef](#edgeref) | yes | A step that happens inside the system, such as "api -> queue". Shown on the map; confirmed by live mode. |
| `label` | text |  |  |
| `note` | text |  |  |

## WaitStep

A pause between steps.

| field | type | required | description |
|---|---|---|---|
| `wait` | [Duration](#duration) | yes | How long to pause before the next step. |
| `note` | text |  |  |

## Test

A check SystemScope can run: health, smoke, contract, latency, flow or load.

Type: [HealthTest](#healthtest) or [SmokeTest](#smoketest) or [ContractTest](#contracttest) or [LatencyTest](#latencytest) or [FlowTest](#flowtest) or [LoadTest](#loadtest)

## HealthTest

Checks that nodes are up.

| field | type | required | description |
|---|---|---|---|
| `type` | `health` | yes |  |
| `target` | [Id](#id) or list of [Id](#id) |  | Nodes to check (default: every node with a health probe). |
| `label` | text |  |  |
| `description` | text |  |  |
| `env` | list of [Id](#id) |  | Environments this test may run in (default: every unlocked environment). |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `timeout` | [Duration](#duration) |  | Give up on a single call after this long. |
| `retries` | whole number |  | Retry a failed check up to this many times. |
| `skip` | true or false or text |  | Skip this test; a string gives the reason. |

## SmokeTest

Calls endpoints once to prove they answer.

| field | type | required | description |
|---|---|---|---|
| `type` | `smoke` | yes |  |
| `target` | [Id](#id) or list of [Id](#id) |  | Nodes whose endpoints to smoke-test (default: all). |
| `calls` | list of [EndpointRef](#endpointref) |  | Endpoints to call. Without this, every GET endpoint that needs no parameters is called. |
| `expect` | [Expect](#expect) |  | What every call must return (default: a 2xx status). |
| `label` | text |  |  |
| `description` | text |  |  |
| `env` | list of [Id](#id) |  | Environments this test may run in (default: every unlocked environment). |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `timeout` | [Duration](#duration) |  | Give up on a single call after this long. |
| `retries` | whole number |  | Retry a failed check up to this many times. |
| `skip` | true or false or text |  | Skip this test; a string gives the reason. |

## ContractTest

Checks that responses match the declared response schema.

| field | type | required | description |
|---|---|---|---|
| `type` | `contract` | yes |  |
| `target` | [EndpointRef](#endpointref) or list of [EndpointRef](#endpointref) | yes |  |
| `auth` | [Id](#id) |  | Auth profile, or "none". |
| `params` | map of [Scalar](#scalar) |  |  |
| `query` | map of [Scalar](#scalar) or list of [Scalar](#scalar) |  |  |
| `headers` | map of text |  |  |
| `body` | any |  |  |
| `label` | text |  |  |
| `description` | text |  |  |
| `env` | list of [Id](#id) |  | Environments this test may run in (default: every unlocked environment). |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `timeout` | [Duration](#duration) |  | Give up on a single call after this long. |
| `retries` | whole number |  | Retry a failed check up to this many times. |
| `skip` | true or false or text |  | Skip this test; a string gives the reason. |

## LatencyTest

Times an endpoint and compares p50/p95/p99 with its budget.

| field | type | required | description |
|---|---|---|---|
| `type` | `latency` | yes |  |
| `target` | [EndpointRef](#endpointref) | yes |  |
| `auth` | [Id](#id) |  | Auth profile, or "none". |
| `params` | map of [Scalar](#scalar) |  |  |
| `query` | map of [Scalar](#scalar) or list of [Scalar](#scalar) |  |  |
| `headers` | map of text |  |  |
| `body` | any |  |  |
| `samples` | whole number |  | Calls to time (default 20). |
| `warmup` | whole number |  | Untimed calls first (default 2). |
| `concurrency` | whole number |  | Calls in flight at once (default 1). |
| `thresholds` | [Budget](#budget) |  | Limits to pass; defaults to the endpoint budget. |
| `label` | text |  |  |
| `description` | text |  |  |
| `env` | list of [Id](#id) |  | Environments this test may run in (default: every unlocked environment). |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `timeout` | [Duration](#duration) |  | Give up on a single call after this long. |
| `retries` | whole number |  | Retry a failed check up to this many times. |
| `skip` | true or false or text |  | Skip this test; a string gives the reason. |

## FlowTest

Runs a flow from start to end and checks every step.

| field | type | required | description |
|---|---|---|---|
| `type` | `flow` | yes |  |
| `flow` | [Id](#id) | yes |  |
| `thresholds` | [Budget](#budget) |  |  |
| `label` | text |  |  |
| `description` | text |  |  |
| `env` | list of [Id](#id) |  | Environments this test may run in (default: every unlocked environment). |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `timeout` | [Duration](#duration) |  | Give up on a single call after this long. |
| `retries` | whole number |  | Retry a failed check up to this many times. |
| `skip` | true or false or text |  | Skip this test; a string gives the reason. |

## LoadTest

Applies load to an endpoint or a flow and checks the results.

| field | type | required | description |
|---|---|---|---|
| `type` | `load` | yes |  |
| `target` | [EndpointRef](#endpointref) |  |  |
| `flow` | [Id](#id) |  |  |
| `auth` | [Id](#id) |  | Auth profile, or "none". |
| `params` | map of [Scalar](#scalar) |  |  |
| `query` | map of [Scalar](#scalar) or list of [Scalar](#scalar) |  |  |
| `headers` | map of text |  |  |
| `body` | any |  |  |
| `profile` | [LoadProfile](#loadprofile) | yes |  |
| `thresholds` | [Budget](#budget) |  |  |
| `label` | text |  |  |
| `description` | text |  |  |
| `env` | list of [Id](#id) |  | Environments this test may run in (default: every unlocked environment). |
| `tags` | list of text |  | Free-form labels used for filtering and for selecting tests. |
| `timeout` | [Duration](#duration) |  | Give up on a single call after this long. |
| `retries` | whole number |  | Retry a failed check up to this many times. |
| `skip` | true or false or text |  | Skip this test; a string gives the reason. |

## LoadProfile

How much load to apply, and for how long.

| field | type | required | description |
|---|---|---|---|
| `vus` | whole number |  | Virtual users looping at once (closed model). |
| `rps` | number |  | Requests started per second (open model). |
| `duration` | [Duration](#duration) | yes |  |
| `rampUp` | [Duration](#duration) |  | Time to grow from zero to full load. |
| `maxVus` | whole number |  | For rps: the most calls allowed in flight at once. |

## Issue

A known risk or problem, pinned to the nodes it affects so it shows on the map.

| field | type | required | description |
|---|---|---|---|
| `title` | text | yes | One line naming the risk or problem. |
| `severity` | [Severity](#severity) | yes |  |
| `status` | [IssueStatus](#issuestatus) |  | Defaults to open. |
| `kind` | text |  | A category such as security, performance, reliability or cost. |
| `summary` | text |  | What is wrong and why it matters. |
| `evidence` | [Evidence](#evidence) |  |  |
| `next` | text |  | The next step to fix or reduce it. |
| `nodes` | list of [Id](#id) | yes | Nodes this issue is pinned to on the map. |
| `endpoints` | list of text |  | Endpoints it affects, as endpoint references (api.orders.get). |
| `verified` | text |  | When it was last checked, as a date. |

## Expect

What a successful response looks like.

| field | type | required | description |
|---|---|---|---|
| `status` | [StatusMatcher](#statusmatcher) |  |  |
| `headers` | map of [Matcher](#matcher) |  | Checks on response headers (names are case-insensitive). |
| `body` | map of [Matcher](#matcher) by JsonPath |  | Checks on the JSON body, by path. |
| `latency` | [LatencyMatcher](#latencymatcher) |  |  |
| `schema` | [SchemaRef](#schemaref) |  |  |

## Until

Repeat the call until the response matches, for results that appear later (for example a queued job finishing).

| field | type | required | description |
|---|---|---|---|
| `status` | [StatusMatcher](#statusmatcher) |  |  |
| `body` | map of [Matcher](#matcher) by JsonPath |  |  |
| `timeout` | [Duration](#duration) |  | Give up after this long (default 15s). |
| `interval` | [Duration](#duration) |  | Time between attempts (default 500ms). |

## Matcher

A plain value (it must be equal), or an object of checks such as { gt: 0 }.

Type: [Scalar](#scalar) or [MatcherOps](#matcherops)

Examples: `200`, `"paid"`, `{"gt":0}`, `{"type":"string","matches":"^ord_"}`

## MatcherOps

One or more checks a value must pass.

| field | type | required | description |
|---|---|---|---|
| `eq` | any |  | Equal to this value (deep equality). |
| `ne` | any |  | Not equal to this value. |
| `gt` | number |  | Greater than. |
| `gte` | number |  | Greater than or equal to. |
| `lt` | number |  | Less than. |
| `lte` | number |  | Less than or equal to. |
| `in` | list of any |  | One of these values. |
| `contains` | [Scalar](#scalar) |  | A string that contains this text, or an array that contains this value. |
| `matches` | text |  | A regular expression the text must match. Patterns with nested repetition are rejected for safety. |
| `exists` | true or false |  | Whether the value must be present. |
| `type` | one of `string`, `number`, `boolean`, `object`, `array`, `null` |  | The JSON type the value must have. |
| `length` | whole number or object |  | Exact length, or a comparison such as { gte: 1 }. |
| `empty` | true or false |  | Whether the string, array or object is empty. |

## Budget

What "fast enough" means. Results within the budget are ok, up to 1.25 times the budget are a warning, and above that are over budget.

| field | type | required | description |
|---|---|---|---|
| `p50` | [Duration](#duration) |  | Expected median latency. |
| `p95` | [Duration](#duration) |  | Expected 95th percentile latency. |
| `p99` | [Duration](#duration) |  | Expected 99th percentile latency. |
| `errorRate` | [Percent](#percent) |  | Highest acceptable share of failed calls. |
| `total` | [Duration](#duration) |  | Expected total time, for flows. |

## Limits

A rate limit enforced by the service, for example 20 requests per 60s. Load tests warn before exceeding it.

| field | type | required | description |
|---|---|---|---|
| `requests` | whole number | yes | Requests allowed per window. |
| `window` | [Duration](#duration) | yes | Length of the window, for example "60s". |

## Confidence

"confirmed" when the fact was read from code, config or a spec; "inferred" when it is a reasoned guess that a person should check.

Type: one of `confirmed`, `inferred`

## ConfirmMode

Which calls ask for confirmation first: none, only calls that change data (mutating), or every call (all).

Type: one of `none`, `mutating`, `all`

## Duration

A duration: a number of milliseconds, or a string with a unit (ms, s, m or h) such as "250ms" or "2s".

Type: number or text (pattern)

Examples: `"250ms"`, `"2s"`, `1500`

## EdgeMode

What the source does with the target: call it (request/response), publish to it, subscribe to it, read, write, or both. A subscribe edge is drawn from the queue to the consumer, so data reads left to right.

Type: one of `call`, `publish`, `subscribe`, `read`, `write`, `readwrite`

## EdgeRef

Points at an edge: "from -> to", with "#name" when two edges join the same nodes.

Type: text (pattern)

Examples: `"api -> db"`, `"api -> queue#events"`

## EndpointId

An endpoint id. Like other ids, but dots are allowed so related endpoints can share a prefix.

Type: text (pattern)

Examples: `"auth.login"`, `"orders.get"`, `"health"`

## EndpointRef

Points at an endpoint: "node.endpointId" (api.auth.login) or "node:METHOD /path" (api:GET /orders/{id}).

Type: text (pattern)

Examples: `"api.auth.login"`, `"api:GET /orders/{id}"`

## EnvironmentKind

What this environment is. "production" is locked and read-only unless you say otherwise.

Type: one of `local`, `development`, `test`, `staging`, `production`, `other`

## Evidence

Where a fact comes from: a file path with an optional line or line range (src/app.ts:42-50), a URL, or scan:<detector>.

Type: text

Examples: `"api/src/routes/auth.ts:42"`, `"docker-compose.yml:12-20"`, `"scan:express"`

## Extract

Values to save from the response, by variable name.

Type: map of [ExtractSource](#extractsource) by VariableName

Examples: `{"token":"$.access_token","orderId":"$.id"}`

## ExtractSource

Where to read a value from: a JSON path ($.token), a response header (header:location), a cookie (cookie:session) or the status code (status).

Type: text (pattern)

Examples: `"$.access_token"`, `"header:location"`, `"cookie:session"`, `"status"`

## HttpMethod

An HTTP method, in capitals.

Type: one of `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, …

## Id

A short id: lowercase letters, digits, "-" and "_", starting with a letter (at most 63 characters).

Type: text (pattern)

Examples: `"api"`, `"orders-db"`, `"payment_worker"`

## IssueStatus

Type: one of `open`, `mitigated`, `resolved`

## JsonPath

A path into a JSON body: "$" is the whole body, ".name" picks a field, "[0]" picks an array item, ["odd key"] picks a field with any name.

Type: text (pattern)

Examples: `"$.token"`, `"$.items[0].id"`, `"$[\"content-type\"]"`

## LatencyMatcher

Limits on how long the call takes.

| field | type | required | description |
|---|---|---|---|
| `lt` | [Duration](#duration) |  |  |
| `lte` | [Duration](#duration) |  |  |
| `gt` | [Duration](#duration) |  |  |
| `gte` | [Duration](#duration) |  |  |

## NodeKind

What the box is: frontend, mobile, service, worker, job, gateway, function, database, cache, queue, stream, storage, search, email, external or other.

Type: one of `frontend`, `mobile`, `service`, `worker`, `job`, `gateway`, …

## Percent

A share between 0 and 1, or a percentage string such as "1%".

Type: number or text (pattern)

Examples: `"1%"`, `0.01`

## ProbeKind

How to check that a node is alive.

Type: one of `http`, `tcp`, `redis`, `postgres`, `mysql`, `mongodb`, …

## Protocol

How the two nodes talk: http, graphql, grpc, websocket, sse, sql, redis, mongodb, amqp, kafka, nats, sqs, s3, smtp, event, file or tcp.

Type: one of `http`, `graphql`, `grpc`, `websocket`, `sse`, `sql`, …

## Scalar

A plain value: text, a number, true/false or null.

Type: any

## SchemaRef

A JSON Schema the body must match: inline, "openapi:<file>#/<pointer>", or "endpoint" to use the endpoint's declared response schema.

Type: text or map of any

## Severity

Type: one of `critical`, `high`, `medium`, `low`

## StatusMatcher

An exact status (201), a list ([200, 201]) or a class ("2xx").

Type: whole number or list of whole number or text (pattern)

## VariableName

A variable name: letters, digits and _.

Type: text (pattern)
