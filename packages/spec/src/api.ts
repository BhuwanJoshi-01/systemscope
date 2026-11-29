/**
 * The contract between the runner and the web UI: response bodies of the REST
 * API and the payloads of live events. Both sides import these types, so a
 * change on one side is a type error on the other.
 */

import type { CheckResult } from './assert.ts';
import type { Diagnostic, ManifestPath } from './diagnostics.ts';
import type { Addition, DriftItem } from './drift.ts';
import type { EditOp } from './edit.ts';
import type { Manifest } from './schema/manifest.ts';
import type { LatencySummary, Verdict } from './stats.ts';

/** GET /api/health */
export interface HealthResponse {
  ok: true;
  name: 'systemscope';
  version: string;
  manifest: string;
}

/** GET /api/workspace */
export interface WorkspacePayload {
  path: string;
  projectRoot: string;
  /** Files relative to the manifest folder, the root first. */
  files: string[];
  version: string;
  /** The newest manifest that had no errors; kept while the file on disk is broken. */
  manifest?: Manifest;
  /** True when the file on disk has errors and `manifest` is the last good one. */
  stale: boolean;
  diagnostics: Diagnostic[];
}

/** Error responses from any endpoint. */
export interface ErrorResponse {
  error: string;
}

/** `hello`: sent once when the event stream opens. */
export interface HelloEvent {
  version: string;
  lastEventId: number;
  manifest: string;
}

/** `workspace.changed`: a manifest file changed on disk or was saved. */
export interface WorkspaceChangedEvent {
  version: string;
  ok: boolean;
  errors: number;
  warnings: number;
  origin: 'initial' | 'external' | 'save';
}

/** One vocabulary for the state of every kind of run, everywhere. */
export type RunStatus =
  | 'queued'
  | 'running'
  | 'passed'
  | 'failed'
  | 'error'
  | 'cancelled'
  | 'skipped'
  | 'blocked';

export type RunKind = 'request' | 'probe' | 'test' | 'flow' | 'load';

/** A request as it was sent, after redaction. */
export interface StoredRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[]>;
  body?: string;
}

/** An answer as it was received, after redaction. */
export interface StoredResponse {
  status: number;
  statusText: string;
  headers: Record<string, string | string[]>;
  body?: string;
  /** Size of the whole body in bytes; `body` keeps at most 64 KB of it. */
  size: number;
  bodyTruncated: boolean;
  /** Milliseconds per phase (dns, tcp, tls, wait, download, total) and whether a connection was reused. */
  timings: Record<string, number | boolean>;
  redirects?: { status: number; url: string }[];
}

/** A health probe's result, for steps that checked a node instead of calling an endpoint. */
export interface StoredProbe {
  /** http, tcp, redis, postgres, mysql, mongodb or websocket. */
  kind: string;
  /** `host:port` that was checked. */
  target: string;
  ms: number;
  timings: Record<string, number>;
  /** The server's version, when it says. */
  version?: string;
  /** What it answered, such as PONG or 200 OK. */
  detail?: string;
  /** A remark about how it was checked. */
  note?: string;
}

/** A latency test's numbers, with each limit it was held to and how it did. */
export interface StoredLatency extends LatencySummary {
  /** Limits in milliseconds (errorRate as a share from 0 to 1). */
  limits: { p50?: number; p95?: number; p99?: number; errorRate?: number };
  verdicts: { p50?: Verdict; p95?: Verdict; p99?: Verdict; errorRate?: Verdict };
  /** True when the limits came from the test's own thresholds, which must not be exceeded. */
  strict: boolean;
}

export interface StepRecord {
  id: string;
  label: string;
  status: RunStatus;
  /**
   * The W3C trace context the call carried: the run's trace, and this step's own span as the
   * parent of whatever the service did. Live mode finds the step's real spans by it.
   */
  trace?: { traceId: string; spanId: string };
  /** The node this step is about, so the map can colour it. */
  node?: string;
  /** The endpoint this step called, by its reference (`api.products.list`). */
  endpoint?: string;
  request?: StoredRequest;
  response?: StoredResponse;
  probe?: StoredProbe;
  latency?: StoredLatency;
  /** Each `expect` check and whether it passed. */
  checks?: CheckResult[];
  extracted?: Record<string, unknown>;
  /** For a flow's hop: the arrow it walks, such as `api -> jobs`. Described, not called. */
  hop?: string;
  /** How many times the step was called before its `until` matched (or gave up). */
  attempts?: number;
  /** In a flow: when the step started, from the start of the run, and how long it took. */
  offsetMs?: number;
  durationMs?: number;
  /** A load test's result: totals, percentiles and every second. */
  load?: StoredLoad;
  error?: string;
}

/** A run: a Console request, a probe, a test, a flow or a load test. Always redacted. */
export interface RunRecord {
  id: string;
  kind: RunKind;
  status: RunStatus;
  env: string;
  label: string;
  /** For test runs: the test's id in the manifest (or the made-up one of a preset). */
  test?: string;
  /** The flow a flow run or a flow test ran. */
  flow?: string;
  /** The trace its calls carried, when the environment sends a traceparent header. */
  traceId?: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  steps: StepRecord[];
  error?: string;
}

/** GET /api/runs: runs without their steps. */
export type RunSummary = Omit<RunRecord, 'steps'> & { steps: number };

/** Everything a workspace could reach once trusted: what the trust prompt shows. */
export interface Reach {
  /**
   * The folder files are read from: the manifest's own, as a real path. Files elsewhere are read
   * only when your own allowFiles lists them. `project.root` only says where the code is.
   */
  fileRoot: string;
  /** Hosts calls may go to, as `host` or `host:port`, sorted. */
  hosts: string[];
  /** Addresses that only a placeholder reveals, such as `db (local): ${env:DATABASE_URL}`. */
  hiddenAddresses: string[];
  /** Files that placeholders and dotenv lists read, as written in the manifest. */
  files: string[];
  /** Environment variables that placeholders read. */
  envVars: string[];
}

/** GET /api/trust */
export interface TrustPayload {
  trusted: boolean;
  /** What this manifest would reach now. */
  reach: Reach;
}

/** 428 from POST /api/requests: the person must confirm first. */
export interface ConfirmPayload {
  confirmId: string;
  reason: string;
}

/** 403 from the API: the guards refused. */
export interface BlockedPayload {
  error: string;
  code: string;
}

/** How fast a part or an endpoint has been lately, against what is expected of it. */
export interface SpeedStat {
  /** How many timings the numbers come from. */
  count: number;
  /** Milliseconds. */
  p50: number;
  p95: number;
  /** Where the timings come from: health checks, single calls, or the last latency test. */
  source: 'health checks' | 'calls' | 'latency test';
  /** The p95 it is held to, in milliseconds, when it has a budget. */
  budget?: number;
  verdict?: Verdict;
  /** When the newest timing was taken. */
  at: string;
}

/** GET /api/stats?env=: how fast each part and endpoint has been lately in one environment. */
export interface StatsPayload {
  env: string;
  nodes: Record<string, SpeedStat>;
  endpoints: Record<string, SpeedStat>;
}

/** One finished step of a run, as it streams, so progress shows before the run ends. */
export interface StepEvent {
  runId: string;
  step: StepRecord;
}

/** Body of `POST /api/tests/run`: which tests to run, and where. */
export interface TestRunRequest {
  env: string;
  /** Test ids. Given together, ids, tags and types must all match. */
  ids?: string[];
  tags?: string[];
  types?: string[];
  /** "smoke": the tests tagged smoke, or, when none are, a health check and every plain GET. */
  preset?: 'smoke';
  /** The answer to an earlier 428, for suites with calls that can change data. */
  confirm?: string;
  /** A flow to run by itself, as a flow test would run it. */
  flow?: string;
}

/** Answer of `POST /api/tests/run` (202): the tests now running, in the order they run. */
export interface TestSuitePayload {
  tests: string[];
}

/** GET /api/export/k6: load tests as a k6 script, what it leaves out, and a name to save it as. */
export interface K6ExportPayload {
  script: string;
  notes: string[];
  filename: string;
}

/** GET /api/drift: what the code has that the map lacks, and the other way round, still open. */
export interface DriftPayload {
  /** The manifest version it was compared with. */
  version: string;
  /** Open items: not ignored, not in the baseline. Their paths are from the project root. */
  items: DriftItem[];
  /**
   * The manifest's folder, from the project root: `''` when the manifest is at the root, and
   * something like `../maps` for a map kept outside the project. Manifest files show from there.
   */
  manifestDir: string;
  baselined: number;
  ignored: number;
  compared: { nodes: number; routes: number };
}

/** POST /api/manifest/preview and PUT /api/manifest: edits made against a version of the manifest. */
export interface EditRequest {
  baseVersion: string;
  edits: EditOp[];
}

/** POST /api/manifest/preview: what saving would change, file by file. Nothing is written. */
export interface EditPreview {
  /** The version the edits were planned against: the latest, when others changed it meanwhile. */
  base: string;
  /** The files that change, from the manifest's folder, with their text before and after. */
  files: { file: string; before: string; after: string }[];
  /** Errors the edits would cause. A save with any is refused. */
  problems: Diagnostic[];
}

/** PUT /api/manifest: the edits are written. */
export interface EditSaved {
  /** The manifest's version now. */
  version: string;
  files: string[];
}

/** 409 from an edit: someone else changed what the edits change, or the files moved on. */
export interface EditConflict {
  error: string;
  /** The manifest's version now. */
  version: string;
  /** The paths both sides changed. */
  conflicts: ManifestPath[];
}

/** One second of a load test, as it ends: what the live chart draws. */
export interface LoadSecondSummary {
  second: number;
  /** For a flow, its counts and times are of whole runs. */
  sent: number;
  done: number;
  errors: number;
  dropped: number;
  p50?: number;
  p95?: number;
  max?: number;
  /** For a flow: the calls its runs made in this second. */
  calls?: number;
  /** The generator fell behind in this second. */
  saturated: boolean;
}

/** `run.progress`: a second of a running load test. */
export interface LoadProgress extends LoadSecondSummary {
  runId: string;
}

/** A load test's result. */
/** One call step of a flow under load: its own calls, apart from the runs they were part of. */
export interface StoredLoadStep {
  id: string;
  /** How it is shown: "POST /orders". */
  label: string;
  endpoint?: string;
  node?: string;
  calls: number;
  errors: number;
  p50?: number;
  p95?: number;
  p99?: number;
  max?: number;
  /** The p95 its endpoint is expected to keep, and how the step did against it. */
  budget?: number;
  verdict?: Verdict;
}

export interface StoredLoad {
  /** The endpoint loaded; a load of a whole flow names its `flow` instead. */
  target?: string;
  flow?: string;
  /** A rate (`rps`) or virtual users (`vus`), as asked. */
  rps?: number;
  vus?: number;
  durationMs: number;
  sent: number;
  done: number;
  errors: number;
  dropped: number;
  /** Answers per second, on average over the run. */
  throughput: number;
  p50?: number;
  p95?: number;
  p99?: number;
  max?: number;
  /** Seconds in which the generator fell behind: past a few, the numbers say little. */
  saturatedSeconds: number;
  /** The limits it was held to, and how it did against each. */
  limits?: StoredLatency['limits'];
  verdicts?: StoredLatency['verdicts'];
  /** Held to the test's own thresholds; otherwise to the endpoint's budget, with its warning band. */
  strict: boolean;
  /** Things worth knowing before trusting the numbers, such as a service's own rate limit. */
  warnings?: string[];
  seconds: LoadSecondSummary[];
  /** For a flow: the counts and times above are of whole runs; these are each step's calls. */
  steps?: StoredLoadStep[];
  /** For a flow: every call its runs made. */
  calls?: number;
  /** For a flow: why runs failed, the most frequent first. */
  failures?: { reason: string; count: number }[];
}

/** Span kinds, as OpenTelemetry names them. */
export type LiveSpanKind =
  | 'unspecified'
  | 'internal'
  | 'server'
  | 'client'
  | 'producer'
  | 'consumer';

/**
 * A span as live mode keeps and shows it: placed on the map, with only the attributes that are
 * safe and useful to show (see the allowlist in the runner). Times are Unix milliseconds.
 */
export interface LiveSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: LiveSpanKind;
  /** The `service.name` that sent it. */
  service: string;
  start: number;
  durationMs: number;
  status: 'unset' | 'ok' | 'error';
  statusMessage?: string;
  /** The part that sent it, when the map has one for its service. */
  node?: string;
  /** For a server span: the endpoint it answered. */
  endpoint?: string;
  /** For a call or a message: the other part, the declared edge, and which way data went. */
  target?: string;
  edge?: string;
  from?: string;
  to?: string;
  attributes: Record<string, string | number | boolean>;
}

/** One call seen live, from one part to another: what the map animates. */
export interface LiveHop {
  traceId: string;
  spanId: string;
  from: string;
  to: string;
  edge?: string;
  /** When it started (Unix ms) and how long it took. */
  start: number;
  durationMs: number;
  error: boolean;
}

/** `live.hops`: the calls seen in the last quarter of a second. */
export interface LiveHopsEvent {
  hops: LiveHop[];
  /** Calls past the first few hundred, counted per pair of parts instead of one by one. */
  more?: { from: string; to: string; edge?: string; count: number; errors: number }[];
}

/** A trace in the list of recent ones. */
export interface LiveTraceSummary {
  traceId: string;
  /** The first span's name, and the service that sent it. */
  name: string;
  service: string;
  start: number;
  durationMs: number;
  spans: number;
  errors: number;
}

/** What live traffic shows that the map does not have, with the line to add. */
export interface LiveFinding {
  kind: 'service' | 'edge' | 'endpoint' | 'host';
  /** The same finding again counts up instead of appearing twice. */
  key: string;
  /** What it is: `orders-api`, `api → stripe`, `GET /v2/items/{id}`, `api.example.com`. */
  label: string;
  /** The part it belongs to, for the map to select. */
  node?: string;
  message: string;
  /** How many spans showed it, and when the last one came. */
  count: number;
  lastAt: string;
  suggestion?: { file: string; under: string; yaml: string; add?: Addition };
}

/** GET /api/live: whether spans are arriving, and where to send them. */
export interface LivePayload {
  /** A span arrived in the last ten seconds. */
  receiving: boolean;
  spans: number;
  traces: number;
  /** When the last span arrived. */
  lastAt?: string;
  /** Where OpenTelemetry exporters send spans: the runner's own `/v1/traces`. */
  endpoint: string;
}

export interface RunnerEventMap {
  hello: HelloEvent;
  'workspace.changed': WorkspaceChangedEvent;
  'run.started': RunRecord;
  'step.finished': StepEvent;
  'run.finished': RunRecord;
  /** New timings came in for this environment; fetch its stats again. */
  'stats.updated': { env: string };
  'run.progress': LoadProgress;
  'trust.changed': TrustPayload;
  /** Calls seen live, four times a second while spans arrive. */
  'live.hops': LiveHopsEvent;
  ping: '';
}

export type RunnerEventType = keyof RunnerEventMap;
