# Contributing to SystemScope

Thanks for helping. This guide covers the setup, the everyday commands and how changes get merged.

## Prerequisites

- **Node.js 22.19 or newer** (24 recommended; see `.nvmrc`).
- **pnpm 9** (`corepack enable` picks the version from `package.json`).
- Git.

## Setup

```bash
git clone https://github.com/BhuwanJoshi-01/systemscope.git
cd systemscope
pnpm install
```

## Everyday commands

| command | what it does |
|---|---|
| `pnpm ss <args>` | runs the CLI straight from the TypeScript sources (no build step) |
| `pnpm check` | Biome lint + format check, then TypeScript type checking |
| `pnpm fix` | applies Biome's safe fixes and formatting |
| `pnpm test` | runs the Vitest suite |
| `pnpm build` | builds every package, one at a time: the web UI, then the CLI with the UI, demo and skill beside it |
| `pnpm pack:check` | after a build: packs the CLI as npm would publish it, installs the tarball in an empty folder and runs it there |
| `pnpm --filter @systemscope/web dev` | starts the web UI in development mode (it shows the demo until a runner answers) |
| `pnpm e2e` | builds the UI and runs the browser tests against `systemscope demo` and a generated 500-node system |
| `pnpm e2e perf` | only the performance test; it prints how long each step took ([map performance](docs/dev/performance.md)) |

Run `pnpm fix && pnpm check && pnpm test` before you open a pull request. CI runs the same steps, then `pnpm build` and `pnpm pack:check`, on Node 22.19 (the oldest the package supports) and Node 24.

## Repository layout

| path | what lives there |
|---|---|
| `packages/spec` | the manifest schema, types and pure helpers. Runs in the browser **and** in Node, so it must never import Node built-ins |
| `packages/systemscope` | the published package: CLI, local runner, test engine, scanner |
| `apps/web` | the React UI served by the runner |
| `skills/systemscope` | the agent skill that sets SystemScope up in other repositories |
| `docs` | user documentation; `docs/dev` holds notes for contributors ([React Flow 13](docs/dev/react-flow-13.md), [map performance](docs/dev/performance.md)) |
| `workspaces` | **git-ignored**: put configs for your own private projects here |

## Pull requests

- **Keep them small:** one feature, fix or doc page per pull request is easier to review and to revert.
- **Use conventional commit messages** (`feat(spec): …`, `fix(runner): …`, `docs: …`, `test: …`, `chore: …`, `ci: …`).
- **Add or update tests** for every behaviour change.
- **Merges:** `main` is protected. A pull request merges with a merge commit once the `ci-ok` check is green.
- **Private data:** never commit real secrets, real hostnames of private systems or private project details. Use `workspaces/` for anything private; it is ignored by git.

## Testing probes against real databases

`packages/systemscope/test/probes-real.test.ts` signs in to real servers. It runs only when you give it addresses, so CI skips it. Start **one server at a time**, with a throwaway password, on a port of its own, then pass its URL:

```bash
PW=$(openssl rand -hex 12)
docker run -d --rm --name ss-probe-pg -e POSTGRES_USER=shop -e POSTGRES_DB=shop \
  -e POSTGRES_PASSWORD="$PW" -p 127.0.0.1:55432:5432 postgres:17-alpine
SS_TEST_POSTGRES_URL="postgres://shop:$PW@127.0.0.1:55432/shop" \
  pnpm exec vitest run packages/systemscope/test/probes-real.test.ts
docker stop ss-probe-pg
```

The other variables are `SS_TEST_MYSQL_URL` (`mysql:8.4`), `SS_TEST_MARIADB_URL` (`mariadb:11.8`), `SS_TEST_REDIS_URL` (`redis:7-alpine redis-server --requirepass …`) and `SS_TEST_VALKEY_URL` (`valkey/valkey:9.1 valkey-server --requirepass …`).

## Low-memory machines

The test runner uses at most two worker processes, and builds run one package at a time. Avoid running a browser test suite, a build and a local database at the same moment on a machine with less than 8 GB of free memory.

## Reporting bugs and ideas

Open an issue with the bug report or feature request template. For security problems, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

By contributing, you agree that your contributions are licensed under the [Apache License 2.0](LICENSE), as described in section 5 of the license.
