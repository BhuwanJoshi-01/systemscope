import type { LiveHop, LiveSpan } from '@systemscope/spec';
import type { Redactor } from '../secrets/redact.ts';
import { cleanText, keepAttributes } from './attributes.ts';
import { forPlacing, type LiveMap, type PlacedSpan, type TraceSpan, traceSpanOf } from './map.ts';
import { type DecodedTraces, msOf, type ReceivedSpan } from './otlp.ts';
import type { LiveStore } from './store.ts';

export interface IngestOptions {
  store: LiveStore;
  /** The map to place spans on: the workspace's manifest as it is now, if it is valid. */
  map: () => LiveMap | undefined;
  /** Attribute names the manifest adds to the ones always kept. */
  extraAttributes?: () => ReadonlySet<string>;
  redactor?: Redactor;
  /** Every call seen, from one part to another, as it is placed. */
  onHop?: (hop: LiveHop) => void;
  /** Every span as it is placed, for what the map lacks. */
  onPlaced?: (span: ReceivedSpan, placed: PlacedSpan) => void;
}

const hopOf = (span: LiveSpan): LiveHop | undefined =>
  span.from && span.to && span.from !== span.to
    ? {
        traceId: span.traceId,
        spanId: span.spanId,
        from: span.from,
        to: span.to,
        ...(span.edge ? { edge: span.edge } : {}),
        start: span.start,
        durationMs: span.durationMs,
        error: span.status === 'error',
      }
    : undefined;

/**
 * A span as live mode keeps it: placed, its attributes trimmed, its times in milliseconds. Its
 * name, service and status message are cut and cleaned of known secrets like any attribute:
 * an exporter can send megabytes in any of them, and they are shown on the page.
 */
function toLive(
  span: ReceivedSpan,
  placed: PlacedSpan,
  attributes: LiveSpan['attributes'],
  redactor: Redactor | undefined,
): LiveSpan {
  const service = span.resource['service.name'];
  return {
    traceId: span.traceId,
    spanId: span.spanId,
    ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
    name: cleanText(span.name, redactor),
    kind: span.kind,
    service: typeof service === 'string' ? cleanText(service, redactor) : 'unknown_service',
    start: msOf(span.startNs),
    durationMs: Number(span.endNs - span.startNs) / 1e6,
    status: span.status,
    ...(span.statusMessage ? { statusMessage: cleanText(span.statusMessage, redactor) } : {}),
    ...placed,
    attributes,
  };
}

/** The stored span placed again with what is known now, keeping everything else. */
function replaced(span: LiveSpan, placed: PlacedSpan): LiveSpan {
  const { traceId, spanId, parentSpanId, name, kind, service, start, durationMs, status } = span;
  return {
    traceId,
    spanId,
    ...(parentSpanId ? { parentSpanId } : {}),
    name,
    kind,
    service,
    start,
    durationMs,
    status,
    ...(span.statusMessage ? { statusMessage: span.statusMessage } : {}),
    ...placed,
    attributes: span.attributes,
  };
}

/**
 * Takes spans as exporters send them: places each on the map, keeps it in the store with only
 * the attributes that are safe to show, and passes on every call between two parts. A call
 * whose server span comes in a later batch, as a browser's fetch often does, is placed again
 * when that span arrives, and its hop passed on then.
 */
export class LiveIngest {
  readonly #o: IngestOptions;
  /** Received spans of calls not yet placed, by trace and span id, to place again later. */
  readonly #waiting = new Map<string, Map<string, ReceivedSpan>>();

  constructor(options: IngestOptions) {
    this.#o = options;
  }

  /** Places and keeps a decoded export. Returns how many spans were kept. */
  accept(decoded: DecodedTraces): number {
    const map = this.#o.map();
    const extra = this.#o.extraAttributes?.() ?? new Set<string>();
    const byTrace = new Map<string, ReceivedSpan[]>();
    for (const span of decoded.spans) {
      byTrace.set(span.traceId, [...(byTrace.get(span.traceId) ?? []), span]);
    }

    const kept: LiveSpan[] = [];
    for (const [traceId, spans] of byTrace) {
      const stored = this.#o.store.spansOf(traceId);
      const context: TraceSpan[] = [
        ...[...(stored?.values() ?? [])].map((span) => ({
          ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
          kind: span.kind,
          service: span.service,
        })),
        ...spans.map(traceSpanOf),
      ];
      for (const span of spans) {
        const placed = map?.place(span, context) ?? {};
        if (map) this.#o.onPlaced?.(forPlacing(span), placed);
        const live = toLive(
          span,
          placed,
          keepAttributes(span.attributes, extra, this.#o.redactor),
          this.#o.redactor,
        );
        kept.push(live);
        const hop = hopOf(live);
        if (hop) this.#o.onHop?.(hop);
        else if (span.kind === 'client' || span.kind === 'producer') this.#wait(span);
      }
      // A call kept before, still unplaced, may be answered by a server span in this batch.
      const waiting = this.#waiting.get(traceId);
      if (!map || !waiting) continue;
      for (const span of spans) {
        if (!span.parentSpanId) continue;
        const call = waiting.get(span.parentSpanId);
        const before = stored?.get(span.parentSpanId);
        if (!call || !before) continue;
        const live = replaced(before, map.place(call, context));
        const hop = hopOf(live);
        if (!hop) continue;
        waiting.delete(span.parentSpanId);
        kept.push(live);
        this.#o.onHop?.(hop);
      }
      if (waiting.size === 0) this.#waiting.delete(traceId);
    }
    this.#o.store.add(kept);
    this.#forgetGone();
    return kept.length;
  }

  #wait(span: ReceivedSpan): void {
    const waiting = this.#waiting.get(span.traceId) ?? new Map<string, ReceivedSpan>();
    // Only what placing it later reads: a call can carry megabytes of attributes.
    waiting.set(span.spanId, forPlacing(span));
    this.#waiting.set(span.traceId, waiting);
  }

  /** Calls whose trace the store has let go of will never be placed: let them go too. */
  #forgetGone(): void {
    for (const traceId of this.#waiting.keys()) {
      if (!this.#o.store.spansOf(traceId)) this.#waiting.delete(traceId);
    }
  }
}
