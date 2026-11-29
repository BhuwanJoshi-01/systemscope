# Changelog

What changed in each SystemScope release. Versions follow [semantic versioning](https://semver.org).

## Unreleased

- `systemscope export static` writes the whole map as a folder any web host can serve, such as
  GitHub Pages: read-only, it calls nothing. Environment addresses and issues stay out unless
  asked for. See [sharing the map](docs/sharing.md).
- The Tests page no longer asks for stored runs when no runner is behind the page.
- Load tests of a whole flow: `{ type: load, flow: checkout }`. Each run goes through every
  step, with its own values and what earlier steps saved. The caps count every call a run can
  make, and the result has each step's own calls and why runs failed. The demo has one: four
  virtual users browsing the catalogue.
- A load in a shared environment whose calls change data asks once, and now says both.
- `systemscope export k6` carries loads of a whole flow: each run goes through the steps in order,
  saving what they extract, polling `until`, and judged on whole runs.
- The exports show the whole path of a file they write outside the current folder.
- `scan` reads Docker Compose files: the services they run, the image each runs and the tech it
  is, the folders they are built from, the ports they publish here, what they start after and
  which other services their environment names. Values in an environment are never kept.
- `init --scan` uses Compose: datastores take the names Compose gives them (`db`, not `postgresql`),
  parts get arrows from what they start after and the hosts their environment names, and the
  local environment gets its addresses from the ports Compose publishes. Other services Compose
  runs are named in a comment.
- `check` finds services Compose runs that the map has no node for, and offers the node to add.
- `scan` reads Kubernetes manifests: the workloads they run, their images and the tech they are,
  the Services that reach them, the hosts and paths Ingresses route to them, and the other
  Services their environment names. Values in an environment are never kept.
- `init --scan` and `check` use Kubernetes workloads as they use Compose services. The addresses
  Ingresses give are offered in a comment, for the environment they belong to.
- `scan` reads Ktor routes: `routing { }` blocks, `route(…)` prefixes, verbs with and without a
  path, and `fun Route.…()` functions called from them in any file. `check` compares Ktor apps
  with the map.
- An actix route with a pattern that crosses slashes (`/static/{tail:.*}`) is a catch-all,
  `/static/{*tail}`, as the map writes one.
- Express 5 routes read as Express 5 writes them: `/files/*splat` is a catch-all, and
  `/users{/:id}` is both `/users` and `/users/{id}`, so `check` matches them with the map.
- A Rails route with a glob (`get 'files/*path'`) is a catch-all, so `check` matches it with the
  map's `/files/{*path}` instead of reporting both as drift.
- `scan` reads Elixir projects (`mix.exs`, `mix.lock`) and Phoenix routes: scopes, verbs, `live`,
  `forward`, and `resources` with `only`, `except`, `singleton` and nesting. `check` compares
  Phoenix apps with the map.
- gRPC services are checked with the standard health service (`grpc.health.v1`), over HTTP/2, with
  no package needed. A server without that service still counts as up.
- MongoDB is checked by saying `hello`, not only by opening a connection: the result says what part
  the server plays, such as the primary of a replica set, and its version. It needs no package.
- The map's comparison with the code scans in a thread of its own, and stops after 2 minutes:
  the runner keeps answering however slow a scan is.

## 0.1.0 (2026-11-29)

The first release. You describe a system in one `systemscope.yaml` file, see it as a map, test it
from the same map, and keep the map true to the code.

### The map

- A live, n8n-style map of a system's parts: 16 kinds, from frontends and services to databases,
  queues and outside services. It shows them in their groups, with the protocol on every arrow
  and each part's tech and logo. The map follows the file as you save it.
- Pages for endpoints, the tech stack (a card per technology), known issues and settings, an
  inspector for whatever is selected, and a command palette (Ctrl+K) that finds anything.
- Large maps stay quick: with 500 parts and 900 arrows, the first part is on screen in about
  1.5 seconds and panning stays smooth. Far out, parts become name-only chips.
- Dark and light themes. Every page passes WCAG 2.1 AA checks, and motion stops when the system
  asks for reduced motion.
- `systemscope demo`: a made-up shop with stand-in services, to try everything without a system
  of your own.

### The manifest

- Parts, endpoints, arrows, groups, environments, sign-in profiles, flows, tests, issues and
  speed budgets, in one file or split with `include:`.
- `systemscope validate` reports every problem with its file, line, column, a code and a hint.
- A JSON Schema gives editors autocomplete (`systemscope schema`).
- Secrets are only ever placeholders (`${env:…}`, `${file:…}`, `${totp:…}`), resolved by the
  runner when a call needs them.

### Calling and testing

- A console to call any endpoint, with DNS, connect, TLS, first-byte and download times, copy as
  curl, and save as a test.
- Health, smoke, contract, latency, flow and load tests, run from the page or with
  `systemscope test`, with JSON, JUnit and GitHub annotations for CI.
- Probes for HTTP, TCP, WebSocket, Redis, Postgres and MySQL.
- Sign-in profiles: bearer tokens, API keys, basic auth, cookies, OAuth2 client credentials, and
  login steps with a fresh one-time code (TOTP) when a second factor is needed.
- Each part turns green, yellow or red on the map, with its speed against its budget.

### Flows

- Journeys through the system, step by step: each step can use what earlier ones returned, and
  wait for results that arrive later.
- A timing waterfall, replay at 1×, 5× or 20×, and the flow drawn on the map.

### Load

- Load tests at a steady rate or with virtual users, in a thread of their own, shown second by
  second, with a stop button that stops within 2 seconds.
- Limits by environment: 2,000 requests a second on your own machine, 50 on shared ones (only
  when allowed), and never in production.
- `systemscope export k6` writes load tests as a k6 script for bigger runs.

### Live mode

- Services send OpenTelemetry traces to the runner (OTLP over HTTP: protobuf or JSON, gzipped or
  not), and every call moves along its arrow as it happens.
- Calls from tests and flows carry a `traceparent`, so a flow's waterfall shows what each service
  did for each step.
- What the traffic shows that the map lacks comes up in the map's tray, with the line to add.
- `systemscope demo --live` shows it with nothing else running. `serve --otlp-listen` takes spans
  from services in containers.

### Keeping the map true

- `systemscope scan` reports a project's languages, tech and versions, routes in 26 frameworks,
  and the calls between parts.
- `systemscope init --scan` writes a first map from that.
- `systemscope check` compares the map with the code, with no calls and no secrets, so it is safe
  in CI. Only confirmed facts fail it, and a baseline lets an existing project adopt it.
- The map's tray lists the differences, with an Add button for each.

### Editing in the browser

- Add, rename, connect and move parts on the map. Saving shows the YAML diff first, and touches
  only the lines you changed.
- Writes are atomic, with backups. When the file changed on disk meanwhile, you choose whose
  change to keep.

### Agent skill

- `skills/systemscope` teaches an AI agent to map a repository: scan, read the code, write the
  manifest with evidence for every fact, and check it.
- It has references for each stack and for OpenTelemetry. `systemscope skill install` puts it
  where agents look.

### Sharing

- `systemscope export mermaid` draws the map as a Mermaid chart for a README. The command palette
  copies the same chart.

### Safety

- The runner listens on 127.0.0.1 only, refuses other host names, and needs a session that only
  the link it prints can start.
- A workspace makes no calls until you trust it. Trust lives in your own settings folder, never
  in the repository.
- Secrets go only to the hosts of the environment they belong to. Redirects and DNS answers are
  checked again, and cloud metadata addresses are blocked.
- Production is locked and read-only. Calls that change data ask first, away from your own
  machine. Secrets are hidden in everything stored or shown, in every form they take on the way
  out.
- Files are read only beside the manifest, or from your own `allowFiles`: secret files, dotenv
  files and included manifest files alike. Only regular files are read, and manifests only up to
  4 MB.
- A call's host comes from its URL alone, never from a header, and only headers that carry no
  secret follow a redirect to another origin.
- SystemScope never writes its own files through a link a repository ships: its data folder,
  layout, backups and drift baseline, and what `init` and `skill install` write.
- A load counts as local only when its host is. Its host is looked up once, and the load connects
  only there.
- Code made to slow scanning down, and floods of spans, cannot freeze the runner.

### Packaging

- One npm package, `systemscope`, for Node.js 22.19 or newer. It carries the web UI, the demo and
  the agent skill, and lists the licenses of the components the UI bundles. CI installs the
  packed package in an empty folder and runs it.
