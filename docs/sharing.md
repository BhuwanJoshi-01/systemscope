# Sharing the map

Two ways to show a map to people who do not run SystemScope:

- **A Mermaid chart** in a README or a docs page, which GitHub and most documentation sites draw. It shows the parts, their groups and the arrows between them.
- **The whole map, as a website.** `systemscope export static` writes a folder any web host can serve. People can move around the map, open every part and endpoint, follow the flows and read the stack, with nothing to install.

Neither calls anything or reads a secret.

## A Mermaid chart

```sh
systemscope export mermaid --markdown --out docs/map.md
```

This writes a fenced `mermaid` block, ready to paste into Markdown. Without `--out`, the chart is printed. `--direction TB` draws it top to bottom, and `--no-tech` leaves out each part's tech.

## The whole map, as a website

```sh
systemscope export static --out site
```

The `site` folder then holds the map, with the web UI it needs. Put it on any web host, at any path: GitHub Pages, a bucket, or a folder of your docs site. Pages live after the `#` in the address, such as `.../site/#/endpoints`, so reloads and shared links work on hosts that know nothing of SystemScope.

The map is read-only. A banner says it is a snapshot, and what it left out. Nothing can be called, run or edited, and the page asks its host only for its own files.

Browsers do not run it from a `file://` address. To look at it on your own machine, serve the folder, for example with `python3 -m http.server -d site`.

### What it keeps

The export keeps what draws the map. It picks those parts from a list, so a field added to manifests later stays out until it is chosen.

| | |
|---|---|
| **Kept** | the parts, their endpoints with their examples, the arrows and frames, the flows and tests, each environment's kind and rules, and where you placed the parts |
| **Kept only when asked** | each environment's addresses (`urls` and `hosts`) with `--with-addresses`, and the known issues with `--with-issues` |
| **Never kept** | the project folder, includes, variables, auth profiles, redaction, live and drift settings, and each environment's connections, dotenv files, variables, auth and TLS files |

No secret value is ever in it: the export resolves nothing. Placeholders such as `${env:SHOP_TOKEN}` stay as written in endpoint examples and flows. They name a variable, never hold its value. Stored runs, timings and anything else under `.systemscope/` stay on your machine.

### Exporting again

Export into the same folder again to update it. The earlier export's files are replaced and its old assets removed. Files of your own, such as a `CNAME`, are kept. A folder that holds anything else is refused, so an export never overwrites someone's files.

### On GitHub Pages

```yaml
name: map
on:
  push:
    branches: [main]
permissions:
  contents: read
  pages: write
  id-token: write
concurrency: { group: pages, cancel-in-progress: true }
jobs:
  publish:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deploy.outputs.page_url }}
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with: { node-version: 24 }
      - run: npx systemscope export static --out site
      - uses: actions/upload-pages-artifact@v5
        with: { path: site }
      - id: deploy
        uses: actions/deploy-pages@v5
```

In the repository's settings, under Pages, choose GitHub Actions as the source. Until the first npm release, run the export from a clone of SystemScope with `pnpm ss export static -m <path> --out site`.

GitHub Pages sites are public on the internet even when the repository is private, unless your organization's plan limits who can see them. Publish only a map you would show anyone. That is why addresses and issues stay out unless you ask for them.
