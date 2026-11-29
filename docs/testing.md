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
| `load` | coming in a later milestone; until then it is skipped, and says so |

### Health

Checks every node that can be checked, or only the nodes in `target`. Each kind is checked its own way:

| node | how it is checked |
|---|---|
| services, gateways, functions and frontends | a `GET` of `health.path` (default `/`), healthy on any 2xx or on `health.expectStatus` |
| Redis and Valkey | signs in if the URL has a password, then `PING`, and reads the server version |
| Postgres, MySQL and MariaDB | signs in with the user and password of the connection URL (`postgres://user:pw@host/db`, `mysql://…`) and reads the server version; a connection without a user gets a TCP check, and the result says how to get the deeper one |
| other stores, such as MongoDB | a TCP connection |
| WebSocket endpoints (`health: { probe: websocket }`) | a real handshake, checking the server accepted it |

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

The **Tests** page lists every test by kind with its latest result in the chosen environment. Run one, every test, or the tests with one tag; pick a test to see each of its steps: what was checked, what came back, which check failed and why, and for latency tests p50, p95 and p99 against their limits. Test runs in the Runs panel open there too.

### From the command line

```bash
systemscope trust                 # once: shows what the workspace may reach, then trusts it
systemscope test                  # every test, in the default environment
systemscope test smoke checkout   # only these tests
systemscope test --tag ci --env staging
systemscope test --smoke          # what "Run smoke" runs
```

Until the first npm release, run it from a clone with `pnpm ss test`. When the map is open for the same manifest, it follows these runs live, as if they had started in the browser.

| option | meaning |
|---|---|
| `-e, --env <env>` | where to test; by default the environment marked `default: true`, the only one, or `local` |
| `-t, --tag <tags>` | only tests with one of these tags; repeat it or separate with commas |
| `--type <types>` | only tests of these types |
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

`POST /api/tests/run` with `{ "env": "local", "tags": ["ci"] }` (or `ids`, `types`, or `"preset": "smoke"`) answers 202 with the tests it started; each test's run streams step by step on `/api/stream`. Add `?wait=1` to get the finished runs instead. A suite with calls that change data answers 428 once, for the whole suite.

## Results

Every test becomes a **run**, stored in `.systemscope/` next to the manifest, with one step per check: what was called, what came back, each check and why it failed. Secrets are hidden in stored runs, live events and reports alike, including in check messages that quote an answer.
