import type { LiveSpan, LiveTraceSummary } from '@systemscope/spec';

export interface LiveLimits {
  /** Most spans kept, all traces together. */
  spans: number;
  traces: number;
  /** How long a trace is kept after its last span arrived. */
  retentionMs: number;
}

export const LIVE_LIMITS: LiveLimits = { spans: 20_000, traces: 500, retentionMs: 15 * 60_000 };

interface Kept {
  spans: Map<string, LiveSpan>;
  /** When its last span arrived. */
  at: number;
}

/**
 * Recent spans, by trace, in memory only: nothing is written to disk. The traces quiet for
 * longest go first, past the limits or after the retention time.
 */
export class LiveStore {
  readonly #limits: LiveLimits;
  readonly #now: () => number;
  /** In order of last activity, quietest first. */
  readonly #traces = new Map<string, Kept>();
  #spans = 0;
  #lastAt: number | undefined;

  constructor(limits: LiveLimits = LIVE_LIMITS, now: () => number = Date.now) {
    this.#limits = limits;
    this.#now = now;
  }

  /** Keeps spans; one sent again replaces the copy kept before. */
  add(spans: readonly LiveSpan[]): void {
    if (spans.length === 0) return;
    const now = this.#now();
    for (const span of spans) {
      let kept = this.#traces.get(span.traceId);
      if (kept) this.#traces.delete(span.traceId);
      else kept = { spans: new Map(), at: now };
      if (!kept.spans.has(span.spanId)) this.#spans++;
      kept.spans.set(span.spanId, span);
      kept.at = now;
      // Moved to the end: the most recently active.
      this.#traces.set(span.traceId, kept);
    }
    this.#lastAt = now;
    this.#trim();
  }

  #drop(traceId: string): void {
    const kept = this.#traces.get(traceId);
    if (!kept) return;
    this.#spans -= kept.spans.size;
    this.#traces.delete(traceId);
  }

  #trim(): void {
    const oldest = this.#now() - this.#limits.retentionMs;
    for (const [traceId, kept] of this.#traces) {
      const over = this.#traces.size > this.#limits.traces || this.#spans > this.#limits.spans;
      if (!over && kept.at >= oldest) break;
      this.#drop(traceId);
    }
  }

  /** A trace's spans, earliest first. */
  trace(traceId: string): LiveSpan[] | undefined {
    this.#trim();
    const kept = this.#traces.get(traceId);
    return kept ? [...kept.spans.values()].sort((a, b) => a.start - b.start) : undefined;
  }

  /** The spans kept for a trace, by span id, to place new ones against. */
  spansOf(traceId: string): ReadonlyMap<string, LiveSpan> | undefined {
    return this.#traces.get(traceId)?.spans;
  }

  /** The most recently active traces first. */
  summaries(limit = 50): LiveTraceSummary[] {
    this.#trim();
    const out: LiveTraceSummary[] = [];
    for (const [traceId, kept] of [...this.#traces].reverse()) {
      if (out.length >= limit) break;
      const spans = [...kept.spans.values()];
      const start = Math.min(...spans.map((span) => span.start));
      const end = Math.max(...spans.map((span) => span.start + span.durationMs));
      // The root: a span whose parent is not here, earliest first.
      const root =
        spans
          .filter((span) => !span.parentSpanId || !kept.spans.has(span.parentSpanId))
          .sort((a, b) => a.start - b.start)[0] ?? spans[0];
      out.push({
        traceId,
        name: root?.name ?? '',
        service: root?.service ?? '',
        start,
        durationMs: end - start,
        spans: spans.length,
        errors: spans.filter((span) => span.status === 'error').length,
      });
    }
    return out;
  }

  get counts(): { spans: number; traces: number } {
    this.#trim();
    return { spans: this.#spans, traces: this.#traces.size };
  }

  /** When the last span arrived, as Unix ms. */
  get lastAt(): number | undefined {
    return this.#lastAt;
  }

  clear(): void {
    this.#traces.clear();
    this.#spans = 0;
  }
}
