# systemscope

**See your software architecture. Then test it, from the same map.**

SystemScope draws a live map of any project: frontends, APIs, workers, databases, caches, queues
and the outside services they call, with every endpoint, the protocol on every arrow, the tech
stack, and how fast each part is against the budget you set. From the same map you can call any
endpoint, check any datastore, and run smoke, contract, latency, flow and load tests.

The architecture lives in one `systemscope.yaml` file, for any language or framework. An AI
agent skill that ships with the package can write it for an existing repository.

## Try it

Node.js 22.19 or newer.

```bash
npx systemscope demo           # the map of a made-up shop, with stand-in services to call
npx systemscope demo --live    # ... with shoppers using it: watch calls move along the arrows
```

## Map your own project

```bash
systemscope init --scan        # a starter systemscope.yaml, from what the code shows
systemscope serve              # open the map: it updates every time you save the file
systemscope validate           # every problem with its file:line and a hint
systemscope trust              # see what the map may reach, then let it make calls
systemscope test               # run its tests: exit 0 when all pass, 1 when one fails
systemscope check              # does the map still match the code? no calls, safe in CI
systemscope skill install      # give your AI agent the skill that maps a repository
```

`test` writes JUnit (`--junit`) and JSON (`--json`), and both `test` and `check` can annotate
pull requests (`--format github`). `export k6` turns load tests into a k6 script for bigger runs,
and `export mermaid` draws the map as a Mermaid chart that GitHub shows in a README.

## Live mode

Point your services' OpenTelemetry exporters at the runner and the map shows real traffic as it
happens, with each flow step's real spans in its waterfall:

```bash
OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:7357
OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

## Safe by default

The runner listens on 127.0.0.1 only, and the page needs the link it prints to talk to it. A map
makes no calls until you trust it, secrets stay in the runner, production is locked and
read-only, and away from your own machine anything that changes data asks first. See the
[security model](https://github.com/BhuwanJoshi-01/systemscope/blob/main/docs/security.md).

## Documentation

- [How it works](https://github.com/BhuwanJoshi-01/systemscope/blob/main/docs/how-it-works.md),
  in plain language
- [The manifest](https://github.com/BhuwanJoshi-01/systemscope/blob/main/docs/manifest.md)
- [Testing](https://github.com/BhuwanJoshi-01/systemscope/blob/main/docs/testing.md)
- [Drift and CI](https://github.com/BhuwanJoshi-01/systemscope/blob/main/docs/drift-and-ci.md)
- [Live mode](https://github.com/BhuwanJoshi-01/systemscope/blob/main/docs/live-mode.md)

## License

Apache-2.0. The web UI bundles third-party components; each one is listed with its license in
`dist/web/THIRD-PARTY-LICENSES.md`.
