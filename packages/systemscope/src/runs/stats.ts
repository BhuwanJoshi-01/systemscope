import {
  type Budget,
  defaultBudget,
  type Graph,
  type RunRecord,
  type SpeedStat,
  type StatsPayload,
  summarize,
  toMs,
  verdict,
} from '@systemscope/spec';

/** Timings kept for each part and endpoint: enough for a steady p95, few enough to move on. */
export const STAT_SAMPLES = 200;
/** A latency test speaks for its endpoint for this long; after that, recent calls do. */
export const LATENCY_TEST_FRESH_MS = 60 * 60 * 1000;

interface Series {
  samples: number[];
  at: string;
}

interface Summary {
  count: number;
  p50: number;
  p95: number;
  at: string;
}

const key = (env: string, kind: 'node' | 'endpoint', id: string) => JSON.stringify([env, kind, id]);

/**
 * How fast each part and endpoint has been lately, per environment. A part's speed is how fast
 * it answers its health check; an endpoint's is how fast its calls are answered, or what its
 * last latency test measured, which times many calls. Only answers that passed are timed: a
 * failure says nothing about speed.
 */
export class StatsBook {
  readonly #series = new Map<string, Series>();
  readonly #latency = new Map<string, Summary>();

  /** Adds the timings of a finished run. */
  record(run: RunRecord): void {
    const at = run.finishedAt ?? run.startedAt;
    for (const step of run.steps) {
      if (step.latency && step.endpoint) {
        // A latency test over budget still measured the speed; only one that timed nothing did not.
        if (step.latency.count > 0) {
          const { count, p50, p95 } = step.latency;
          this.#latency.set(key(run.env, 'endpoint', step.endpoint), { count, p50, p95, at });
        }
        continue;
      }
      if (step.status !== 'passed') continue;
      if (step.probe && step.node) {
        this.#push(key(run.env, 'node', step.node), step.probe.ms, at);
        continue;
      }
      const total = step.response?.timings?.total;
      if (step.endpoint && typeof total === 'number') {
        this.#push(key(run.env, 'endpoint', step.endpoint), total, at);
      }
    }
  }

  #push(id: string, ms: number, at: string): void {
    const series = this.#series.get(id) ?? { samples: [], at };
    series.samples.push(ms);
    if (series.samples.length > STAT_SAMPLES)
      series.samples.splice(0, series.samples.length - STAT_SAMPLES);
    series.at = at;
    this.#series.set(id, series);
  }

  /** The recent speed of every part and endpoint in one environment, each against its budget. */
  payload(env: string, graph: Graph, now: Date = new Date()): StatsPayload {
    const nodes: StatsPayload['nodes'] = {};
    for (const node of graph.nodes.values()) {
      const series = this.#series.get(key(env, 'node', node.id));
      if (!series) continue;
      const budget = node.node.health?.budget ?? defaultBudget(node.kind, node.node.budget);
      nodes[node.id] = fromSeries(series, 'health checks', budget);
    }
    const endpoints: StatsPayload['endpoints'] = {};
    for (const entry of graph.endpoints.values()) {
      const node = graph.nodes.get(entry.node);
      const budget =
        entry.endpoint.budget ?? (node ? defaultBudget(node.kind, node.node.budget) : undefined);
      const measured = this.#latency.get(key(env, 'endpoint', entry.ref));
      const series = this.#series.get(key(env, 'endpoint', entry.ref));
      if (measured && now.getTime() - Date.parse(measured.at) < LATENCY_TEST_FRESH_MS) {
        endpoints[entry.ref] = judged({ ...measured, source: 'latency test' }, budget);
      } else if (series) {
        endpoints[entry.ref] = fromSeries(series, 'calls', budget);
      } else if (measured) {
        endpoints[entry.ref] = judged({ ...measured, source: 'latency test' }, budget);
      }
    }
    return { env, nodes, endpoints };
  }
}

function fromSeries(
  series: Series,
  source: SpeedStat['source'],
  budget: Budget | undefined,
): SpeedStat {
  const { count, p50, p95 } = summarize(series.samples);
  return judged({ count, p50, p95, source, at: series.at }, budget);
}

/** Adds the budget's p95 and how the measured p95 compares with it. */
function judged(
  stat: Omit<SpeedStat, 'budget' | 'verdict'>,
  budget: Budget | undefined,
): SpeedStat {
  if (budget?.p95 === undefined) return stat;
  const limit = toMs(budget.p95);
  return { ...stat, budget: limit, verdict: verdict(stat.p95, limit) };
}
