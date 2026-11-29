# SystemScope

[![ci](https://github.com/BhuwanJoshi-01/systemscope/actions/workflows/ci.yml/badge.svg)](https://github.com/BhuwanJoshi-01/systemscope/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**See your software architecture. Then test it, from the same map.**

SystemScope draws a live, n8n-style map of any project: frontends, APIs, workers, databases, caches, queues and the external services they call. It shows every endpoint, how data flows between the parts, which technologies they use, and how fast each part is compared with what you expect. You can send a request, ping a datastore or run smoke, flow, latency and load tests from any node on the map.

You describe the architecture in one `systemscope.yaml` file. It works with any language or framework. An AI agent skill can write that file for an existing repo.

![The demo shop's map: clients, core services, data stores and outside partners in their groups, each part green with its p95 after a smoke run, live calls moving along the arrows, and the Shop API open in the inspector with its tech, budget and measured speed](docs/images/map.png)

> **Status: 0.1.0, the first release.** Everything below works today. It is not on npm yet: run it from source, as shown below. What changed is in the [changelog](CHANGELOG.md).

## What it does

- **Map**: services, endpoints, data stores, queues and external APIs on one canvas, with the protocol on every arrow (HTTP, SQL, Redis, queues, WebSockets…).
- **Stack view**: languages, frameworks, runtimes and versions, with a card per technology.
- **Speed vs expectations**: p50/p95/p99 latency for every endpoint and hop, compared with the budget you set.
- **Test from any node**: a built-in request console, health checks, smoke tests, response-schema checks, multi-step flow tests with a timing waterfall, and load tests (with k6 export for heavy runs).
- **Stays accurate**: `systemscope check` finds endpoints and services that exist in code but not on the map (and the reverse), so CI can keep the map honest.
- **Live mode** (opt-in): send OpenTelemetry traces and watch real requests travel across the map.
- **Agent setup**: an agent skill scans your repo, reads the code and writes the manifest for you, citing the `file:line` of every fact.

## Try it today

The manifest format, the validator and the live map work today. Until it is on npm, run SystemScope from source (Node.js 22.19 or newer and pnpm 9):

```bash
git clone https://github.com/BhuwanJoshi-01/systemscope.git
cd systemscope
pnpm install
pnpm --filter @systemscope/web build  # build the web UI once

pnpm ss demo                          # open the map of a made-up system to look around
pnpm ss demo --live                   # ... with shoppers using it: watch the map move
pnpm ss init ../my-project --scan     # write a starter systemscope.yaml from your code
pnpm ss init ../their-project --scan --out ../maps/their-project   # or keep the map outside the code
pnpm ss serve ../my-project           # open your map: it updates every time you save the file
pnpm ss validate ../my-project        # check it: every problem comes with file:line and a hint
pnpm ss trust ../my-project           # review what it may reach, then let it make calls
pnpm ss test -m ../my-project         # run its tests: exit 0 when all pass, 1 when one fails
pnpm ss export k6 -m ../my-project    # its load tests as a k6 script, for bigger loads
pnpm ss export mermaid -m ../my-project --markdown   # the map as a Mermaid chart, for a README
pnpm ss export static -m ../my-project --out site    # the whole map as a website, for any web host
pnpm ss scan ../my-project            # what the code is made of: languages, tech, routes
pnpm ss check ../my-project           # does the map still match the code? safe in CI
pnpm ss skill install                 # give your AI agent the skill that maps a repository
pnpm ss schema --out ../my-project/systemscope.schema.json   # offline editor autocomplete
```

`validate` exits with 0 when the manifest is valid and 2 when it has errors, so you can use it in CI today. `test` runs health, smoke, contract, latency, flow and load tests, with `--junit` reports for CI. For both, `--format github` turns problems into pull request annotations.

In the map, press **Run smoke tests** and watch each part turn green with its speed against its budget, or open **Console** to call any endpoint: the demo comes with stand-in services and a fresh sign-in for every run. Open **Flows** to run a journey through the system step by step and watch its waterfall, replay it, or see it on the map. Open **Load** to put an endpoint under load and watch each second as it happens, within limits that keep shared systems safe, or export the test to k6. Point your services' OpenTelemetry exporters at the runner and the map shows real traffic as it happens, with each flow step's real spans in its waterfall. Press **E** to edit the map itself: rename and add parts, draw arrows, move things around; **Save** shows the diff of your YAML before writing it, and only the lines you changed are touched. On your own project, a chip at the top right of the map lists where the map and the code differ, and adds what is missing.

![A checkout flow run: seven steps with their timings, and under each call what the services did for it, from the API's database insert to the worker charging the card after the queue](docs/images/flow.png)

Reference: [manifest](docs/manifest.md) · [testing](docs/testing.md) · [live mode](docs/live-mode.md) · [drift and CI](docs/drift-and-ci.md) · [sharing the map](docs/sharing.md) · [diagnostic codes](docs/diagnostics.md) · [security model](docs/security.md) · [demo manifest](examples/demo-shop/systemscope.yaml)

## How it works

A small local runner reads your manifest, calls your services and streams results to a React UI in your browser. Secrets stay in the runner and never reach the page. Read the plain-language guide: [docs/how-it-works.md](docs/how-it-works.md).

## Roadmap

| milestone | what lands | status |
|---|---|---|
| M1 "see it" | manifest schema + validation, the map, inspector, endpoint, stack and issue views, search, demo | done |
| M2 "call it" | the Console, secrets, sign-in profiles, safety guards, workspace trust, stored runs | done |
| M3 "test it" | health, smoke, contract and latency tests; the map turns green or red, with each part's speed against its budget | done |
| M4 "map my repo" | the scanner, the drift check and the agent skill | done: routes for 26 frameworks across JavaScript, TypeScript, Python, Go, Java, Kotlin, Ruby, PHP, C# and Rust |
| M5 "edit it" | edit the map in the browser and save it back to YAML | done: edits keep every other byte of the file, with a diff before saving, safe writes and conflict handling |
| M6 "flows" | multi-step flow tests with a waterfall and replay | done: flows run from the page, the CLI and CI, wait for results that come later, and show on the map step by step |
| M7 "load" | load tests and k6 export | done: loads at a rate or with virtual users, in a thread of their own, live second by second, capped by environment, never in production, and exported to k6 for bigger runs |
| M8 "live" | OpenTelemetry live mode | done: spans over OTLP (protobuf, JSON, gzip) move along the map's arrows, flow steps show their real spans, and what traffic shows the map lacks is one click from the map |

## Changes

What each release brings is in [CHANGELOG.md](CHANGELOG.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). Copyright 2026 Bhuwan Joshi. See [NOTICE](NOTICE).
