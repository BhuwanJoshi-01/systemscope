# How SystemScope works

This guide explains SystemScope in plain words: what each part does, how the parts talk to each other, and why it is built this way. It grows as new parts are finished.

## The big picture

SystemScope has three parts:

1. **The manifest**: a file called `systemscope.yaml` that describes your system.
2. **The runner**: a small program that runs on your computer. It reads the manifest and does the work: calling your APIs, running tests and timing everything.
3. **The web UI**: a React website that the runner opens in your browser. It draws the map and shows the results.

```mermaid
flowchart LR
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
| `${file:secrets.json#/token}` | one value of a file inside the project |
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
| **Redacted** | hidden: replaced with `[redacted]` so a secret never shows |
| **TOTP** | a one-time code that changes every 30 seconds, like the ones authenticator apps show |
