import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { performance } from 'node:perf_hooks';
import { type Expect, evaluateExpect } from '@systemscope/spec';
import { type AuthAddition, withAuth } from '../engine/auth.ts';
import { assembleRequest, CallError, type CallParts } from '../engine/build-request.ts';
import { extractAll } from '../engine/extract.ts';
import { FillError, fillHoles, type Hole } from '../engine/holes.ts';
import { type HttpRequest, refuseHostHeader, serverNameOf } from '../http/client.ts';
import {
  type LoadOptions,
  type LoadResult,
  type LoadSecond,
  type LoadUnit,
  runSchedule,
  type StepSecond,
  Tally,
} from './schedule.ts';

/** A call step of a flow, prepared for a load: filled in but for its holes, and checked. */
export interface LoadCallStep {
  kind: 'call';
  id: string;
  /** How it is shown: "POST /orders". */
  label: string;
  method: string;
  /** Rendered once, with an empty string where each hole is. */
  parts: CallParts;
  holes: Hole[];
  /** What signing in adds, worked out once before the load. */
  auth: AuthAddition;
  /** The host every call of this step must reach: the one checked before the load started. */
  host: string;
  /** Checks of each answer. A JSON Schema is not checked under load. */
  expect?: Omit<Expect, 'schema'>;
  /** Call again until the answer matches, as in a flow run. */
  until?: { expect: Omit<Expect, 'schema'>; intervalMs: number; timeoutMs: number };
  extract?: Record<string, string>;
}

/** A pause between steps. */
export interface LoadWaitStep {
  kind: 'wait';
  id: string;
  ms: number;
}

export type LoadFlowStep = LoadCallStep | LoadWaitStep;

/** A flow a load runs again and again, prepared once. */
export interface LoadFlow {
  steps: LoadFlowStep[];
  tls?: { insecure?: boolean; ca?: string };
  /** The only addresses each host name may reach, found and checked before the load started. */
  addresses?: Record<string, { address: string; family: number }[]>;
}

/** Kept of an answer for its checks and extracts; the rest is read and dropped. */
export const BODY_LIMIT = 256 * 1024;

/** Different reasons for failure kept per second; past this, they are counted as "other". */
const REASONS = 20;

/** What became of one call. */
type Sent =
  | {
      status: number;
      headers: Record<string, string | string[]>;
      body?: Buffer;
      /** The answer was bigger than BODY_LIMIT, so its body was not kept. */
      tooBig: boolean;
    }
  | { status: 'network' | 'timeout' | 'cancelled' };

/** What became of one step in one run. */
type StepOutcome = { failure?: string; extracted?: Record<string, unknown>; cancelled?: boolean };

/** True when a step's checks or extracts read the answer's body. */
function readsBody(step: LoadCallStep): boolean {
  return (
    Object.keys(step.expect?.body ?? {}).length > 0 ||
    Object.keys(step.until?.expect.body ?? {}).length > 0 ||
    Object.values(step.extract ?? {}).some((from) => from.startsWith('$'))
  );
}

/**
 * Why a check failed, in words that hold nothing from the answer itself, only what was
 * checked: an answer can hold a token, and reasons are stored and shown.
 */
function failedChecks(results: { what: string; ok: boolean }[], status: number): string {
  const failed = results.filter((result) => !result.ok).map((result) => result.what);
  return failed.length === 1 && failed[0] === 'status'
    ? `it answered ${status}`
    : `${failed.join(', ')} did not match`;
}

/** Runs of a flow as the unit a load repeats. */
export function flowUnit(
  flow: LoadFlow,
  options: LoadOptions,
  tally: Tally,
  lookup: LookupFunction | undefined,
): LoadUnit & { close(): void } {
  const slots = 'vus' in options.model ? options.model.vus : options.model.maxVus;
  const agents = new Map<string, http.Agent>();
  const agentFor = (url: URL): http.Agent => {
    let agent = agents.get(url.origin);
    if (!agent) {
      agent =
        url.protocol === 'https:'
          ? new https.Agent({
              keepAlive: true,
              maxSockets: slots,
              rejectUnauthorized: flow.tls?.insecure !== true,
              ...(flow.tls?.ca ? { ca: flow.tls.ca } : {}),
              servername: serverNameOf(url),
            })
          : new http.Agent({ keepAlive: true, maxSockets: slots });
      agents.set(url.origin, agent);
    }
    return agent;
  };
  const inflight = new Set<http.ClientRequest>();
  /** Calls cut off by a cancel, so they are not taken for failures. */
  const cutOff = new WeakSet<http.ClientRequest>();
  const stopping = new AbortController();
  let busy = 0;

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      if (stopping.signal.aborted) {
        resolve();
        return;
      }
      const done = () => {
        clearTimeout(timer);
        stopping.signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      stopping.signal.addEventListener('abort', done, { once: true });
    });

  const send = (request: HttpRequest, keepBody: boolean) =>
    new Promise<Sent>((resolve) => {
      const url = new URL(request.url);
      const client = url.protocol === 'https:' ? https : http;
      let settled = false;
      let timedOut = false;
      const { body } = request;
      const given = request.headers ?? {};
      const headers =
        body !== undefined &&
        !Object.keys(given).some((name) => name.toLowerCase() === 'content-length')
          ? { ...given, 'content-length': String(Buffer.byteLength(body)) }
          : given;
      const finish = (sent: Sent) => {
        if (settled) return;
        settled = true;
        inflight.delete(req);
        resolve(sent);
      };
      const req = client.request(
        url,
        {
          agent: agentFor(url),
          method: request.method,
          headers,
          timeout: options.timeoutMs ?? 30_000,
          ...(lookup ? { lookup } : {}),
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (keepBody && size <= BODY_LIMIT) chunks.push(chunk);
          });
          res.on('end', () => {
            const kept: Record<string, string | string[]> = {};
            for (const [name, value] of Object.entries(res.headers)) {
              if (value !== undefined) kept[name] = value;
            }
            finish({
              status: res.statusCode ?? 0,
              headers: kept,
              ...(keepBody && size <= BODY_LIMIT ? { body: Buffer.concat(chunks) } : {}),
              tooBig: keepBody && size > BODY_LIMIT,
            });
          });
          res.on('error', () => finish({ status: 'network' }));
        },
      );
      req.on('timeout', () => {
        timedOut = true;
        req.destroy(new Error('timed out'));
      });
      req.on('error', () =>
        finish({ status: cutOff.has(req) ? 'cancelled' : timedOut ? 'timeout' : 'network' }),
      );
      inflight.add(req);
      if (body !== undefined) req.write(body);
      req.end();
    });

  const stepSecond = (second: LoadSecond, id: string): StepSecond => {
    second.steps ??= {};
    second.steps[id] ??= { done: 0, errors: 0, latencies: [], statuses: {} };
    return second.steps[id];
  };

  const callStep = async (
    step: LoadCallStep,
    saved: Record<string, Record<string, unknown>>,
  ): Promise<StepOutcome> => {
    let request: HttpRequest;
    try {
      const parts = fillHoles(step.parts, step.holes, { steps: saved }) as CallParts;
      request = withAuth(assembleRequest(step.method, parts), step.auth);
      refuseHostHeader(request.headers);
    } catch (error) {
      if (error instanceof FillError || error instanceof CallError)
        return { failure: error.message };
      return { failure: 'it could not be put together' };
    }
    // The host was checked before the load: a filled-in path must not lead anywhere else.
    const host = new URL(request.url).host;
    if (host !== step.host) return { failure: `it would have gone to ${host}, not ${step.host}` };
    const keepBody = readsBody(step);
    const deadline = step.until ? performance.now() + step.until.timeoutMs : 0;
    for (;;) {
      const started = performance.now();
      const answer = await send(request, keepBody);
      const now = performance.now();
      const stats = stepSecond(tally.at(now), step.id);
      const code = String(answer.status);
      stats.statuses[code] = (stats.statuses[code] ?? 0) + 1;
      if (answer.status === 'cancelled') return { cancelled: true };
      stats.done++;
      stats.latencies.push(now - started);
      if (typeof answer.status !== 'number') {
        stats.errors++;
        return { failure: answer.status === 'timeout' ? 'it timed out' : 'it got no answer' };
      }
      if (answer.status >= 400) stats.errors++;
      if (answer.tooBig) return { failure: 'its answer was over 256 kB, too big to check' };
      const checked = {
        status: answer.status,
        headers: answer.headers,
        ...(answer.body ? { text: answer.body.toString('utf8') } : {}),
        durationMs: now - started,
      };
      if (step.until && !evaluateExpect(step.until.expect, checked).every((check) => check.ok)) {
        if (performance.now() + step.until.intervalMs > deadline) {
          return { failure: 'it did not answer as expected in time' };
        }
        await pause(step.until.intervalMs);
        if (stopping.signal.aborted) return { cancelled: true };
        continue;
      }
      if (step.expect) {
        const results = evaluateExpect(step.expect, checked);
        if (!results.every((result) => result.ok)) {
          return { failure: failedChecks(results, answer.status) };
        }
      } else if (answer.status >= 400) {
        return { failure: `it answered ${answer.status}` };
      }
      if (!step.extract) return {};
      const { values } = extractAll(step.extract, {
        status: answer.status,
        headers: answer.headers,
        body: answer.body ?? new Uint8Array(),
      });
      const missing = Object.keys(step.extract).filter((name) => !Object.hasOwn(values, name));
      if (missing.length > 0) return { failure: `it did not give ${missing.join(', ')}` };
      return { extracted: values };
    }
  };

  return {
    get busy() {
      return busy;
    },
    async run(due) {
      tally.at(performance.now()).sent++;
      busy++;
      const saved: Record<string, Record<string, unknown>> = {};
      let failure: string | undefined;
      let cancelled = false;
      try {
        for (const step of flow.steps) {
          if (stopping.signal.aborted) {
            cancelled = true;
            break;
          }
          if (step.kind === 'wait') {
            await pause(step.ms);
            continue;
          }
          const outcome = await callStep(step, saved);
          if (outcome.cancelled) {
            cancelled = true;
            break;
          }
          if (outcome.failure !== undefined) {
            failure = `${step.id}: ${outcome.failure}`;
            break;
          }
          if (outcome.extracted) saved[step.id] = outcome.extracted;
        }
      } finally {
        busy--;
      }
      const now = performance.now();
      const second = tally.at(now);
      const ended = cancelled ? 'cancelled' : failure === undefined ? 'passed' : 'failed';
      second.statuses[ended] = (second.statuses[ended] ?? 0) + 1;
      if (cancelled) return;
      second.done++;
      second.latencies.push(now - due);
      if (failure !== undefined) {
        second.errors++;
        second.failures ??= {};
        const known = Object.hasOwn(second.failures, failure);
        const reason = known || Object.keys(second.failures).length < REASONS ? failure : 'other';
        second.failures[reason] = (second.failures[reason] ?? 0) + 1;
      }
    },
    cut() {
      stopping.abort();
      for (const req of inflight) {
        cutOff.add(req);
        req.destroy(new Error('cancelled'));
      }
    },
    close() {
      for (const agent of agents.values()) agent.destroy();
    },
  };
}

/**
 * Runs a flow again and again for the whole duration, on the schedule its model sets (see
 * `runSchedule`), and reports every second: runs started, ended and failed, how long each run
 * took from when it was due, and each step's own calls.
 */
export async function generateFlowLoad(
  flow: LoadFlow,
  options: LoadOptions,
  onSecond: (second: LoadSecond) => void,
  signal?: AbortSignal,
  /** How host names are looked up: the runner's guard, which refuses metadata addresses. */
  lookup?: LookupFunction,
): Promise<LoadResult> {
  if (!flow.steps.some((step) => step.kind === 'call')) {
    throw new Error('A flow load needs at least one call step.');
  }
  const tally = new Tally(onSecond);
  const unit = flowUnit(flow, options, tally, lookup);
  try {
    const { cancelled, durationMs } = await runSchedule(unit, tally, options, signal);
    return { seconds: tally.finish(), cancelled, durationMs };
  } finally {
    unit.close();
  }
}
