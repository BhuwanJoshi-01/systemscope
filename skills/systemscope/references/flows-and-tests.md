# Flows and tests

## Flows

A flow is a journey through the system, step by step. Write 3 to 7 of them, for the journeys that matter: signing in, the main purchase or action, the main background job.

```yaml
flows:
  checkout:
    label: A customer places an order
    actor: web                       # who starts it
    steps:
      - { call: api.cart.add, auth: shopper, body: { productId: 1, qty: 1 }, expect: { status: 200 } }
      - { id: order, call: api.orders.create, auth: shopper, expect: { status: 201 }, extract: { orderId: $.id } }
      - { hop: api -> jobs, note: order.created is queued }   # a step the map shows but cannot call
      - { hop: jobs -> worker }
      - call: api.orders.get
        auth: shopper
        params: { id: "${steps.order.orderId}" }
        until: { body: { $.status: paid }, timeout: 15s }      # poll until the worker is done
        expect: { status: 200 }
```

- `call` is an endpoint reference: `api.orders.get`, or `"api:GET /orders/{id}"`.
- `hop: a -> b` follows an arrow already on the map; `validate` reports a hop with no matching arrow.
- `extract` saves values from an answer (`$.id`, `header:location`, `cookie:session`) for later steps: `${steps.order.orderId}`.
- `expect` checks the answer: `status` (`201`, `[200, 201]` or `"2xx"`), `headers`, `body` with JSON paths and matchers (`eq`, `gt`, `contains`, `matches`, `exists`, `type`, `length`…), `latency`, `schema`.

## Tests

```yaml
tests:
  up:       { type: health, tags: [smoke, ci] }                     # every part that can be checked
  smoke:    { type: smoke, target: api, tags: [smoke, ci] }         # every GET of api that needs no parameters
  shapes:   { type: contract, target: [api.orders.get], tags: [ci] } # answers match the endpoint's response schema
  fast:     { type: latency, target: api.products.list, samples: 50, thresholds: { p95: 80ms } }
  checkout: { type: flow, flow: checkout, env: [local] }
  busy:     { type: load, target: api.products.list, profile: { rps: 50, duration: 30s }, env: [local] }
```

- **health**: every part with an address in the environment: services by a GET of their `health.path`, Redis by `PING`, databases by signing in when the connection has a user.
- **smoke**: endpoints answer; by default every GET without parameters, any 2xx.
- **contract**: needs `response: { schema: … }` on the endpoint, written inline or as `openapi:<file>#/<pointer>`.
- **latency**: thresholds are hard limits; without them the endpoint's budget applies, with a 25% warning band.
- **flow**: runs a flow's steps in order. Calls pass with their `expect` (or below 400), `extract` values for later steps, and `until` repeats a call until a result that comes later is there. Hops are described, not called. After a step fails, the rest are skipped with the reason.
- **load**: puts one endpoint (`target`) or a whole flow (`flow`) under load: `rps` (calls, or runs of the flow, started each second) or `vus` (users calling, or running the flow, back to back) for a `duration`, with an optional `rampUp`. A run of a flow goes through every step with its own values; the caps count every call a run can make, `until` tries included, so give flows under load a short `until.timeout`. A step that sends a one-time code cannot be loaded. Judged like latency, and failed calls count against `errorRate`. Write load tests for local only (`env: [local]`). A load runs only when it is picked by id, `--type load` or a tag, never with every test, and never without the user's explicit yes. Other environments are capped low and asked about; production never runs one. For bigger loads, or production, `systemscope export k6` writes a k6 script for the user to run themselves.

Tag the fast, safe tests `smoke` (the map's **Run smoke tests** button runs them) and `ci` (for `systemscope test --tag ci` in CI).
