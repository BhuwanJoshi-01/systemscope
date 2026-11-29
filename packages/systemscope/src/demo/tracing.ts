import { newSpanId, newTraceId } from '../engine/trace.ts';

/** Span kinds by their OTLP number. */
export const Kind = { internal: 1, server: 2, client: 3, producer: 4, consumer: 5 } as const;

export type DemoAttributes = Record<string, string | number | boolean>;

export interface DemoSpan {
  service: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: (typeof Kind)[keyof typeof Kind];
  /** Unix ms. */
  start: number;
  end: number;
  attributes: DemoAttributes;
  error?: string;
}

/** A trace and the span to hang the next span under. */
export interface TraceContext {
  traceId: string;
  spanId: string;
}

/** The parent a request came with: its W3C traceparent header, if it has a valid one. */
export function parentOf(header: string | string[] | undefined): TraceContext | undefined {
  const value = Array.isArray(header) ? header[0] : header;
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/.exec(value?.trim() ?? '');
  return match ? { traceId: match[1] as string, spanId: match[2] as string } : undefined;
}

export const traceparentOf = (context: TraceContext) =>
  `00-${context.traceId}-${context.spanId}-01`;

const value = (item: string | number | boolean) =>
  typeof item === 'string'
    ? { stringValue: item }
    : typeof item === 'boolean'
      ? { boolValue: item }
      : Number.isInteger(item)
        ? { intValue: item }
        : { doubleValue: item };

const nanos = (ms: number) => (BigInt(Math.round(ms * 1000)) * 1000n).toString();

/** Spans as an OTLP JSON export, one resource per service, as a real exporter writes them. */
export function exportOf(spans: readonly DemoSpan[]): string {
  const byService = new Map<string, DemoSpan[]>();
  for (const span of spans)
    byService.set(span.service, [...(byService.get(span.service) ?? []), span]);
  return JSON.stringify({
    resourceSpans: [...byService].map(([service, list]) => ({
      resource: { attributes: [{ key: 'service.name', value: { stringValue: service } }] },
      scopeSpans: [
        {
          scope: { name: 'systemscope-demo', version: '1' },
          spans: list.map((span) => ({
            traceId: span.traceId,
            spanId: span.spanId,
            ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
            name: span.name,
            kind: span.kind,
            startTimeUnixNano: nanos(span.start),
            endTimeUnixNano: nanos(span.end),
            attributes: Object.entries(span.attributes).map(([key, item]) => ({
              key,
              value: value(item),
            })),
            status: span.error ? { code: 2, message: span.error } : { code: 0 },
          })),
        },
      ],
    })),
  });
}

/**
 * The demo's own tracing: its stand-in services record spans, and every half second they go to
 * the runner's `/v1/traces` as OTLP JSON, as an exporter with OTEL_BSP_SCHEDULE_DELAY=500
 * would. Before the runner is up, spans are let go: there is nowhere to send them.
 */
export class DemoTracer {
  #endpoint: string | undefined;
  #spans: DemoSpan[] = [];
  #timer: NodeJS.Timeout | undefined;
  #sending: Promise<void> = Promise.resolve();

  /** Starts sending to this `/v1/traces`. */
  start(endpoint: string): void {
    this.#endpoint = endpoint;
    this.#timer ??= setInterval(() => void this.flush(), 500);
    this.#timer.unref?.();
  }

  get started(): boolean {
    return this.#endpoint !== undefined;
  }

  /** Records a finished span. */
  record(span: Omit<DemoSpan, 'spanId'> & { spanId?: string }): DemoSpan {
    const full: DemoSpan = { ...span, spanId: span.spanId ?? newSpanId() };
    if (this.#endpoint) this.#spans.push(full);
    return full;
  }

  /** A context to start a new trace with, when a request came with none. */
  newTrace(): TraceContext {
    return { traceId: newTraceId(), spanId: newSpanId() };
  }

  /** Sends what has been recorded. */
  flush(): Promise<void> {
    const endpoint = this.#endpoint;
    const spans = this.#spans.splice(0);
    if (!endpoint || spans.length === 0) return this.#sending;
    this.#sending = this.#sending.then(async () => {
      try {
        await fetch(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: exportOf(spans),
        });
      } catch {
        // The runner is gone or busy: these spans are only for show.
      }
    });
    return this.#sending;
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.flush();
    this.#endpoint = undefined;
  }
}
