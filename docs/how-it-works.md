# How SystemScope works

This guide explains SystemScope in plain words: what each part does, how the parts talk to each other, and why it is built this way. It grows as new parts are finished.

## The big picture

SystemScope has three parts:

1. **The manifest**: a file called `systemscope.yaml` that describes your system.
2. **The runner**: a small program that runs on your computer. It reads the manifest and does the work: calling your APIs, running tests and timing everything.
3. **The web UI**: a React website that the runner opens in your browser. It draws the map and shows the results.

Alongside them, the **scanner** reads your code: it writes a first manifest, and checks that the manifest still matches the code ([Part 6](#part-6-mapping-your-repository)).

```mermaid
flowchart LR
  C[Your code] -. scan and check .-> M
  M[systemscope.yaml<br/>your architecture as data] --> R[Runner<br/>Node.js on your machine]
  R -- REST API + live events --> U[Web UI<br/>React in your browser]
  R -- requests, pings, tests --> S[(Your services<br/>APIs, databases, caches)]
```

## Part 1: the manifest

A **manifest** is a file that lists things. Ours lists the parts of your system:

- **Nodes**: the boxes on the map. A frontend, an API, a worker, a database, a cache, a queue, or an outside service like a payment provider.
- **Endpoints**: the URLs an API answers, like `POST /auth/login`.
- **Edges**: the arrows. "The API reads from the database", "the worker takes jobs from the queue".
- **Flows**: a journey through the system, step by step. "A user logs in, then places an order."
- **Environments**: where the system runs: your laptop, a staging server, production.
- **Tests**: checks that the system works and is fast enough.

The manifest is **data, not code**. SystemScope never runs anything written in it. That makes it safe to open a manifest from a repository you do not fully trust.

*Why YAML?* People can read and edit it, it allows comments, and editors can autocomplete it with a JSON Schema.

### How a manifest is checked

When you run `systemscope validate`, the manifest goes through four stages. Each stage catches a different kind of mistake.

```mermaid
flowchart LR
  A[1. Read YAML] --> B[2. Merge includes] --> C[3. Check the shape] --> D[4. Check the meaning]
```

1. **Read the YAML.** The text is turned into data. Mistakes here are *syntax errors*: wrong indentation, a missing colon, an unquoted `{` inside `{ … }`. One mistake can confuse the reader for the rest of the file, so SystemScope shows only the first few.
2. **Merge includes.** A big manifest can be split into files with `include:`. This stage reads every file and joins the sections together. It remembers which file each node came from, so later problems point at the right file.
3. **Check the shape.** A *schema* is a description of what the data must look like: `kind` must be one of the known kinds, `tech` must be a list, `version` is required. SystemScope's schema is written once, with the [zod](https://zod.dev) library, and turned into three things: TypeScript types for the code, a JSON Schema for editor autocomplete, and the [manifest reference](manifest.md).
4. **Check the meaning.** Some mistakes have the right shape but still make no sense: an edge to a node that does not exist, a flow step that uses a value no earlier step saved, a password pasted into the file. These *semantic* checks need the whole manifest, so they run last.

Every problem gets:

- a **code** such as `SS200`, so scripts and AI agents can recognise it (see the [diagnostics reference](diagnostics.md));
- a **file, line and column**, so your editor can jump to it;
- a **hint** when the fix is clear, such as *Did you mean "api"?*

*Why stop after the shape check if it fails?* The meaning checks assume the shape is right. Running them on broken data would only produce confusing follow-on errors.

## Part 2: the runner

The runner is a small web server that starts when you run `systemscope serve`. It listens only on `127.0.0.1`, which means "this computer only". Other computers on your network cannot reach it.

*Why not call your APIs straight from the browser?* For three reasons:

1. **CORS.** Browsers block a web page from calling APIs on other addresses unless those APIs allow it. Your APIs probably do not allow SystemScope's page, and they should not have to.
2. **Secrets.** Tests often need passwords or tokens. If the browser sent them, the page would have to see them. The runner keeps secrets to itself and never sends them to the page.
3. **Not everything speaks HTTP.** A browser cannot open a connection to a database or Redis. The runner can, so it can check that they are alive.

### Signing in

When the runner starts, it prints a link with a one-time **token** in it. Opening that link swaps the token for a **cookie**: a small value the browser sends back with every request. The cookie works only for this runner, on this computer, and other websites cannot read or send it. That is why the printed link is "for you only".

*Why not leave the runner open to anyone on this computer?* Any web page you visit could try to call `127.0.0.1`. Without the cookie, the runner answers such calls with "not signed in". It also refuses requests addressed to any name other than this computer (`127.0.0.1`, `localhost` or `[::1]`, on its own port), which blocks a trick called *DNS rebinding*.

### When you save the manifest

The runner watches your manifest files. When you save one, the map changes a moment later:

```mermaid
sequenceDiagram
  participant E as Your editor
  participant R as Runner
  participant U as Web UI
  E->>R: the file changes on disk
  R->>R: wait for the saves to settle, read and check the manifest
  R-->>U: live event "workspace.changed"
  U->>R: fetch the new manifest
  U->>U: redraw the map
```

If the new version has errors, the runner keeps the **last version that loaded** and sends the errors along with it. The UI keeps drawing that version and shows a banner with the first error and its `file:line:col`, so a typo never wipes your map.

## Part 3: the web UI

The UI is a React app. It asks the runner for the manifest over a normal REST API. Then it keeps one connection open for **live events**, using a browser feature called Server-Sent Events: a request that stays open so the runner can keep sending small messages ("a test started", "this step took 42 ms"). The map lights up as those messages arrive.

### How the map is drawn

The map reads **from left to right, the way a request travels**: clients first, then the services that answer them, then the places data lives, then outside services. Groups from your manifest become **frames** around their nodes.

Working out where every box goes is called **layout**. SystemScope uses [ELK](https://eclipse.dev/elk/), a layout engine built for diagrams like this, and runs it in a **Web Worker** (a background thread) so the page never freezes. Each group is laid out on its own, and then the groups are placed as boxes. This keeps big maps fast and compact: see [map performance](dev/performance.md).

The **shape of a node** tells you what it is, as in classic architecture diagrams:

| shape | kind |
|---|---|
| a card with a coloured top edge | something people use: a website or a mobile app |
| a plain card | a service, worker, job, gateway or function |
| a cylinder | a store: a database, cache, search index or file storage |
| a stack of cards | a queue or stream: messages waiting their turn |
| a dashed card | something outside your system, such as a payment provider |

**Arrows** follow the data. A solid arrow is a call that waits for an answer. A dashed arrow is a message that is sent and not waited for. A tinted arrow means reading or writing data. When you zoom in, each arrow shows a short label, such as `orders, products, users`.

### Finding your way around

- **Click anything** (a node, an arrow, a group or an endpoint) to see its details in the **inspector** on the right: what it is built with, its expected speed, its connections and where in the code it lives.
- **Pages** on the left: the **Map**, every **Endpoint** in one filterable table, the **Stack** (each technology, what it is for and how fast it usually is), known **Issues**, and **Settings** (environments, sign-in profiles and manifest problems).
- **Keys**: **Ctrl+K** (⌘K on a Mac) searches everything and jumps to it, **F** fits the whole map on screen, and **Esc** clears the selection.
- Choosing something in a panel or the search **highlights it on the map** and moves the map to it.

### Big systems

When you zoom far out, the details on each card get too small to read, so cards turn into **name-only chips** with larger text. Maps with more than 150 nodes open at a readable zoom in the top left corner, with a **minimap** of the whole system in the corner. Only the parts on screen are drawn, so moving around stays smooth.

### The demo

`systemscope demo` opens **Demo Shop**, a made-up online store, so you can look around before mapping your own system. It runs on a temporary copy, so you can edit it freely. Small stand-ins answer for its API, search service, web apps, Redis and database, so calls and tests get real answers: `systemscope test` passes against them. The UI also shows the demo when there is no runner behind it (for example a copy of the website on its own), or when the address ends in `?demo=1`. A banner always says when you are looking at the demo.

### Light and dark

The UI is dark by default. Switch with the sun or moon button in the top bar, or choose *Light*, *Dark* or *Match my system* in Settings. The choice is remembered in your browser only.

## Part 4: calling your system

The **Console** sends a request to any endpoint and shows the answer with where the time went. Behind it, the runner takes every call through the same checks, whether it comes from the Console, a test, or an agent using the API.

```mermaid
flowchart LR
  A[A call] --> T{Workspace trusted?}
  T -- no --> X1[Refused: trust it first]
  T -- yes --> P{Environment rules}
  P -- locked --> X2[Type its name to unlock]
  P -- read-only and changes data --> X3[Refused]
  P -- changes data, not local --> C[Asks: Send it?]
  P -- fine --> S[Sign in, fill in secrets]
  C -- yes --> S
  S --> H{Host allowed?}
  H -- no --> X4[Refused]
  H -- yes --> R[Send, timed] --> D[Hide secrets, store the run, stream it]
```

### Trust

The first time you open a project, SystemScope has not called anything yet. A banner offers **Review and trust**, which lists every address the manifest may call and every file and environment variable it may read. Until you trust it, nothing is called and no secret is read. If the manifest later adds a new address or file, SystemScope asks again.

*Why ask at all?* A manifest from someone else's repository could try to send your secrets to its own server. Trust is kept in your own settings folder, so a repository cannot trust itself.

### Environments and their rules

The picker in the top bar chooses where calls go: your laptop, a shared test server, production. Each environment has rules:

- **Local** environments let anything through.
- **Others** ask *Send it?* before any call that can change data, such as a `POST`.
- **Read-only** environments refuse calls that can change data.
- **Locked** environments (production, by default) need their name typed before anything is sent, and stay unlocked for 15 minutes.

### Secrets

A manifest never holds a password. It holds a **placeholder** that says where to find it:

| placeholder | where the value comes from |
|---|---|
| `${env:API_TOKEN}` | an environment variable, or a `.env` file the environment lists |
| `${file:secrets.json#/token}` | one value of a file beside the manifest |
| `${totp:env:ADMIN_TOTP}` | a fresh one-time code, made from a secret |

Only the runner fills these in, just before sending, and only for the environment's own addresses. Every value it fills in is remembered and hidden everywhere it could show up: answers, stored runs, live events, error messages. You see `Bearer [redacted]`, never the token.

**Sign-in profiles** say how to sign in: a fixed token, an API key, a user name and password, a token from an OAuth server, or your own login endpoints, called step by step (for example a password, then a one-time code). The session is reused until it runs out. If the profile asks for it (`refreshOn: [401]`), SystemScope signs in again once when the server says the session expired; tokens from an OAuth server are refreshed the same way.

### Runs

Every call becomes a **run**: what was sent, what came back, how long each part took. The **Runs** panel at the bottom lists them as they finish, and any run opens in the Console again. Runs are stored in `.systemscope/` next to your manifest; that folder keeps itself out of git.

For the full list of threats and how each is handled, see the [security model](security.md).

## Part 5: testing your system

A **test** asks one question about your system and answers it with calls. Tests are written in the manifest, under `tests:`, and come in kinds:

| kind | the question |
|---|---|
| health | Is each part up? Services answer a web request; Redis answers `PING`; databases accept a connection. |
| smoke | Do the endpoints answer? By default, every `GET` that needs nothing filled in. |
| contract | Does each answer match what the endpoint says it returns? (Its *schema*.) |
| latency | Is the endpoint fast enough? It is called many times and the p50, p95 and p99 are compared with the budget. |

Every call a test makes goes through the same checks as the Console: trust, locked and read-only environments, asking before anything that changes data. A whole set of tests asks once, not call by call.

### Run smoke, and the map turns green

**Run smoke tests** in the top bar runs the tests tagged `smoke`, or, when there are none, a health check of every part and a call to every plain `GET`. As each check finishes, the part of the map it was about turns **green** (it passed), **red** (it failed) or **amber** (a guard stopped it). The light on the card tells you what was checked; the **Tests** page shows every step.

### How fast, against what is expected

Every check is timed. A part's card shows the **p95** of its recent health checks, and the Endpoints table shows each endpoint's p95 next to the p95 it is expected to have, its **budget**. Green is within the budget, amber up to 25% over, red further over. The inspector says where the numbers come from, such as *the last 8 health checks* or *a latency test of 50 calls*, and when they were measured. A latency test speaks for its endpoint for an hour, because it times many calls; after that, recent calls take over.

### From the terminal and in CI

`systemscope test` runs the same tests from the command line and exits with **0** when everything passed and **1** when something failed, so CI can stop a broken change. If the map is open at the same time, it follows along: the runner watches the run log that every SystemScope process writes next to the manifest, so a run started in a terminal, or by an agent, colours the map as it goes. It can also write a JUnit report, which most CI systems display, and put failures on a pull request at the line of the manifest that defines the test.

The full guide, with every option: [testing](testing.md).

## Part 6: mapping your repository

Writing a manifest by hand for a big system takes a long time, and a map written once soon falls out of date. SystemScope reads the code to write most of the map, then keeps checking the two against each other.

```mermaid
flowchart LR
  C[Your code] --> S[scan]
  S --> I[init --scan]
  I --> M[systemscope.yaml]
  M --> K[check]
  S --> K
  K --> D[What differs, with the line to add]
```

### Reading the code: `scan`

`systemscope scan` looks through a project and reports what it is made of. It changes nothing and calls nothing.

1. **Which files.** It asks git for the project's files, so whatever `.gitignore` leaves out stays out. It also skips folders such as `node_modules`, `vendor` and `dist`, and files over 1 MB.
2. **What each module uses.** Dependency files such as `package.json`, `pyproject.toml`, `go.mod`, `pom.xml`, `Gemfile`, `composer.json`, `.csproj` and `Cargo.toml` say which frameworks, datastores, queues and outside services a module uses, and which versions.
3. **The routes.** For each web framework there is a **detector** that finds the routes the code answers, such as `GET /users/{id}`, with the file and line where each is declared. Today that is 26 frameworks, from Express and FastAPI to Spring, Rails, ASP.NET Core and axum.
4. **The calls.** It also finds the calls the code makes (`fetch`, axios, WebSockets, and the project's own helpers that wrap them), with the path each one asks for.

The same files always give the same output, byte for byte, so a scan can be compared with the last one.

*How does a detector read routes?* For JavaScript and TypeScript, the code is parsed into a **syntax tree**, the structure a compiler sees, so the detector can follow a router from file to file: `app.use('/v1', v1)` in one file, `v1.use('/auth', auth)` in a second and `auth.post('/login', …)` in a third make `POST /v1/auth/login`. For other languages it matches the shapes routes are declared in, such as `@app.get("/users/{id}")` or `@GetMapping`, after blanking out comments and text that could fool it. When a prefix is only known when the program runs, such as `app.use(process.env.API_PREFIX, router)`, the route is still listed, but marked **inferred**.

### A first map: `init --scan`

`systemscope init --scan` turns the scan into a starter manifest: a part for each app, service and worker with its endpoints, a node for each datastore, queue and outside service, and the arrows between them. Arrows come from two places:

- **Calls matched to routes.** The web app calls `/v1/me` and only the API answers it, so the web app uses the API. When several parts answer a call alike, the one its base names wins (a call to `${SEARCH_URL}/query` goes to `search`); otherwise the call draws no arrow, because a wrong arrow is worse than a missing one.
- **Dependency files.** A service that depends on `ioredis` probably talks to Redis.

Every fact carries **evidence** (the file and line it came from) and a **confidence**: `confirmed` when it was read in the code, `inferred` when it was guessed. A person, or an agent, then checks the guesses. `--out` writes the map somewhere else, with `project.root` pointing back at the code, for a map that must not live in the repository it describes.

### Keeping it true: `check` and the map

`systemscope check` validates the manifest, scans the code and compares them: routes missing from the map, endpoints missing from the code, calls with no arrow, code folders that moved. Only what it is sure of fails it, and guesses are warnings. It makes no calls and reads no secrets, so it is safe to run on every pull request. A repository can adopt it gradually with a **baseline**, a list of the differences it already has, so that only new ones fail. The full guide: [drift and CI](drift-and-ci.md).

The map shows the same comparison. When the map and the code differ, a chip at the top right counts the differences and opens a list of them, each with its file and line and the line to add to the manifest.

### Letting an agent do it: the skill

`systemscope skill install` gives an AI coding agent the SystemScope skill: a `SKILL.md` with hard rules (never write a secret, cite evidence for every fact, never invent an endpoint), a checklist (scan, start the file, read the code with a guide for each stack, write the key flows, then repeat `validate` and `check` until both are clean), and a report to hand back. The agent does the reading; the commands keep it honest.

## Part 7: editing the map

The manifest is a file people write by hand, with comments, blank lines and their own way of quoting. The map can now change it too, and the rule is simple: **only the lines you meant to change are touched**.

### Edit mode

Press **Edit** in the top bar, or **E**. Now you can:

- rename a part, change its kind or describe it, in the inspector;
- add a part (**Add part**, or **N**), draw an arrow by dragging from one part's right edge to another, and delete what is selected with **Delete**;
- move parts around; where you put them is remembered in `systemscope.layout.json`, next to the manifest, and **Tidy up** forgets it;
- add a route or a call the code has but the map lacks, straight from the list of differences;
- turn a call in the Console into a test, with **Save as test**.

Each change is an **edit**, such as "set `nodes.api.label` to *Shop API*", kept in a list rather than written at once. The map shows the manifest with those edits applied, a **draft**, so you see the result straight away. **Undo** (Ctrl+Z) takes back the last one.

### Saving

**Save** (Ctrl+S) first asks the runner what would change, and shows it as a **diff**: each file, the lines that go in red, the lines that come in green. If the edits would leave the manifest with errors, they are listed and saving waits until they are fixed.

```mermaid
flowchart LR
  E[Your edits] --> P[Plan: which file, which lines]
  P --> D[Diff shown to you]
  D --> W[Write safely]
  W --> R[Map reloads]
```

How the runner writes:

1. **It finds the right file.** A manifest can be split with `include:`, so each edit goes to the file that defines what it changes. A new part goes to the file you name, the main one by default.
2. **It changes only those lines.** A changed value is replaced inside its line, keeping the comment after it and its quotes. A new entry goes after the last one, at the same indent and in the same style as its neighbours: on one line where they are on one line, as a block where they are blocks. A removed entry takes its lines with it.
3. **It reads the result back.** The new text must say exactly what the edits describe, or nothing is written. This catches the rare edit that would change something else too, such as a value that other places share through a YAML alias.
4. **It writes safely.** Each file is backed up first (the last 20 are kept in `.systemscope/backups`), the new text goes to a temporary file that is flushed to disk, and only then does it replace the file, in one step. A crash at any moment leaves either the old file or the new one, never half of each.

### When someone else changed the file

You may edit the map while the same file changes in your editor, or while an agent updates it. Every save says which version your edits started from. If the file moved on:

- edits to things nobody else touched are simply applied to the newer version, and both changes are kept;
- if you both changed the same thing, the save stops and says what. **Keep mine** puts your change on top of theirs (with a new diff to check), **Use theirs** drops yours.

## Part 8: following a journey with flows

A health check proves each part is up, and a smoke test that each endpoint answers. Neither proves that a customer can actually buy something. A **flow** does: it is a journey through the system, written as steps.

```yaml
flows:
  checkout:
    label: A customer places an order
    actor: web
    steps:
      - { id: order, call: api.orders.create, auth: shopper, expect: { status: 201 }, extract: { orderId: $.id } }
      - hop: api -> jobs
      - hop: jobs -> worker
      - call: api.orders.get
        auth: shopper
        params: { id: "${steps.order.orderId}" }
        until: { body: { $.status: paid } }
```

There are three kinds of step:

- **A call** is a real request, through the same checks as the Console. It can save values from its answer (`extract`) for the steps after it (`${steps.order.orderId}`), check the answer (`expect`), and wait for something that happens later (`until`): here, it asks again every half second until a background worker has marked the order paid.
- **A hop** says what happens in between, out of sight: the API puts a job on a queue, a worker picks it up. SystemScope cannot watch that from outside, so a hop is *described*, not checked. Live mode, later, will see it happen.
- **A wait** pauses.

Once a step does not pass, the rest are skipped, each saying which step stopped the journey.

### Running and watching a flow

The **Flows** page lists every flow. **Run** runs one, with the same rules as tests: it asks before calls that change data and refuses locked environments. A flow test in the manifest (`{ type: flow, flow: checkout }`) runs it from `systemscope test` and CI as well.

The last run is drawn as a **waterfall**: each step a bar that starts when the step started and lasts as long as it took, waiting included, so a slow queue shows up as a long bar on the step that waited for it. **Replay** plays the run back at its real speed, or 5 or 20 times faster, so you can watch the journey unfold.

**Show on map** draws the journey on the map: the parts it touches stay bright, everything else fades, and each arrow it walks carries the numbers of its steps.

## Part 9: putting the system under load

A latency test asks how fast one endpoint is when nothing else is happening. Real traffic is different: many people at once. A **load test** sends a lot of calls for a while and watches what happens to the timings.

```yaml
tests:
  catalogue-load:
    type: load
    target: api.products.list
    profile: { rps: 50, duration: 15s, rampUp: 3s }
    thresholds: { p95: 150ms, errorRate: 1% }
```

### A rate, or virtual users

There are two ways to make load:

- **A rate** (`rps: 50`) starts 50 calls every second, on a schedule, whether or not the earlier calls have answered. This is how real visitors behave: they do not wait for each other.
- **Virtual users** (`vus: 10`) are ten imaginary users, each making a call, waiting for the answer, then making the next.

A rate is the honest test. Each call's time is measured from when it was *due*, not from when it was sent. So if the service gets slow and the load falls behind, the delay still counts. With virtual users, a slow service quietly slows the load down too, and the timings look better than they are.

### Without slowing the runner down

Thousands of calls a second would get in the way of everything else the runner does: answering the page, streaming events, drawing the map. So the load runs in a **thread of its own**. The runner keeps answering in milliseconds while a load runs. The thread also watches itself: if it falls behind its own schedule, that second is marked, because its numbers say more about the generator than about the service.

Before the thread starts, the call is prepared once, through every check the Console uses:
- placeholders filled in;
- signed in;
- the environment's rules;
- the allowed hosts.

Every connection the thread makes still goes through the same guard against reaching places it should not.

### Where a load may run

A load test is the one test that can hurt a system other people use, so it has rules of its own:

- **On this machine** (`kind: local`), up to 2,000 calls a second, 500 at once, for 10 minutes.
- **Anywhere else**, only when the hosts are on a private network or the environment says `allowLoad: true`. It is asked about every time, and kept to 50 calls a second, 20 at once, for 2 minutes.
- **Production, never.** For production, or for more load than one machine can make, the **Export k6** button writes the test as a script for k6, a tool built for big loads. Secrets stay out of the script; k6 is told them when it runs.

A load never runs as a side effect: not with "every test", not with **Run smoke tests**, only when you pick it.

### Watching it

The **Load** page follows a run second by second, in two charts with one crosshair through both:
- **calls a second**, against the target rate;
- **time per call**, against the limit.

**Stop** ends it early. Afterwards the page shows how it went:
- the calls sent, answered and failed;
- p50, p95 and p99 against their limits;
- any warnings, such as a load over the service's own rate limit.

## Part 10: watching real traffic

Everything so far comes from the manifest and from calls SystemScope makes. **Live mode** shows
what really happens: your own services report each piece of work they do, and the map moves
with it.

### Spans and traces

Most languages have **OpenTelemetry**, a standard way for a service to report its work. Each
piece of work is a **span**: "answered GET /products in 12 ms", "ran a query on Postgres in
4 ms", "put a job on the queue". One request makes several spans, across several services,
linked into one **trace**. A service reports its spans with an **exporter**, a small library you
point at an address.

SystemScope's runner is such an address: `http://127.0.0.1:7357/v1/traces`. Set
`OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:7357` on a service that has OpenTelemetry, and its
spans start arriving.

### From spans to the map

Each span says which service sent it, so it finds its part on the map by name. Then the runner
works out where each call went: to the service whose span answered it, to the database the span
names, to the queue its message went on, or to whatever is at the address it called. A call
between two parts becomes a dot that travels along their arrow, and a part busy with calls
glows.

When the traffic shows something the map does not have, a service with no part, a call with
no arrow, a route with no endpoint, it comes up in the map's tray with the line to add.

### Linking a test to what really happened

When SystemScope runs a flow, each call carries a **trace context**, a header named
`traceparent` that says "this is part of trace T, and its parent is step S". A service with
OpenTelemetry passes it on, so its spans join the flow's trace. The flow's waterfall can then
show, under each step, what each service did for it: the database queries, the job on the
queue, and the worker that charged the card a moment later.

### Kept small, kept safe

Spans stay in memory for 15 minutes and are never written to disk. Of each span, only what
places it on the map is kept: no SQL text, no full addresses with their tokens, no headers or
bodies. The runner takes spans without asking for the session, since exporters have none, but
only spans: it still only answers this machine, and a web page may send spans only if it is one
of the map's own frontends.

`systemscope demo --live` shows all of this with nothing else running: the demo's stand-in
services trace their own work, and make-believe shoppers use the shop.

## Words used in this guide

| word | meaning |
|---|---|
| **REST API** | a set of URLs a program answers with data, usually JSON |
| **Server-Sent Events (SSE)** | a one-way, always-open connection from a server to a browser for live updates |
| **Latency** | how long one request takes, in milliseconds |
| **p50 / p95** | the latency that 50% (or 95%) of requests are faster than; p95 shows the slow cases |
| **Budget** | the latency you expect, for example "p95 under 200 ms" |
| **Drift** | when the code and the map disagree, for example a new endpoint missing from the map |
| **Schema** | a description of what valid data looks like: which keys exist, which are required, what type each value has |
| **Probe** | a small check that a part is up, such as a web request, a Redis `PING` or opening a connection |
| **JUnit report** | an XML file of test results that CI systems know how to display |
| **Diagnostic** | one problem found in the manifest, with a code, a message, a position and often a hint |
| **Layout** | working out where each box and frame goes on the map |
| **Web Worker** | a background thread in the browser, used for heavy work so the page stays responsive |
| **Token** | a long random value that proves who you are, used once to sign the browser in |
| **Placeholder** | text like `${env:API_TOKEN}` that says where a value comes from, filled in only when needed |
| **Detector** | the part of the scanner that knows how one framework declares its routes |
| **Syntax tree** | code parsed into its structure (calls, arguments, imports), as a compiler sees it |
| **Confirmed / inferred** | read in the code, or guessed from it; guesses wait for a person to check them |
| **Baseline** | a saved list of known differences, so that only new ones fail the check |
| **Load test** | many calls for a while, to see how a system holds up when it is busy |
| **Throughput** | how many calls are answered each second |
| **Virtual user** | an imaginary user in a load test, making one call after another |
| **Ramp-up** | growing the load gradually at the start instead of all at once |
| **Thread** | a separate line of work inside a program, so heavy work does not hold up the rest |
| **k6** | an open-source tool for running large load tests from a script |
| **OpenTelemetry** | a standard way for services to report the work they do |
| **Span** | one piece of work a service reports: a request answered, a query run, a message sent |
| **Trace** | the spans of one request, across every service it touched |
| **Exporter** | the library that sends a service's spans somewhere, such as the runner |
| **Trace context** | a header (`traceparent`) that tells the next service which trace a call belongs to |
| **Edit** | one change to the manifest, such as setting a part's label, kept in a list until it is saved |
| **Draft** | the manifest with the unsaved edits applied: what the map shows while you edit |
| **Diff** | the lines of a file before and after a change, side by side |
| **Atomic write** | replacing a file in one step, so it is never seen half-written |
| **Flow** | a journey through the system, written as steps: calls, hops and waits |
| **Hop** | a step that happens out of sight, such as a job going through a queue; described, not called |
| **Waterfall** | a chart of a run where each step is a bar from when it started for as long as it took |
| **Redacted** | hidden: replaced with `[redacted]` so a secret never shows |
| **TOTP** | a one-time code that changes every 30 seconds, like the ones authenticator apps show |
