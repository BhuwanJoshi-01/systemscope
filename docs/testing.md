# Testing your system

Tests live in the manifest under `tests:`. Each test runs against one environment and goes through the same checks as the Console: the workspace must be trusted, locked environments stay locked, read-only ones refuse calls that change data, and calls that can change data ask first.

```yaml
tests:
  everything-up:    { type: health, tags: [smoke, ci] }
  smoke:            { type: smoke, target: api, tags: [smoke, ci] }
  product-contract: { type: contract, target: api.products.list, tags: [ci] }
  catalogue-fast:   { type: latency, target: api.products.list, samples: 50, thresholds: { p95: 80ms } }
```

## Kinds of test

| type | what it checks |
|---|---|
| `health` | that each part of the system answers |
| `smoke` | that endpoints answer, and answer what you expect |
| `contract` | that answers match what the endpoint declares |
| `latency` | how fast an endpoint is, against its budget |
| `flow` | that a journey works from start to end: each call in turn, with values passed on and results that come later waited for |
| `load` | how an endpoint holds up under load: calls at a steady rate, or virtual users, for a while |

### Health

Checks every node that can be checked, or only the nodes in `target`. Each kind is checked its own way:

| node | how it is checked |
|---|---|
| services, gateways, functions and frontends | a `GET` of `health.path` (default `/`), healthy on any 2xx or on `health.expectStatus` |
| Redis and Valkey | signs in if the URL has a password, then `PING`, and reads the server version |
| Postgres, MySQL and MariaDB | signs in with the user and password of the connection URL (`postgres://user:pw@host/db`, `mysql://…`) and reads the server version; a connection without a user gets a TCP check, and the result says how to get the deeper one |
| MongoDB | says `hello` (which needs no sign-in), says what part the server plays, such as "the primary of rs0", and reads its version when the server will tell it; `tls=true` in the URL uses TLS. A `mongodb+srv://` address or a list of servers is not followed, since those servers are not named in the environment: give one server's `mongodb://host:27017` |
| other stores | a TCP connection |
| WebSocket endpoints (`health: { probe: websocket }`) | a real handshake, checking the server accepted it |
| gRPC services (`tech: [grpc]`, or `health: { probe: grpc }`) | asks the standard health service (`grpc.health.v1.Health/Check`): SERVING is healthy. A server without that service still answers in gRPC, so it counts as up, and the result says so. The address is its URL: `grpc://host:50051`, or `grpcs://` for TLS. A node with an HTTP `health.path` is checked over HTTP instead |

The address comes from the environment: `urls` for HTTP, `connections` (or `urls`) for the rest. Connections may hide in a secret, such as `${env:REDIS_URL}`. Nodes that cannot be checked are skipped with the reason: external services, email providers and mobile apps, nodes without an address in this environment, and nodes with `health: { skip: true }`.

### Smoke

Calls the endpoints in `calls`, or, without them, **every `GET` that needs no parameters** (of the `target` nodes, or of all nodes). Each answer must match `expect`, which defaults to any 2xx:

```yaml
smoke:
  type: smoke
  calls: [api.products.list]
  expect:
    status: 200
    headers: { content-type: { contains: json } }
    body: { $.items: { type: array, length: { gte: 1 } } }
    latency: { lt: 300ms }
    schema: endpoint          # the endpoint's declared response schema
```

A failure names what failed: `$.items: should have length 5, got 2`.

### Contract

Calls each endpoint in `target` and checks the answer against what the endpoint declares under `response`: its **schema**, its usual **status** (any 2xx when not given) and its **content type** when given. Endpoints without a response schema are skipped, not passed.

A schema is written in one of three ways:

- **inline** in the manifest;
- **`openapi:<file>#/<pointer>`**, from an OpenAPI or JSON Schema file in the project, YAML or JSON. For example `openapi:api/openapi.yaml#/components/schemas/Product`. `$ref`s inside the file, and into other files of the project, are followed;
- **`endpoint`**, in an `expect`, for the endpoint's own declared schema.

OpenAPI 3.0 documents are read with `nullable: true` allowing null; 3.1 documents and plain JSON Schemas use their `$schema` (2020-12 by default). Schema files are read only from inside the project, and remote `$ref`s are never fetched. Problems name the place in the body: `$.items[0].id should be integer, got string`.

### Latency

Times one endpoint. After `warmup` untimed calls (default 2), it makes `samples` timed calls (default 20), `concurrency` at a time (default 1), and reports p50, p95 and p99.

- With `thresholds`, those are hard limits: anything over fails.
- Without them, the **budget** applies: the endpoint's, else its node's, else a default for the node's kind. Up to 25% over budget is a warning that still passes; more fails.
- Failed calls count against `errorRate` when one is set. Without one, any failed call fails the test.

### Flow

A flow test runs one of the manifest's `flows`, step by step:

```yaml
flows:
  checkout:
    steps:
      - { id: order, call: api.orders.create, auth: shopper, expect: { status: 201 }, extract: { orderId: $.id } }
      - hop: api -> jobs
      - call: api.orders.get
        auth: shopper
        params: { id: "${steps.order.orderId}" }
        until: { body: { $.status: paid }, timeout: 15s }
tests:
  checkout-works: { type: flow, flow: checkout, env: [local] }
```

- **A call** is checked against its `expect`, or, without one, passes when it answers below 400. What it `extract`s is kept under its `id`, for later steps: `${steps.order.orderId}`.
- **`until`** calls again, every `interval` (500 ms by default), until the answer matches, for results that come later, such as an order a queue worker marks paid. After `timeout` (15 s by default) the step fails and says how many tries it made.
- **A hop** (`hop: api -> jobs`) describes what happens between calls; it is not called. The report counts hops as *described*; live mode will see them happen.
- **A wait** (`wait: 2s`) pauses between steps.
- **Once a step does not pass, the rest are skipped,** each saying which step stopped the flow.

Calls that change data ask once for the whole flow, like any other run.

### Load

Puts one endpoint, or a whole flow, under load for a while, then judges the timings like a latency test.

```yaml
tests:
  catalogue-load:
    type: load
    target: api.products.list
    profile: { rps: 50, duration: 15s, rampUp: 3s }
    thresholds: { p95: 150ms, errorRate: 1% }
    env: [local]
```

**The profile** says how much load, and for how long:

| field | meaning |
|---|---|
| `rps` | calls started each second, whether or not earlier ones have answered |
| `vus` | virtual users instead: each makes a call, waits for the answer, then makes the next |
| `duration` | how long the load lasts, ramp-up included |
| `rampUp` | grow from nothing to the full rate, or start the users one by one, over this long |
| `maxVus` | with `rps`, the most calls allowed in flight at once; a call due while all are busy is dropped and counted |

Set `rps` or `vus`, not both. A rate is the better test of a service: its timings count from when each call was *due*, so a service that slows down cannot hide it by slowing the load down too.

The call is the endpoint's, filled in as the Console fills it: its example `params`, `query`, `headers` and `body`, then the test's own, and its sign-in. It is prepared once, before the load starts; a placeholder that cannot be filled in stops the test before any call.

**Judging** works as for latency tests: `thresholds` are hard limits; without them the budget applies, with its 25% warning band. Failed calls are a share of the calls that finished, against `errorRate`; without one, any failed call fails the test.

**Where a load may run**, and how hard:

| environment | allowed | at most |
|---|---|---|
| `kind: local`, its hosts on this machine or a private network | always, unless `allowLoad: false`; asked about first unless the address is this machine's own (`localhost`, `127.0.0.1`) | 2,000 calls a second, 500 at once, 10 minutes |
| any other kind, or `kind: local` with a host elsewhere | on hosts on this machine or a private network, or anywhere with `allowLoad: true`; asked about every time | 50 calls a second, 20 at once, 2 minutes |
| `kind: production` | never: export the test to k6 instead | |

An environment's `limits: { rps, concurrency, duration }` can lower these caps, never raise them. A test over a cap is blocked, and says which cap, before any call is made.

A load's host is looked up once, before it starts, and the load connects only to the addresses found then: a name cannot point at one host while it is checked and another while the load runs.

**Warnings** say when the numbers deserve doubt, even when the test passes:

- a load over the endpoint's own `limits` (its rate limit), when most calls would be refused;
- seconds in which the generator itself fell behind. The load runs in a thread of its own, but past a few thousand calls a second one machine is the limit: export the test to k6.

**A load test runs only when it is picked** (by id, `--type load` or a tag), never with "every test" or **Run smoke tests**: a load is never a side effect.

#### A whole flow under load

Give `flow` instead of `target`, and each run goes through every step of the flow, as a flow run does:

```yaml
tests:
  browsing-load:
    type: load
    flow: browse
    profile: { vus: 4, duration: 30s }
    env: [local]
```

- **The profile counts runs.** `rps` is runs started each second, and each virtual user runs the flow back to back.
- **What each run does:** it gets fresh values (`${uuid()}`, `${now()}`, `${randomEmail()}`), and its later steps use what its earlier steps save (`${steps.order.id}`).
  - `until` polls as it does in a flow run;
  - `expect` is checked on every answer, except a response `schema`, which is not checked under load (the result says so);
  - waits wait, and hops call nothing.
  - **A run stops at the first step that fails,** and the reason is kept: "create: it answered 500". Reasons say what was checked, never what an answer held.
- **What is prepared once, before the load starts:** each step's sign-in, secrets and variables. Every host the flow calls is looked up once, and the load reaches only those addresses.
  - **A step that sends a one-time code is refused:** the same `${totp:…}` code cannot be sent again and again.
- **The caps are on calls, and a run makes several.** A run counts as one call per step plus every try its `until` allows (its timeout over its interval, 31 by default). So at a rate, `rps` times that must fit the cap. A shorter `until.timeout` lets a flow run faster.
- **Judging:**
  - **Runs are judged** against the test's `thresholds`, or else the flow's `budget`, whose `total` is what each run is held to: its p95.
  - **Each step's own calls** are timed too, and judged against their endpoint's budget, as warnings. A step's rate against its endpoint's `limits` counts every try it makes.

The Load page shows runs a second and time per run, then a table of each step's calls and the reasons runs failed. On the command line, the test's line counts runs and the calls they made.

### Options every test takes

| option | meaning |
|---|---|
| `label` | a name to show instead of the id |
| `env` | environments the test may run in; elsewhere it is skipped |
| `tags` | for picking tests: `systemscope test --tag ci` |
| `timeout` | give up on a single call after this long, for example `5s` |
| `retries` | try a failed check again, up to 5 times |
| `skip` | skip the test; a text says why |

## Running tests

### In the browser

**Run smoke tests** in the top bar runs the tests tagged `smoke` in the chosen environment. A project with no such tests still gets a useful check: every part that can be checked, and every plain `GET`. It asks first, just like the Console, when the environment is locked or a test would change data.

As each check finishes, the part of the map it was about takes its colour: **green** when its latest checks passed, **red** when one failed, **amber** when one was blocked. Hover the light on a card to see what was checked and what it answered. Each environment keeps its own colours, so switching environments shows how that one did. Checked cards also show the p95 of their health checks, and the Endpoints table a **Measured** p95 for each endpoint, both coloured against the budget.

The **Tests** page lists every test by kind with its latest result in the chosen environment. Run one, every test, or the tests with one tag; pick a test to see each of its steps: what was checked, what came back, which check failed and why, and for latency and load tests p50, p95 and p99 against their limits. Test runs in the Runs panel open there too. **Run every test** leaves load tests out; each runs from its own button.

The **Load** page shows each load test before it runs:
- what it asks for;
- what it is judged on;
- whether the chosen environment allows it, and the caps there.

While a load runs, two charts follow it second by second:
- **calls a second:** sent against the target rate, and failed;
- **time per call:** p95 and p50, against the limit.

One crosshair runs through both. The arrow keys read out each second, and the same numbers are in a table. **Stop** ends a run early: calls in flight get two seconds to finish, then the run ends as cancelled. **Export k6** saves the test as a k6 script.

### From the command line

```bash
systemscope trust                 # once: shows what the workspace may reach, then trusts it
systemscope test                  # every test but load tests, in the default environment
systemscope test smoke checkout   # only these tests
systemscope test catalogue-load   # a load test runs when it is picked
systemscope test --tag ci --env staging
systemscope test --smoke          # what "Run smoke" runs
```

Until the first npm release, run it from a clone with `pnpm ss test`. When the map is open for the same manifest, it follows these runs live, as if they had started in the browser.

| option | meaning |
|---|---|
| `-e, --env <env>` | where to test; by default the environment marked `default: true`, the only one, or `local` |
| `-t, --tag <tags>` | only tests with one of these tags; repeat it or separate with commas |
| `--type <types>` | only tests of these types; `--type load` picks every load test |
| `--smoke` | the smoke tests, as above |
| `--format github` | also print GitHub Actions annotations, on the line of the manifest that defines each failing test |
| `--junit <file>` | also write a JUnit XML report; `-` prints only the report |
| `--json` | print the runs as JSON instead |
| `--trust` | trust the workspace for this run only, without saving it |
| `-y, --yes` | agree to calls that can change data |
| `--allow-env <envs>` | unlock these locked environments for this run |
| `-m, --manifest <path>` | the manifest or project folder; the current folder by default |

The command exits with:

| code | meaning |
|---|---|
| 0 | every test passed or was skipped |
| 1 | a test failed, or could not run (for example, nothing was listening) |
| 2 | the manifest has errors, or an option is wrong |
| 4 | a guard said no: not trusted, a locked environment, or calls that change data without `--yes` |

### In CI

CI machines have no SystemScope settings, so trust the repository for the run:

```yaml
- name: Test the system
  run: npx systemscope test --tag ci --trust --format github --junit systemscope.xml
```

`--format github` puts failures on the pull request, at the test's line in `systemscope.yaml`. The JUnit file validates against the common JUnit XML schema, so test report actions and CI dashboards can read it.

### From the runner's API

`POST /api/tests/run` with `{ "env": "local", "tags": ["ci"] }` (or `ids`, `types`, or `"preset": "smoke"`) answers 202 with the tests it started; each test's run streams step by step on `/api/stream`. Add `?wait=1` to get the finished runs instead. A suite with calls that change data answers 428 once, for the whole suite, and so does a load anywhere but this machine.

A load test sends each second as a `run.progress` event on the stream, as it ends. `POST /api/runs/:id/cancel` stops a running load test.

### Exporting to k6

For loads bigger than the runner allows, or where it refuses to run them, such as production, export the test to [k6](https://k6.io):

```bash
systemscope export k6 -o load.js              # every load test, for the default environment
systemscope export k6 catalogue-load --env production
k6 run -e SHOP_PASSWORD=… load.js
```

The script has:
- a scenario for each test: an arrival rate, or virtual users, with its ramp-up;
- thresholds that pass and fail as SystemScope judges;
- a check on every call;
- sign-ins done once, in `setup()`.

**A load of a whole flow becomes a function that runs its steps in order.**
- **What carries over:** what a step extracts is saved for the steps after it, waits sleep, and `until` polls with its interval and number of tries.
- **Where a run stops:** at the first step whose status is not what `expect` says (below 400 when it says nothing). Other checks in `expect` are not carried over, and the script says which.
- **How runs are judged:** by k6's `iteration_duration` against the run's budget, and a `runs_failed` rate against `errorRate`, as SystemScope judges runs.
- **`until` waits:** for plain values and for `eq`, `ne`, `gt`, `gte`, `lt`, `lte`, `in` and `exists` checks. The script says when an `until` waits for something it cannot express.

**Secrets never enter it:** `${env:NAME}` becomes `__ENV.NAME`, and the script's first lines say which `-e NAME=…` to pass. Anything that cannot be carried over is said at the top of the script and by the command. On the runner, `GET /api/export/k6?env=local&tests=a,b` returns the same script.

## Results

Every test becomes a **run**, stored in `.systemscope/` next to the manifest, with one step per check: what was called, what came back, each check and why it failed. Secrets are hidden in stored runs, live events and reports alike, including in check messages that quote an answer.
