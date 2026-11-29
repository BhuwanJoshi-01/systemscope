import { gunzipSync } from 'node:zlib';
import type {
  Graph,
  LiveHopsEvent,
  LivePayload,
  LiveSpan,
  LiveTraceSummary,
  Manifest,
} from '@systemscope/spec';
import type { Redactor } from '../secrets/redact.ts';
import { LiveFeed } from './feed.ts';
import { LiveFindings } from './findings.ts';
import { LiveIngest } from './ingest.ts';
import { LiveMap } from './map.ts';
import {
  answerJson,
  answerProtobuf,
  type DecodedTraces,
  decodeJson,
  decodeProtobuf,
  OtlpJsonError,
} from './otlp.ts';
import { WireError, Writer } from './protobuf.ts';
import { LIVE_LIMITS, type LiveLimits, LiveStore } from './store.ts';

/** Largest export body taken, as sent. */
export const MAX_BODY = 4 * 1024 * 1024;
/** Largest export once unzipped: a small gzip body can unpack to a great deal. */
export const MAX_UNZIPPED = 16 * 1024 * 1024;
/** Exports a second, on average, and how many may come at once. */
const RATE = 50;
const BURST = 100;
/** How recently a span must have arrived for spans to count as arriving. */
const RECEIVING_MS = 10_000;

export interface LiveServiceOptions {
  /** The manifest as it is now: spans are placed on the map as it is when they arrive. */
  workspace: () => { version: string; manifest: Manifest; graph: Graph } | undefined;
  /** Sends `live.hops` to every open page. */
  publish: (event: LiveHopsEvent) => void;
  redactor?: Redactor;
  /** Where exporters send spans, for the page to show. */
  endpoint: string;
  /** The manifest's file name, for where a finding's line goes. */
  manifestFile?: () => string;
  limits?: LiveLimits;
  now?: () => number;
}

/** What the runner answers an exporter: a status, and a body in the encoding it sent. */
export interface ExportAnswer {
  status: number;
  type: string;
  body: Uint8Array | string;
  headers?: Record<string, string>;
}

type Encoding = 'protobuf' | 'json';

/** google.rpc.Status, the body OTLP sends with an error: here, its message is what counts. */
function failure(
  status: number,
  encoding: Encoding,
  message: string,
  headers?: Record<string, string>,
): ExportAnswer {
  return encoding === 'protobuf'
    ? {
        status,
        type: 'application/x-protobuf',
        body: new Writer().string(2, message).finish(),
        ...(headers ? { headers } : {}),
      }
    : {
        status,
        type: 'application/json',
        body: JSON.stringify({ message }),
        ...(headers ? { headers } : {}),
      };
}

/**
 * Live mode on the runner: takes OpenTelemetry exports, keeps recent spans in memory, places
 * them on the map and tells open pages which calls went where. Nothing reaches the disk.
 */
export class LiveService {
  readonly store: LiveStore;
  /** What live traffic shows that the map lacks. */
  readonly findings: LiveFindings;
  readonly #o: LiveServiceOptions;
  readonly #ingest: LiveIngest;
  readonly #feed: LiveFeed;
  readonly #now: () => number;
  #map: { version: string; map: LiveMap } | undefined;
  #tokens = BURST;
  #filled: number;

  constructor(options: LiveServiceOptions) {
    this.#o = options;
    this.#now = options.now ?? Date.now;
    this.#filled = this.#now();
    this.store = new LiveStore(options.limits ?? LIVE_LIMITS, this.#now);
    this.findings = new LiveFindings({
      manifestFile: options.manifestFile ?? (() => 'systemscope.yaml'),
      now: this.#now,
    });
    this.#feed = new LiveFeed(options.publish);
    this.#ingest = new LiveIngest({
      store: this.store,
      map: () => this.#currentMap(),
      extraAttributes: () => new Set(this.#o.workspace()?.manifest.live?.attributes ?? []),
      ...(options.redactor ? { redactor: options.redactor } : {}),
      onHop: (hop) => this.#feed.push(hop),
      onPlaced: (span, placed) => {
        const graph = this.#o.workspace()?.graph;
        if (graph) this.findings.record(span, placed, graph);
      },
    });
  }

  /** The map for the manifest as it is now, built again only when the manifest changed. */
  #currentMap(): LiveMap | undefined {
    const loaded = this.#o.workspace();
    if (!loaded) return undefined;
    if (this.#map?.version !== loaded.version) {
      this.#map = { version: loaded.version, map: new LiveMap(loaded.manifest, loaded.graph) };
    }
    return this.#map.map;
  }

  /** One export taken from the rate: false when exporters send faster than it allows. */
  #take(): boolean {
    const now = this.#now();
    this.#tokens = Math.min(BURST, this.#tokens + ((now - this.#filled) / 1000) * RATE);
    this.#filled = now;
    if (this.#tokens < 1) return false;
    this.#tokens -= 1;
    return true;
  }

  /** Takes one OTLP/HTTP export: `content-type` and `content-encoding` as the exporter sent them. */
  receive(
    body: Uint8Array,
    type: string | undefined,
    contentEncoding: string | undefined,
  ): ExportAnswer {
    const media = (type ?? '').split(';')[0]?.trim().toLowerCase();
    const encoding: Encoding | undefined =
      media === 'application/x-protobuf'
        ? 'protobuf'
        : media === 'application/json'
          ? 'json'
          : undefined;
    if (!encoding) {
      return failure(
        415,
        'json',
        'Send spans as application/x-protobuf or application/json (OTLP/HTTP).',
      );
    }
    if (!this.#take()) {
      // OTLP clients retry a 429 after Retry-After.
      return failure(429, encoding, 'Too many exports at once: slow down.', { 'Retry-After': '1' });
    }
    let raw = body;
    const zipped = (contentEncoding ?? '').trim().toLowerCase();
    if (zipped === 'gzip') {
      try {
        raw = gunzipSync(body, { maxOutputLength: MAX_UNZIPPED });
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
          ? failure(
              413,
              encoding,
              `The export unzips to more than ${MAX_UNZIPPED / 1024 / 1024} MB.`,
            )
          : failure(400, encoding, 'The body is not valid gzip.');
      }
    } else if (zipped !== '' && zipped !== 'identity') {
      return failure(415, encoding, `Content-Encoding ${zipped} is not supported: use gzip.`);
    }
    let decoded: DecodedTraces;
    try {
      decoded =
        encoding === 'protobuf'
          ? decodeProtobuf(raw)
          : decodeJson(Buffer.from(raw).toString('utf8'));
    } catch (error) {
      if (error instanceof WireError || error instanceof OtlpJsonError) {
        return failure(400, encoding, `The export could not be read: ${error.message}`);
      }
      throw error;
    }
    this.#ingest.accept(decoded);
    const why =
      decoded.rejected > 0
        ? 'Spans with ids of the wrong size, or past the 10,000 one export may carry.'
        : '';
    return encoding === 'protobuf'
      ? { status: 200, type: 'application/x-protobuf', body: answerProtobuf(decoded.rejected, why) }
      : { status: 200, type: 'application/json', body: answerJson(decoded.rejected, why) };
  }

  /**
   * Whether a page at this origin may send spans: only the map's own frontends, at the addresses
   * the manifest gives them. Exporters outside a browser send no origin at all.
   */
  allowsOrigin(origin: string): boolean {
    const loaded = this.#o.workspace();
    if (!loaded) return false;
    for (const environment of Object.values(loaded.manifest.environments ?? {})) {
      for (const [node, url] of Object.entries(environment.urls ?? {})) {
        const kind = loaded.graph.nodes.get(node)?.kind;
        if (kind !== 'frontend' && kind !== 'mobile') continue;
        try {
          if (new URL(url).origin === origin) return true;
        } catch {
          // A placeholder or not a URL: no origin to compare.
        }
      }
    }
    return false;
  }

  payload(): LivePayload {
    const last = this.store.lastAt;
    const { spans, traces } = this.store.counts;
    return {
      receiving: last !== undefined && this.#now() - last < RECEIVING_MS,
      spans,
      traces,
      ...(last !== undefined ? { lastAt: new Date(last).toISOString() } : {}),
      endpoint: this.#o.endpoint,
    };
  }

  traces(limit?: number): LiveTraceSummary[] {
    return this.store.summaries(limit);
  }

  trace(traceId: string): LiveSpan[] | undefined {
    return this.store.trace(traceId);
  }

  close(): void {
    this.#feed.close();
  }
}
