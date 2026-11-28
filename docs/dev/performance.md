# Map performance

The map has to stay usable for big systems, not just the twelve-node demo. This page explains what
we measure, the numbers we see, and the choices that keep them there.

## The budget

For a system with **500 nodes and 900 connections**:

- the first card is on screen in about **1.5 s** from opening the page;
- panning stays smooth: 95% of frames take no longer than **33 ms**.

What we measured:

| machine | first card | layout | pan frames (p95) |
|---|---|---|---|
| GitHub Actions runner (Ubuntu, 4 vCPU) | 584 ms | 355 ms | 17 ms |
| a busy 4-core laptop with little free memory | 1.3 to 1.7 s | 0.8 to 1.2 s | 33 ms |

## How to measure

```sh
pnpm e2e perf
```

This builds the UI, generates `e2e/.generated/large/systemscope.yaml` (500 nodes in 12 domain
groups, 900 connections, always the same for the same seed), serves it on port 7392 and opens it
in Chromium. The test prints a line like this:

```
first node drawn 1331 ms ({"domContentLoaded":217,"workspace":324,"elkWorker":230,
  "layoutStart":372,"layout":814}); 10 nodes in the DOM; pan frames p95 33 ms, worst 33 ms
```

- `workspace`: when the manifest arrived from the runner.
- `elkWorker`: when the layout worker's script arrived.
- `layout`: how long the layout took (a `performance.measure` named `systemscope:layout`, also
  visible in the browser's profiler).
- `nodes in the DOM`: how many nodes React Flow actually drew.

The connections in the generated system are random, so almost every one crosses between groups.
That is harder than most real systems, where each domain mostly talks to its own stores. CI checks
looser bounds (5 s and 100 ms), because shared machines vary; they still catch real regressions.

## What keeps it fast

**Each group is laid out on its own.** ELK lays out each group with only the connections inside
it, and the level above sees each group as one box. Connections between groups are "lifted" into
one edge per pair of groups (see `liftEdges` in `apps/web/src/map/layout.ts`). One layout of the
whole hierarchy took 48 s for this system and spread it over a canvas 28,000 px wide; this takes
under a second.

**Large maps use lighter layout settings.** Above 150 nodes, the layout does one
crossing-reduction pass, ignores YAML order and uses simple node placement. That is about 40%
faster and the canvas about four times shorter. Small maps keep the careful defaults.

**The layout worker starts early.** `warmUpLayout()` runs a small layout while the page loads and
fetches the manifest, so the worker script, ELK's runtime and its hot code paths are ready before
the real layout starts. In an A/B test over four rounds this cut the first draw by about 100 ms
on average; a one-node warm-up made no difference.

**React Flow never has to measure a node before drawing.** Every card has the same size, and
its handles sit at the middle of its left and right sides. `toFlow()` declares `width`, `height`,
`measured` and `handles` for every node, and `handles: []` for group frames. Without that, React
Flow draws every node once just to measure it (about 300 ms for 500 nodes). On large maps, where
off-screen nodes are never drawn, it would also wait forever to count them as ready, so "fit
view" would never run.

**Large maps draw only what is on screen.** `onlyRenderVisibleElements` is on above 150 nodes.
Every fit uses `includeHiddenNodes: true`, so React Flow counts nodes by their declared size
rather than only the ones it has drawn.

**Large maps open where they can be read.** They open at 75% zoom on the frame or node nearest
the top left, with a minimap of the whole system. F fits everything. At "fit all", 500 nodes are
unreadable specks, and drawing all of them costs time for nothing.

**Zooming does not re-render cards.** Nodes and edges read the zoom through `useViewportStore`
selectors that return a boolean (labels on or off, chips on or off), so they re-render only when a
threshold is crossed, not on every frame of a pan or zoom.

## Ideas for later

- Collapse groups into single boxes when zoomed far out, so huge maps read as a handful of domains.
- Keep computed layouts between visits, keyed by the map's structure, so reopening is instant.
