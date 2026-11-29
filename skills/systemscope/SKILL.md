---
name: systemscope
description: Map, document and test a software system's architecture with SystemScope. Use when asked for an architecture map or service diagram, a list of a system's endpoints, how data flows between services, frontends, workers, databases, caches and queues, the tech stack and versions, smoke, contract or latency tests, latency budgets, or to create, update or check systemscope.yaml. Reads the code, writes systemscope.yaml with evidence for every fact, and proves it with systemscope validate and systemscope check. Works for any language or framework.
license: Apache-2.0
compatibility: Needs Node.js 22.19 or newer and the systemscope command. Works with any language or framework.
metadata:
  version: "0.1.0"
  homepage: https://github.com/BhuwanJoshi-01/systemscope
---

# SystemScope

SystemScope draws a live map of a software system from one file, `systemscope.yaml`: its parts (frontends, services, workers, datastores, queues, outside services), every endpoint, the arrows between parts, the tech stack, and how fast each part should be. The same map can call the system and test it.

This skill writes or updates `systemscope.yaml` from the code, with evidence for every fact, and proves it matches the code.

## When to use it

- "Map this repository", "draw the architecture", "which services talk to which".
- "List every endpoint", "what does this system use: databases, queues, outside APIs".
- "Set up SystemScope", "write systemscope.yaml", "update the map", "the map is out of date".
- "Add smoke, contract or latency tests", "set latency budgets".

Do not use it to change the application itself, to run load tests against shared systems, or to read secrets.

## Hard rules

1. **Never write a secret value.** Write a placeholder: `${env:DATABASE_URL}`, `${file:secrets.json#/token}`, `${totp:env:ADMIN_TOTP}`. If you see a real secret in the code, do not copy it anywhere; tell the user.
2. **Every fact has evidence and confidence.** `evidence: "api/src/routes/users.ts:42"` (a file and line), a URL, or `scan:<detector>`. `confidence: confirmed` when you read it in the code; `confidence: inferred` when you concluded it.
3. **Never invent an endpoint, a part or an arrow.** If you cannot find it in the code, leave it out, or mark it `inferred` and ask.
4. **Ask before anything that calls the system.** `systemscope test` makes real calls. Never call shared or production environments, never send calls that change data, and never run load tests without an explicit yes. Never production.
5. **Only the manifest is yours.** Change application code only when the user asks. Keep the user's ids, comments and order when you update a manifest.
6. **Private projects stay private.** If the user says a project is private, keep its manifest out of any public repository. `systemscope init <project> --scan --out <folder>` writes it in a folder of its own, with `project.root` pointing back at the code; the other commands take that folder, and the project is left untouched.

## The commands

```bash
systemscope scan --json          # what the code is made of: modules, languages, tech, routes
systemscope init --scan          # a starter systemscope.yaml from the scan
systemscope validate --json      # is the manifest valid? every problem with file:line
systemscope check --json         # does the map match the code? drift, with YAML to add
systemscope serve                # open the live map (for the user)
systemscope test --env local --json   # run the tests: real calls, ask first
```

If `systemscope` is not installed, see [references/cli.md](references/cli.md). Exit codes: 0 fine, 1 drift or failed tests, 2 invalid manifest or usage, 4 a safety guard said no.

## Checklist

1. **Look for a manifest.** `systemscope.yaml` at the project root. If there is one, go to [Updating a map](#updating-a-map).
2. **Scan.** `systemscope scan --json`. It reports:
   - `modules`: folders with a dependency file, usually one per service or app;
   - `tech`: frameworks, datastores, queues, search, storage, email and outside services, each with its packages, versions and files;
   - `runtimes` and `languages`;
   - `routes`: full paths with `file:line`, today for **Express, Fastify, Hono, Koa, NestJS, the API routes of Next.js, SvelteKit and Nuxt, FastAPI, Flask, Django** (with REST framework routers), **Go's net/http, gin, echo, fiber, chi and gorilla/mux, Spring, JAX-RS and Micronaut** on the JVM, **Rails, Laravel, ASP.NET Core, axum and actix-web**. For other frameworks, read the routes yourself (step 4).
3. **Start the file.** `systemscope init --scan` writes a valid starter: a part per service, app and worker, its endpoints, a node per datastore, queue and outside service, and arrows guessed from dependency files. Read it.
4. **Read the code for what a scan cannot know.** Use the playbook for the stack:
   [Node](references/discovery-node.md) · [Python](references/discovery-python.md) · [Go](references/discovery-go.md) · [JVM](references/discovery-jvm.md) · [Ruby, PHP, Elixir and .NET](references/discovery-ruby-php-dotnet.md) · [Rust](references/discovery-rust.md) · [mobile](references/discovery-mobile.md) · [infrastructure](references/discovery-infra.md).
   - **Arrows** (`uses:`): which part calls which, over which protocol, found where the client is created or called.
   - **Endpoints**: routes the scanner cannot read yet, and for each endpoint its `auth`, `touches` (stores it reads or writes), `limits`, `handler`.
   - **Groups** for frames on the map: clients, core services, data, partners.
5. **Write 3 to 7 key flows**: the journeys that matter, from the front-end call through the API to the stores and queues. See [references/flows-and-tests.md](references/flows-and-tests.md).
6. **Environments and sign-in.** Addresses under `environments.<env>.urls` and `connections`, secrets only as placeholders, and sign-in profiles under `auth`. Never production unless the user asks, and then `locked`.
7. **Budgets.** Leave the defaults unless the team has targets. Each kind of part has a sensible default.
8. **Tests.** A health test for every part, a smoke test of every plain GET, contract tests for endpoints with a response schema, and latency tests for hot endpoints. Load tests only on local.
9. **Prove it.** Loop until both are clean, or every remaining item is explained:
   ```bash
   systemscope validate --json
   systemscope check --json
   ```
10. **Ask, then test.** With the user's yes, and the services running: `systemscope test --env local --json`.
11. **Report.** Use the [report template](#the-report).

## The manifest in 30 lines

```yaml
version: 1
name: shop
groups: { clients: { label: Clients }, core: { label: Core }, data: { label: Data } }
nodes:
  web: { kind: frontend, tech: [typescript, react, vite], group: clients, code: web,
         uses: [{ to: api, protocol: http, evidence: "web/src/api.ts:14", confidence: confirmed }] }
  api:
    kind: service
    tech: [typescript, express]
    group: core
    code: api
    health: { path: /health }
    endpoints:
      auth.login: { method: POST, path: /auth/login, auth: none, evidence: "api/src/auth.ts:12", confidence: confirmed }
      orders.get: { method: GET, path: "/orders/{id}", auth: shopper, touches: [db], evidence: "api/src/orders.ts:30", confidence: confirmed }
    uses:
      - { to: db, protocol: sql, mode: readwrite, evidence: "api/src/db.ts:3", confidence: confirmed }
      - { to: queue, protocol: redis, mode: publish, topic: order.created, confidence: inferred }
  worker: { kind: worker, tech: [bullmq], code: worker, uses: [{ to: queue, protocol: redis, mode: subscribe }] }
  db: { kind: database, tech: [postgresql], group: data }
  queue: { kind: queue, tech: [bullmq], group: data }
environments:
  local: { kind: local, default: true, urls: { api: "http://127.0.0.1:3000" },
           connections: { db: "${env:DATABASE_URL}" } }
auth:
  shopper: { type: bearer, token: "${env:SHOP_TOKEN}" }
tests:
  up: { type: health }
  smoke: { type: smoke, target: api }
```

Inside `{ … }`, quote any value that contains `,` `:` `{` `}` or `#`, and every path with `{id}`. The full reference is [references/manifest.md](references/manifest.md); larger examples are in [examples/](examples/).

## Updating a map

Let drift lead. Run `systemscope check --json` and work through `items`:

| kind | what to do |
|---|---|
| `endpoint-missing-in-map` | Read the route at `at`. If it is real, add the `suggestion.yaml` line under `suggestion.under`, adjusting the id if the team's naming differs. |
| `endpoint-missing-in-code` | The endpoint may be gone, renamed, served by a framework the scanner cannot read, or mounted at a prefix it cannot read (the message then says so). Check the code, then ask the user before removing it. |
| `edge-missing-in-map` | A part calls another part's routes, or an outside service's `hosts`, with no arrow between them. Read the call at `at`; if it is real, add the `suggestion.yaml` arrow under `suggestion.under`. |
| `code-folder-missing` | The part's code moved. Fix `code:`. |
| `evidence-stale` | The file moved or was deleted. Find the new place and fix `evidence:`. |
| `unverifiable` | Set `code:` on the part, or check its endpoints by reading the code. |

Keep ids, comments and the order of entries. For a big repository with a lot of old drift, `systemscope check --update-baseline` records today's drift so only new drift fails CI. More in [references/cli.md](references/cli.md).

## Live mode, only when asked

To see real traffic on the map, services send OpenTelemetry traces to the runner. Set it up only when the user asks: it changes how their services start. Each service's `service.name` must be its part's id or `otel.serviceName`. The settings and recipes for Node, Python, Go and containers are in [references/otel.md](references/otel.md).

## When something fails

`validate` reports codes such as `SS101` (unknown key) or `SS200` (unknown node), each with a position and a hint. The common ones, and how to fix them, are in [references/errors.md](references/errors.md). Safety rules, trust and environments are in [references/safety.md](references/safety.md).

## The report

```markdown
## SystemScope map for <repository>

- **Parts:** <n> services, <n> apps, <n> workers; <n> datastores, queues and outside services
- **Endpoints:** <n> (<n> confirmed, <n> inferred)
- **Flows:** <names>
- **Checks:** validate passed; check: <n> parts and <n> routes compared, <n> open items
- **Please confirm** (inferred): <list>
- **Questions:** <list>
- **Next:** `systemscope serve` opens the map; `systemscope test --env local` runs the tests once the services are up.
```
