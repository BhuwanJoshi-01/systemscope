import type { Graph, LiveSpan, StepRecord } from '@systemscope/spec';

/**
 * Who did a span's work, in the map's words: the part's name when the map has a part for the
 * span's service, otherwise the `service.name` it was sent with. `service` is set when the two
 * differ, so the page can still show the name the service reports.
 */
export function spanSource(span: LiveSpan, graph: Graph): { name: string; service?: string } {
  const label = span.node ? graph.nodes.get(span.node)?.label : undefined;
  if (!label) return { name: span.service };
  return label === span.service ? { name: label } : { name: label, service: span.service };
}

/** A span under a step, laid out on the run's timeline like the steps are. */
export interface SpanRow {
  span: LiveSpan;
  /** 1 for what the step's call reached directly, 2 for what that did, and so on. */
  depth: number;
  /** From 0 (the run's start) to 1 (the end of the timeline). */
  start: number;
  width: number;
}

/**
 * The spans each step caused, found by trace context: a step's call carried its own span id as
 * the parent, so everything under that span is what the services did for the step. The worker's
 * spans come after the queue, under the publish. The timeline grows to fit spans that end after
 * the last step, and `scale` says how much the steps' own bars shrink to share it.
 */
export function stepSpans(
  run: { startedAt: string; steps: readonly StepRecord[] },
  spans: readonly LiveSpan[],
  totalMs: number,
): { totalMs: number; scale: number; rows: Map<number, SpanRow[]> } {
  const runStart = Date.parse(run.startedAt);
  const children = new Map<string, LiveSpan[]>();
  for (const span of spans) {
    if (!span.parentSpanId) continue;
    children.set(span.parentSpanId, [...(children.get(span.parentSpanId) ?? []), span]);
  }
  for (const list of children.values()) list.sort((a, b) => a.start - b.start);

  const found = new Map<number, { span: LiveSpan; depth: number }[]>();
  run.steps.forEach((step, index) => {
    const root = step.trace?.spanId;
    if (!root) return;
    const rows: { span: LiveSpan; depth: number }[] = [];
    const seen = new Set<string>([root]);
    const visit = (parent: string, depth: number) => {
      for (const child of children.get(parent) ?? []) {
        if (seen.has(child.spanId)) continue;
        seen.add(child.spanId);
        rows.push({ span: child, depth });
        visit(child.spanId, depth + 1);
      }
    };
    visit(root, 1);
    if (rows.length > 0) found.set(index, rows);
  });

  const ends = [...found.values()]
    .flat()
    .map(({ span }) => span.start + span.durationMs - runStart);
  const extent = Math.max(totalMs, ...ends, 1);
  const share = (ms: number) => Math.min(1, Math.max(0, ms / extent));
  const rows = new Map<number, SpanRow[]>();
  for (const [index, list] of found) {
    rows.set(
      index,
      list.map(({ span, depth }) => {
        const start = share(span.start - runStart);
        return { span, depth, start, width: Math.min(1 - start, share(span.durationMs)) };
      }),
    );
  }
  return { totalMs: extent, scale: totalMs / extent, rows };
}
