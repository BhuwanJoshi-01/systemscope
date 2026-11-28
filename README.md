# SystemScope

[![ci](https://github.com/BhuwanJoshi-01/systemscope/actions/workflows/ci.yml/badge.svg)](https://github.com/BhuwanJoshi-01/systemscope/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**See your software architecture. Then test it, from the same map.**

SystemScope draws a live, n8n-style map of any project: frontends, APIs, workers, databases, caches, queues and the external services they call. It shows every endpoint, how data flows between the parts, which technologies they use, and how fast each part is compared with what you expect. You can send a request, ping a datastore or run smoke, flow, latency and load tests from any node on the map.

You describe the architecture in one `systemscope.yaml` file. It works with any language or framework. An AI agent skill can write that file for an existing repo.

> **Status: early development.** The pieces below are being built in the open, one pull request at a time. Nothing is released yet.

## What it will do

- **Map**: services, endpoints, data stores, queues and external APIs on one canvas, with the protocol on every arrow (HTTP, SQL, Redis, queues, WebSockets…).
- **Stack view**: languages, frameworks, runtimes and versions, with a card per technology.
- **Speed vs expectations**: p50/p95/p99 latency for every endpoint and hop, compared with the budget you set.
- **Test from any node**: a built-in request console, health checks, smoke tests, response-schema checks, multi-step flow tests with a timing waterfall, and load tests (with k6 export for heavy runs).
- **Stays accurate**: `systemscope check` finds endpoints and services that exist in code but not on the map (and the reverse), so CI can keep the map honest.
- **Live mode** (opt-in): send OpenTelemetry traces and watch real requests travel across the map.
- **Agent setup**: an agent skill scans your repo, reads the code and writes the manifest for you, citing the `file:line` of every fact.

## Try it today

The manifest format and the validator already work. Until the first npm release, run SystemScope from source (Node.js 22.19 or newer and pnpm 9):

```bash
git clone https://github.com/BhuwanJoshi-01/systemscope.git
cd systemscope
pnpm install

pnpm ss validate examples/demo-shop   # check the demo manifest
pnpm ss init ../my-project            # write a starter systemscope.yaml for your project
pnpm ss validate ../my-project        # check it: every problem comes with file:line and a hint
pnpm ss schema --out ../my-project/systemscope.schema.json   # offline editor autocomplete
```

`validate` exits with 0 when the manifest is valid and 2 when it has errors, so you can use it in CI today. `--format github` turns problems into pull request annotations.

Reference: [manifest](docs/manifest.md) · [diagnostic codes](docs/diagnostics.md) · [demo manifest](examples/demo-shop/systemscope.yaml)

## How it works

A small local runner reads your manifest, calls your services and streams results to a React UI in your browser. Secrets stay in the runner and never reach the page. Read the plain-language guide: [docs/how-it-works.md](docs/how-it-works.md).

## Roadmap

| milestone | what lands |
|---|---|
| M1 "see it" | manifest schema + validation, the map, inspector, endpoint and stack views |
| M2 "call it" | request console from any node, secrets, safety guards, workspace trust |
| M3 "test it" | health, smoke, contract and latency tests; the map turns green or red |
| M4 "map my repo" | the scanner, the drift check and the agent skill |
| M5 "edit it" | edit the map in the browser and save it back to YAML |
| M6 "flows" | multi-step flow tests with a waterfall and replay |
| M7 "load" | load tests and k6 export |
| M8 "live" | OpenTelemetry live mode |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). Copyright 2026 Bhuwan Joshi. See [NOTICE](NOTICE).
