# SystemScope commands

Install SystemScope once it is published with `npm install -g systemscope`. Until then, run it from a clone of the repository with `pnpm ss <command>`.

Every command takes the manifest file or the project folder as its argument, or `--manifest` for `test`; the current folder is the default.

| command | what it does | exit codes |
|---|---|---|
| `scan [path] [--json] [--out file]` | Reads the code: modules, languages, tech with packages and versions, runtimes, routes. Deterministic: the same files give the same bytes. | 0, 2 when the path is not a folder |
| `init [dir] [--scan] [--out path] [--name] [--force]` | Writes `systemscope.yaml`. With `--scan`, from a scan of the code; otherwise a commented template. With `--out`, writes it to that file or folder instead, with `project.root` pointing back at the code, and leaves the code's folder alone. | 0, 2 when the file exists (use `--force`) |
| `validate [path] [--json] [--format github] [--strict]` | Checks the manifest. Every problem has a code, a `file:line:col` and a hint. | 0 valid, 1 warnings with `--strict`, 2 errors |
| `check [path] [--json] [--format github\|markdown] [--strict] [--update-baseline]` | Validates, scans, and compares the map with the code. No calls, no secrets: safe in CI and on pull requests from forks. | 0 matches, 1 drift, 2 invalid manifest |
| `serve [path] [--port] [--no-open] [--otlp-listen host:port]` | Opens the live map in the browser, on 127.0.0.1 only. It takes OpenTelemetry spans at `/v1/traces`; `--otlp-listen` adds an address that takes spans only, for services in containers. | runs until stopped |
| `trust [path] [--yes] [--revoke]` | Shows what the workspace may reach (addresses, files, environment variables) and trusts it, so calls and tests may run. Trust lives in the user's settings, never in the repository. | 0, 4 when not trusted |
| `test [ids…] [--env] [--tag] [--type] [--smoke] [--json] [--junit file] [--format github] [--trust] [--yes] [--allow-env env]` | Runs tests against an environment, with the same guards as the map. Load tests run only when picked by id, `--type load` or a tag. | 0 passed, 1 failed, 2 bad manifest or option, 4 a guard said no |
| `export k6 [ids…] [--env] [--out file]` | Writes load tests as a k6 script: every load test by default. Reads no secret and calls nothing; the script takes secrets as `-e NAME=…` when the user runs it. | 0, 2 for an unknown or non-load test |
| `export mermaid [--out file] [--markdown] [--no-tech] [--direction TB]` | Writes the map as a Mermaid flowchart, which GitHub and most docs sites draw: parts in their groups, the protocol on every arrow. `--markdown` wraps it in a fenced block for a README. Calls nothing. | 0, 2 |
| `export static --out folder [--with-addresses] [--with-issues]` | Writes the whole map as a folder any web host can serve, such as GitHub Pages: read-only, it calls nothing. Leaves out environment addresses and issues unless asked, and never keeps auth profiles, variables or connections. Writes only into a new or empty folder, or over an earlier export. | 0, 2 for a broken manifest or a folder holding other files |
| `demo [--live]` | Opens the map of a made-up shop, with stand-in services, to look around. With `--live`, shoppers use it, so the map moves with live traffic. | runs until stopped |
| `schema [--out file]` | Prints the manifest JSON Schema, for editors without network access. | 0 |

## Reading `scan --json`

```jsonc
{
  "modules": [{ "path": "api", "files": ["package.json"], "name": "@shop/api" }],
  "languages": [{ "id": "typescript", "lines": 12345, "share": 0.91 }],
  "tech": [{ "id": "postgresql", "packages": [{ "name": "pg", "versions": ["8.13.0"] }], "where": ["api/package.json"] }],
  "runtimes": [{ "id": "node", "versions": ["20"], "where": ["api/.nvmrc"] }],
  "routes": [{ "method": "GET", "path": "/users/{id}", "canonical": "/users/{}", "framework": "express",
               "evidence": "api/src/users.ts:12", "confidence": "confirmed" }],
  "services": [{ "name": "db", "evidence": "docker-compose.yml:33", "image": "postgres:16-alpine", "tech": "postgresql",
                 "ports": [{ "host": 5432, "container": 5432 }], "dependsOn": [], "talksTo": [], "env": ["POSTGRES_PASSWORD"] }],
  "workloads": [{ "name": "api", "kind": "Deployment", "evidence": "k8s/api.yaml:1", "namespace": "shop",
                  "images": ["ghcr.io/acme/shop-api:1.4.0"], "services": ["api"], "talksTo": ["cache", "db"],
                  "env": ["DATABASE_URL"], "routes": ["shop.example.com/api"] }]
}
```

- A **package version is the package's**, not the system's: `pg 8.13.0` is the client library, not PostgreSQL.
- A route is **inferred** when the scan could not follow every mount, for example a prefix read from configuration. Its `note` says why.
- `services` lists what Docker Compose files run, override files folded in: each service's `image` and the catalog `tech` it is, the folder it is `build` from, the `ports` it publishes on this machine, what it `dependsOn`, the other services its environment names as hosts (`talksTo`), and its variables' names (`env`; their values are never read out). Use them for nodes, local addresses and arrows, as `references/discovery-infra.md` says.
- `workloads` lists what Kubernetes manifests run (Deployments, StatefulSets, DaemonSets, Jobs and CronJobs): their `images` and the `tech` they are, the `services` whose selector matches them, the other Services their environment names (`talksTo`), their variables' names, and the `host/path` `routes` Ingresses send them. Helm templates are not read: render them first (`helm template`) if they hold the map. `routes` give a deployed environment's addresses.
- `calls` lists the calls the code makes to APIs: `fetch`, axios and its instances, ky, ofetch, SWR, `WebSocket`, `EventSource`, and the project's own wrappers around them, followed across files (`getJson('/api/me')`). Each has a `method`, a `path` with `{name}` where a value goes, a `client`, a `protocol`, and a `base` when the URL starts with a host or a value such as `${import.meta.env.VITE_API_URL}`. Match calls to routes by `canonical` to draw the arrows between parts.

## Reading `check --json`

Each item has `kind`, `severity` (`error`, `warning` or `info`), a stable `fingerprint`, a `message`, `at` (the code line for things missing from the map, the manifest line otherwise) and, for things missing from the map, a `suggestion` with `under` (where in the manifest) and `yaml` (the line to add).

Only **confirmed** facts fail. Inferred ones are warnings, which fail only with `--strict`.

A route mounted at a prefix the scan cannot read (one set from the environment, for example) carries `unreadablePrefix` in `scan --json`. `check` reads that prefix from the map, so write the endpoints with their real, full paths.

To adopt the check in an existing repository: `check --update-baseline` saves today's drift to `systemscope.baseline.json`, and from then on only new drift fails. To leave something out for good, list its fingerprint or a glob of code paths under `drift.ignore`.

## Running tests

`test` needs a trusted workspace. On a developer machine, ask the user to run `systemscope trust`; in CI, `--trust` trusts it for one run without saving anything. Calls that change data need `--yes`, locked environments need `--allow-env <env>`. Ask before using either.
