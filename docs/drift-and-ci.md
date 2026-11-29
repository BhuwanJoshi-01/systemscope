# Keeping the map honest: drift and CI

A map is only useful while it is true. `systemscope check` compares `systemscope.yaml` with the code and reports where they disagree: **drift**. It makes no network calls and reads no secrets, so it is safe to run on every pull request, including pull requests from forks.

```bash
systemscope check                    # in the folder of systemscope.yaml
systemscope check --format github    # annotations on the pull request
```

```
✖ GET /users/{id} is in api's code but not on the map.  api/src/users.ts:4
    add under nodes.api.endpoints in systemscope.yaml:
      users.get: { method: GET, path: "/users/{id}", evidence: "api/src/users.ts:4", confidence: confirmed }
✖ POST /orders is on the map but not in api's code.  systemscope.yaml:11:7

✖ 2 errors: 1 part and 3 routes compared.
```

## What is compared

`check` first validates the manifest, then scans the project's code (see `systemscope scan`), then compares:

- **Routes.** Each route the scanner finds belongs to the node whose `code:` folder holds its file. Routes missing from the map, and endpoints missing from the code, are drift.
- **Arrows.** The scan also lists the calls the code makes (`fetch`, axios, WebSocket, and the project's own wrappers around them). A call that one part makes to another part's routes, or to a host an outside service lists under `hosts`, needs an arrow in the map: `uses: [{ to: api }]`. The path must fit the route segment by segment: a value such as `1` fits a parameter such as `{id}`. When the routes of several parts fit a call equally well, the part its base names wins, so ``${env.searchUrl}/query`` goes to `search`; that is a guess, so a missing arrow is only a warning. A call whose base names none of them, or that could be a call to its own part, draws no arrow. A part whose framework no detector reads answers the endpoints the map gives it.
- **Compose services and Kubernetes workloads.** Each service a Docker Compose file runs, and each workload a Kubernetes manifest runs, needs a node: one with its name or label, the folder it is built from as its `code:`, or the tech its image is (`postgres:16` is `postgresql`). A datastore, queue or gateway, or a service built here, that has none is a warning, with the node to add. Any other image, often a tool such as an admin page, is only a note.
- **Code folders.** A node's `code:` folder must exist.
- **Evidence.** `evidence:` that points at a file which is gone is stale.

A part is compared only when the scanner can read it: it needs a `code:` folder, and its framework needs a route detector. Today that means Express, Fastify, Hono, Koa, NestJS, and the API routes of Next.js, SvelteKit and Nuxt for JavaScript and TypeScript, FastAPI, Flask and Django (with REST framework routers) for Python, net/http, gin, echo, fiber, chi and gorilla/mux for Go, Spring, JAX-RS (Quarkus, Jersey, RESTEasy) and Micronaut for Java and Kotlin, Ktor for Kotlin, Rails, Laravel, Phoenix for Elixir, ASP.NET Core, and axum and actix-web for Rust; more are coming. Other parts get a note saying why they were not checked, and never fail.

## What fails

| finding | when it is an error | otherwise |
|---|---|---|
| in the code, not on the map | the route was found with every mount followed | a warning |
| on the map, not in the code | the endpoint is written by hand or `confidence: confirmed` | a warning, for `confidence: inferred` |
| a call with no arrow on the map | the call and the route it matches were both read in full | a warning |
| a missing `code:` folder | always | |
| stale evidence | | a warning |
| a part that cannot be checked | | a note |

### Prefixes the scan cannot read

Some prefixes are only known when the program runs: `app.use(process.env.API_PREFIX, router)`, `include_router(router, prefix=os.environ["PREFIX"])`. The scan still finds the routes below them, marks them inferred, and records where the prefix is set. `check` then reads that prefix from the map: of the endpoints the rest of the code does not explain, it takes the prefix that fits the most of those routes. A map that writes `/api/v1/users` passes, and a route missing from the map is suggested with `/api/v1` in front.

When the map gives no such prefix, an endpoint missing from the code is only a warning, and the message says why: it may be one of the routes under that prefix.

`check` exits with **0** when nothing fails, **1** for drift (warnings too with `--strict`), and **2** when the manifest itself has errors.

## Adopting it in an existing repository

A big repository may start with a lot of drift. Record what is known today, and fail only on what is new:

```bash
systemscope check --update-baseline   # writes systemscope.baseline.json
git add systemscope.baseline.json
```

From then on, drift in the baseline is counted, not reported. Fix it at your own pace; each item has a stable **fingerprint** that does not change when code moves around.

To leave something out for good, list it under `drift.ignore` as a fingerprint or a glob of code paths:

```yaml
drift:
  ignore:
    - "tools/**"          # internal tools are not part of the map
    - "3f9a1c0d2b7e"      # a fingerprint from check --json
  baseline: ci/systemscope.baseline.json   # optional: where the baseline lives
```

## On the map

`systemscope serve` runs the same comparison when the map opens. When the map and the code differ, a chip at the top right of the map counts the differences, such as **4 differences from the code**, and opens a tray that lists them in the order you would fix them:

- **Routes not on the map** and **Calls not on the map**, each with the file and line where the scan found it;
- **Endpoints not in the code**, with their line in the manifest;
- **Moved or deleted code**: `code:` folders and evidence that point at nothing.

Clicking a line selects its part on the map. **Add** puts a route or a call on the map as an unsaved change (**Add all** does a whole section), to review in the diff and save like any other edit. **Copy** copies the line instead, and the tray says where it goes. Like `check`, the tray leaves out what `drift.ignore` and the baseline cover. The code is not watched: the tray compares again when the manifest changes, when you come back to the map after half a minute or more, and when you press **Scan again**.

## Output formats

| format | for |
|---|---|
| `text` (default) | people |
| `--format github` | GitHub Actions annotations, on the code line for routes missing from the map and on the manifest line for everything else |
| `--format markdown` | a pull request comment: a table, and the YAML to add |
| `--json` | other tools: every item with its fingerprint, position and suggestion |

## In GitHub Actions

```yaml
name: map
on: [pull_request]
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - run: npx systemscope check --format github
```

Until the first npm release, run it from a clone of SystemScope with `pnpm ss check <path>`.
