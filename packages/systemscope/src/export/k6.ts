import {
  type AuthProfile,
  type Budget,
  defaultBudget,
  type Graph,
  limitWarning,
  type Manifest,
  type Matcher,
  type Placeholder,
  parseTemplate,
  resolveEndpointRef,
  runBudget,
  type StatusMatcher,
  toMs,
  toShare,
  UNTIL_INTERVAL_MS,
  untilTries,
} from '@systemscope/spec';
import { CallError, planCall } from '../engine/build-request.ts';

/** A k6 script for some load tests, and what could not be carried over into it. */
export interface K6Export {
  script: string;
  /** Things the script leaves out or approximates, in plain words. */
  notes: string[];
}

type LoadTest = Extract<NonNullable<Manifest['tests']>[string], { type: 'load' }>;

/** A budget fails a test only past its warning band, as SystemScope judges it. */
const WARNING_BAND = 1.25;

// Everything written into the script from a manifest goes through one of these three, so that no
// name, path or value can end a string or a comment early and become code of its own.

/** A JavaScript string literal. */
const js = (value: string) =>
  JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

/**
 * Text for inside a template literal. Every `$` is escaped, not only those before a `{`: pieces
 * escaped apart can meet, and a `$` at the end of one before a `{` at the start of the next would
 * make a placeholder.
 */
const templateText = (value: string) =>
  value
    .replace(/[\\`$]/g, (c) => `\\${c}`)
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

/** Text for a `//` comment: on one line, whatever it holds. */
const comment = (value: string) => value.replace(/[\r\n\u2028\u2029]+/g, ' ');

/** Turns a manifest's placeholders into JavaScript for k6, collecting what it reads from outside. */
class Writer {
  readonly env = new Set<string>();
  readonly notes = new Set<string>();
  readonly vars: Record<string, unknown>;
  usesEncoding = false;
  /** A load of a whole flow was written: it needs `sleep` and the runs_failed rate. */
  usesFlows = false;
  /** While a flow's function is written: the variable where its steps save values. */
  steps: string | undefined;

  constructor(vars: Record<string, unknown>) {
    this.vars = vars;
  }

  /** The name of a k6 variable for a secret k6 cannot read itself, such as a file. */
  #outside(raw: string, hint: string): string {
    const name =
      raw
        .replace(/[^A-Za-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .toUpperCase() || 'VALUE';
    this.env.add(name);
    this.notes.add(`${raw} cannot be read by k6: pass it with -e ${name}=… (${hint}).`);
    return `__ENV.${name}`;
  }

  /**
   * A JavaScript expression for one placeholder. `session` is where a sign-in keeps the values it
   * saved; a call outside a sign-in has none.
   */
  placeholder(token: Placeholder, session: string | undefined): string {
    switch (token.type) {
      case 'secret':
        if (token.source.kind === 'env') {
          this.env.add(token.source.name);
          return `__ENV.${token.source.name}`;
        }
        return this.#outside(
          token.raw,
          token.source.kind === 'totp' ? 'a one-time code' : 'read from a file',
        );
      case 'vars': {
        const value = this.vars[token.name];
        return typeof value === 'string' ? js(value) : JSON.stringify(value ?? '');
      }
      case 'var':
        if (session) return `${session}.${token.name}`;
        this.notes.add(`${token.raw} has no value outside a sign-in, so it is left empty.`);
        return '""';
      case 'step':
        if (this.steps) return `${this.steps}[${js(token.step)}][${js(token.name)}]`;
        this.notes.add(`${token.raw}: values from flow steps are not exported.`);
        return '""';
      case 'fn':
        return token.fn === 'now'
          ? 'new Date().toISOString()'
          : token.fn === 'timestamp'
            ? 'Date.now()'
            : token.fn === 'randomEmail'
              ? '`user-${__VU}-${__ITER}@example.com`'
              : '`${__VU}-${__ITER}-${Date.now()}`';
    }
  }

  /** A string with placeholders as the inside of a template literal. */
  template(input: string, session: string | undefined): string {
    return parseTemplate(input)
      .map((token) =>
        token.type === 'text'
          ? templateText(token.value)
          : `\${${this.placeholder(token, session)}}`,
      )
      .join('');
  }

  /** A string with placeholders as JavaScript: plain text quoted, a lone placeholder as is. */
  text(input: string, session: string | undefined): string {
    const tokens = parseTemplate(input);
    const only = tokens.length === 1 ? tokens[0] : undefined;
    if (only && only.type !== 'text') return this.placeholder(only, session);
    if (tokens.every((token) => token.type === 'text')) return js(input);
    return `\`${this.template(input, session)}\``;
  }

  /** Any value as JavaScript source, with placeholders in its strings. */
  value(input: unknown, session: string | undefined): string {
    if (typeof input === 'string') return this.text(input, session);
    if (Array.isArray(input)) {
      return `[${input.map((item) => this.value(item, session)).join(', ')}]`;
    }
    if (input !== null && typeof input === 'object') {
      const entries = Object.entries(input).map(
        ([key, item]) => `${js(key)}: ${this.value(item, session)}`,
      );
      return `{ ${entries.join(', ')} }`;
    }
    return JSON.stringify(input ?? null);
  }

  /** What a string always comes to when it holds only text and `vars`, which never change. */
  #fixed(input: string): string | undefined {
    let out = '';
    for (const token of parseTemplate(input)) {
      if (token.type === 'text') out += token.value;
      else if (token.type === 'vars') {
        const value = this.vars[token.name];
        out +=
          typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value ?? '');
      } else return undefined;
    }
    return out;
  }

  /** A path parameter or query value for inside a URL template, encoded. */
  uriPart(input: unknown, session: string | undefined): string {
    if (typeof input === 'number' || typeof input === 'boolean') {
      return encodeURIComponent(String(input));
    }
    const fixed = typeof input === 'string' ? this.#fixed(input) : undefined;
    if (fixed !== undefined) return encodeURIComponent(fixed);
    const value = this.value(input, session);
    return typeof input === 'object' && input !== null
      ? `\${encodeURIComponent(JSON.stringify(${value}))}`
      : `\${encodeURIComponent(${value})}`;
  }
}

/** `$.data.token` as the path k6's `res.json()` takes: `data.token`. */
function jsonPath(path: string): string {
  return path
    .replace(/^\$\.?/, '')
    .replace(/\[(\d+)\]/g, '.$1')
    .replace(/\['([^']+)'\]/g, '.$1');
}

/** A header name as k6 gives response headers: `x-request-id` is `X-Request-Id`. */
const canonical = (name: string) =>
  name
    .toLowerCase()
    .replace(/(^|-)([a-z])/g, (_whole, dash: string, c: string) => dash + c.toUpperCase());

/** Where an `extract` source is read from a k6 answer, as JavaScript. */
function readFrom(res: string, source: string): string {
  if (source.startsWith('header:')) return `${res}.headers[${js(canonical(source.slice(7)))}]`;
  if (source.startsWith('cookie:'))
    return `(${res}.cookies[${js(source.slice(7))}] || [{}])[0].value`;
  if (source === 'status') return `${res}.status`;
  return `${res}.json(${js(jsonPath(source))})`;
}

/** A plain value from a manifest as JavaScript: strings quoted safely. */
const literal = (value: unknown) =>
  typeof value === 'string' ? js(value) : JSON.stringify(value ?? null);

const isScalar = (value: unknown) => value === null || typeof value !== 'object';

/** A status matcher as a JavaScript condition on `status`. */
function statusCondition(matcher: StatusMatcher, status: string): string {
  if (typeof matcher === 'number') return `${status} === ${matcher}`;
  if (Array.isArray(matcher)) return `${JSON.stringify(matcher)}.includes(${status})`;
  return `Math.floor(${status} / 100) === ${Number(matcher[0])}`;
}

/**
 * A body matcher as a JavaScript condition on `value`, or undefined when k6 cannot say it as
 * simply: plain values and eq, ne, gt, gte, lt, lte, in and exists can be, the rest cannot.
 */
function matcherCondition(matcher: Matcher, value: string): string | undefined {
  if (isScalar(matcher)) return `${value} === ${literal(matcher)}`;
  const parts: string[] = [];
  for (const [op, operand] of Object.entries(matcher as Record<string, unknown>)) {
    if (operand === undefined) continue;
    if (op === 'eq' || op === 'ne') {
      if (!isScalar(operand)) return undefined;
      parts.push(`${value} ${op === 'eq' ? '===' : '!=='} ${literal(operand)}`);
    } else if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
      if (typeof operand !== 'number') return undefined;
      const sign = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[op];
      parts.push(`${value} ${sign} ${operand}`);
    } else if (op === 'in') {
      if (!Array.isArray(operand) || !operand.every(isScalar)) return undefined;
      parts.push(`[${operand.map(literal).join(', ')}].includes(${value})`);
    } else if (op === 'exists') {
      parts.push(`${value} ${operand ? '!==' : '==='} undefined`);
    } else return undefined;
  }
  return parts.length > 0 ? parts.join(' && ') : 'true';
}

interface Request {
  method: string;
  /** A template literal. */
  url: string;
  headers: Record<string, string>;
  body?: string;
}

type Parts = ReturnType<typeof planCall>['parts'];

/** The request of one call, as JavaScript: URL, headers and body. */
function request(
  writer: Writer,
  parts: Parts,
  method: string,
  owner: string,
  session: string | undefined,
): Request {
  // Placeholders first, then path parameters in what is left, as the runner fills them in.
  let path = '';
  for (const token of parseTemplate(parts.path)) {
    if (token.type !== 'text') {
      path += `\${encodeURIComponent(${writer.placeholder(token, session)})}`;
      continue;
    }
    let last = 0;
    for (const match of token.value.matchAll(/\{([^}]+)\}/g)) {
      path += templateText(token.value.slice(last, match.index));
      const name = match[1] as string;
      const value = parts.params[name];
      if (value === undefined || value === null || value === '') {
        writer.notes.add(`${owner}: {${name}} has no value; set it under params.`);
        path += templateText(match[0]);
      } else path += writer.uriPart(value, session);
      last = match.index + match[0].length;
    }
    path += templateText(token.value.slice(last));
  }
  const query = Object.entries(parts.query).flatMap(([name, value]) =>
    (Array.isArray(value) ? value : [value]).map(
      (item) => `${encodeURIComponent(name)}=${writer.uriPart(item, session)}`,
    ),
  );
  const base = writer.template(parts.base.replace(/\/+$/, ''), session);
  const url = `\`${base}${path}${query.length > 0 ? `?${query.join('&')}` : ''}\``;
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(parts.headers)) {
    headers[name] = writer.text(value, session);
  }
  let body: string | undefined;
  if (parts.body !== undefined) {
    if (typeof parts.body === 'string') body = writer.text(parts.body, session);
    else {
      body = `JSON.stringify(${writer.value(parts.body, session)})`;
      if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = js('application/json');
      }
    }
  }
  return { method, url, headers, ...(body !== undefined ? { body } : {}) };
}

const headerObject = (headers: Record<string, string>) => {
  const entries = Object.entries(headers).map(([name, value]) => `${js(name)}: ${value}`);
  return entries.length > 0 ? `{ ${entries.join(', ')} }` : '{}';
};

interface SignIn {
  /** Lines of `setup()`. */
  setup: string[];
  /** Headers every call made as this profile carries, as JavaScript. */
  headers: Record<string, string>;
}

/** The k6 code that signs in with a profile, once, in `setup()`, and what each call then sends. */
function signIn(
  writer: Writer,
  manifest: Manifest,
  graph: Graph,
  env: string,
  id: string,
  profile: AuthProfile,
): SignIn {
  const session = `session[${js(id)}]`;
  const secret = (value: string) => writer.text(value, undefined);
  switch (profile.type) {
    case 'bearer':
      return { setup: [], headers: { Authorization: `\`Bearer \${${secret(profile.token)}}\`` } };
    case 'apiKey':
      if (profile.in === 'query') {
        writer.notes.add(
          `The ${id} key goes in the query: add ${profile.name} to each call's query by hand.`,
        );
        return { setup: [], headers: {} };
      }
      return {
        setup: [],
        headers:
          profile.in === 'header'
            ? { [profile.name]: secret(profile.value) }
            : { Cookie: `\`${templateText(profile.name)}=\${${secret(profile.value)}}\`` },
      };
    case 'basic':
      writer.usesEncoding = true;
      return {
        setup: [],
        headers: {
          Authorization: `\`Basic \${encoding.b64encode(\`\${${secret(profile.username)}}:\${${secret(profile.password)}}\`)}\``,
        },
      };
    case 'cookie':
      return {
        setup: [],
        headers: { Cookie: `\`${templateText(profile.name)}=\${${secret(profile.value)}}\`` },
      };
    case 'oauth2': {
      const form = [
        `grant_type: "client_credentials"`,
        `client_id: ${secret(profile.clientId)}`,
        `client_secret: ${secret(profile.clientSecret)}`,
        ...(profile.scope ? [`scope: ${secret(profile.scope)}`] : []),
      ];
      return {
        setup: [
          `  // ${comment(id)}: OAuth 2 client credentials.`,
          '  {',
          `    const res = http.post(${secret(profile.tokenUrl)}, { ${form.join(', ')} });`,
          `    check(res, { ${js(`${id} signs in`)}: (r) => r.status === 200 });`,
          `    ${session} = { token: res.json("access_token") };`,
          '  }',
        ],
        headers: { Authorization: `\`Bearer \${${session}.token}\`` },
      };
    }
    case 'login': {
      const lines = [
        `  // ${comment(id)}: signs in once; every virtual user shares the session.`,
        `  ${session} = {};`,
      ];
      const jar = 'cookieJar' in profile.apply;
      for (const [index, step] of profile.steps.entries()) {
        const res = `res${index + 1}`;
        let planned: ReturnType<typeof planCall>;
        try {
          planned = planCall(graph, manifest, env, {
            endpoint: step.call,
            ...(step.params ? { params: step.params } : {}),
            ...(step.query ? { query: step.query } : {}),
            ...(step.headers ? { headers: step.headers } : {}),
            ...(step.body !== undefined ? { body: step.body } : {}),
            auth: 'none',
          });
        } catch (error) {
          writer.notes.add(`${id}: ${(error as Error).message}`);
          break;
        }
        const call = request(writer, planned.parts, planned.method, id, session);
        if (jar && index > 0) call.headers.Cookie = `${session}.cookie`;
        lines.push(
          '  {',
          `    const ${res} = http.request(${js(call.method)}, ${call.url}, ${call.body ?? 'null'}, { headers: ${headerObject(call.headers)} });`,
          `    check(${res}, { ${js(`${id} step ${index + 1} answers below 400`)}: (r) => r.status < 400 });`,
        );
        for (const [name, source] of Object.entries(step.extract ?? {})) {
          lines.push(`    ${session}.${name} = ${readFrom(res, source)};`);
        }
        if (jar) {
          lines.push(
            `    const cookies = Object.keys(${res}.cookies).map((name) => \`\${name}=\${${res}.cookies[name][0].value}\`);`,
            `    ${session}.cookie = [${session}.cookie, ...cookies].filter(Boolean).join("; ");`,
          );
        }
        lines.push('  }');
      }
      const headers: Record<string, string> =
        'cookieJar' in profile.apply
          ? { Cookie: `${session}.cookie` }
          : { [profile.apply.header]: writer.text(profile.apply.value, session) };
      return { setup: lines, headers };
    }
  }
}

/** k6's scenario for a load profile: an arrival rate, or virtual users, with any ramp-up. */
function scenario(test: LoadTest, exec: string): string {
  const { profile } = test;
  const duration = toMs(profile.duration);
  const ramp = profile.rampUp ? Math.min(toMs(profile.rampUp), duration) : 0;
  const stages = (target: number) =>
    `stages: [${[
      `{ target: ${target}, duration: "${ramp / 1000}s" }`,
      ...(duration > ramp
        ? [`{ target: ${target}, duration: "${(duration - ramp) / 1000}s" }`]
        : []),
    ].join(', ')}]`;
  if (profile.rps !== undefined) {
    // Unless the test says how many calls may be in flight, each may take up to a second.
    const slots = profile.maxVus ?? Math.max(10, Math.ceil(profile.rps));
    return ramp > 0
      ? `{ executor: "ramping-arrival-rate", exec: ${js(exec)}, startRate: 0, timeUnit: "1s", preAllocatedVUs: ${slots}, maxVUs: ${slots}, ${stages(profile.rps)} }`
      : `{ executor: "constant-arrival-rate", exec: ${js(exec)}, rate: ${profile.rps}, timeUnit: "1s", duration: "${duration / 1000}s", preAllocatedVUs: ${slots}, maxVUs: ${slots} }`;
  }
  const vus = profile.vus ?? 1;
  return ramp > 0
    ? `{ executor: "ramping-vus", exec: ${js(exec)}, startVUs: 0, ${stages(vus)} }`
    : `{ executor: "constant-vus", exec: ${js(exec)}, vus: ${vus}, duration: "${duration / 1000}s" }`;
}

/**
 * k6 thresholds that pass and fail as SystemScope would: a test's own thresholds are hard limits,
 * an endpoint's budget fails only past its warning band, and without an error rate any failed
 * call fails the test.
 */
function thresholds(
  id: string,
  budget: Budget | undefined,
  strict: boolean,
  /** What is timed and what fails: calls, or for a flow, whole runs. */
  metrics = { timing: 'http_req_duration', failing: 'http_req_failed' },
): string[] {
  const band = strict ? 1 : WARNING_BAND;
  const timing = (['p50', 'p95', 'p99'] as const).flatMap((key) => {
    const limit = budget?.[key];
    return limit === undefined
      ? []
      : [js(`p(${key.slice(1)})<=${Math.round(toMs(limit) * band * 1000) / 1000}`)];
  });
  const errors = budget?.errorRate !== undefined ? `rate<=${toShare(budget.errorRate)}` : 'rate==0';
  return [
    ...(timing.length > 0
      ? [`    ${js(`${metrics.timing}{scenario:${id}}`)}: [${timing.join(', ')}],`]
      : []),
    `    ${js(`${metrics.failing}{scenario:${id}}`)}: [${js(errors)}],`,
  ];
}

/** What a load of a whole flow adds to the script. */
interface FlowLoad {
  exec: string;
  limits: string[];
  lines: string[];
}

/**
 * A load of a whole flow as a k6 function: each run goes through every step in order, saving
 * what steps extract for the steps after them, polling `until` as the runner does, and stopping
 * at the first step that does not answer as expected. Runs are timed by k6's own
 * `iteration_duration`, and failed runs counted in a `runs_failed` rate, so thresholds judge
 * runs as SystemScope does.
 */
function flowLoad(
  writer: Writer,
  manifest: Manifest,
  graph: Graph,
  env: string,
  id: string,
  test: LoadTest,
  signIns: (auth: string) => SignIn | undefined,
): FlowLoad | undefined {
  const name = test.flow ?? '';
  const flow = manifest.flows?.[name];
  if (!flow) {
    writer.notes.add(`${id}: there is no flow ${name}.`);
    return undefined;
  }
  const exec = `run_${id.replace(/[^A-Za-z0-9_]/g, '_')}`;
  const lines = [
    '',
    `// ${comment(`${id}: every step of the ${name} flow, in order`)}`,
    `export function ${exec}(session) {`,
    '  const steps = {};',
    '  let res;',
  ];
  const failed = '{ runsFailed.add(1); return; }';
  writer.steps = 'steps';
  try {
    for (const [index, step] of flow.steps.entries()) {
      // A hop happens inside the system: a run calls nothing for it.
      if ('hop' in step) continue;
      if ('wait' in step) {
        lines.push(`  sleep(${toMs(step.wait) / 1000});`);
        continue;
      }
      const stepId = step.id ?? `step-${index + 1}`;
      let planned: ReturnType<typeof planCall>;
      let call: Request;
      try {
        planned = planCall(graph, manifest, env, {
          endpoint: step.call,
          ...(step.params ? { params: step.params } : {}),
          ...(step.query ? { query: step.query } : {}),
          ...(step.headers ? { headers: step.headers } : {}),
          ...(step.body !== undefined ? { body: step.body } : {}),
          ...(step.auth ? { auth: step.auth } : {}),
        });
        call = request(writer, planned.parts, planned.method, `${id} step ${stepId}`, undefined);
      } catch (error) {
        writer.notes.add(`${id}: ${(error as Error).message}`);
        return undefined;
      }
      if (planned.auth) {
        const signed = signIns(planned.auth);
        if (!signed) writer.notes.add(`${id}: there is no sign-in profile ${planned.auth}.`);
        else Object.assign(call.headers, signed.headers);
      }
      const params = [
        `headers: ${headerObject(call.headers)}`,
        `tags: { name: ${js(planned.label)} }`,
        ...(test.timeout ? [`timeout: ${toMs(test.timeout)}`] : []),
      ];
      const send = `http.request(${js(call.method)}, ${call.url}, ${call.body ?? 'null'}, { ${params.join(', ')} })`;
      lines.push(`  // ${comment(`${stepId}: ${planned.label}`)}`);
      if (step.until) {
        const until = step.until;
        const conditions = [
          ...(until.status !== undefined ? [statusCondition(until.status, 'res.status')] : []),
          ...Object.entries(until.body ?? {}).flatMap(([path, matcher]) => {
            const condition = matcherCondition(matcher, `res.json(${js(jsonPath(path))})`);
            if (condition === undefined) {
              writer.notes.add(`${id}: step ${stepId} waits for ${path} in a way k6 is not told.`);
              return [];
            }
            return [`(${condition})`];
          }),
        ];
        const interval = until.interval ? toMs(until.interval) : UNTIL_INTERVAL_MS;
        lines.push(
          '  for (let tries = 1; ; tries++) {',
          `    res = ${send};`,
          `    if (${conditions.length > 0 ? conditions.join(' && ') : 'res.status < 400'}) break;`,
          `    if (tries >= ${untilTries(until)}) ${failed}`,
          `    sleep(${interval / 1000});`,
          '  }',
        );
      } else {
        lines.push(`  res = ${send};`);
      }
      const expected =
        step.expect?.status !== undefined
          ? statusCondition(step.expect.status, 'r.status')
          : 'r.status < 400';
      const { status: _status, ...others } = step.expect ?? {};
      if (Object.keys(others).length > 0) {
        writer.notes.add(
          `${id}: step ${stepId} has its status checked in k6, not its other checks.`,
        );
      }
      lines.push(
        `  if (!check(res, { ${js(`${id}: ${stepId} answers as expected`)}: (r) => ${expected} })) ${failed}`,
      );
      if (step.extract) {
        const saved = Object.entries(step.extract).map(
          ([key, source]) => `${js(key)}: ${readFrom('res', source)}`,
        );
        lines.push(`  steps[${js(stepId)}] = { ${saved.join(', ')} };`);
      }
    }
  } finally {
    writer.steps = undefined;
  }
  lines.push('  runsFailed.add(0);', '}');
  writer.usesFlows = true;
  return {
    exec,
    limits: thresholds(
      id,
      runBudget(test.thresholds ?? flow.budget),
      test.thresholds !== undefined,
      { timing: 'iteration_duration', failing: 'runs_failed' },
    ),
    lines,
  };
}

/**
 * Writes load tests as one k6 script for an environment: a scenario per test, thresholds that
 * judge it as SystemScope does, a check on every call, and sign-ins done once in `setup()`.
 * Secrets stay out of the script: k6 reads them from its environment (`-e NAME=…`). What cannot
 * be carried over is said, both in `notes` and at the top of the script.
 */
export function exportK6(
  manifest: Manifest,
  graph: Graph,
  testIds: readonly string[],
  env: string,
): K6Export {
  const environment = manifest.environments?.[env];
  if (!environment) throw new CallError(`There is no environment ${env}.`);
  const writer = new Writer({ ...(manifest.vars ?? {}), ...(environment.vars ?? {}) });
  const scenarios: string[] = [];
  const limits: string[] = [];
  const functions: string[] = [];
  const profiles = new Map<string, SignIn>();

  for (const id of [...new Set(testIds)].sort()) {
    const test = manifest.tests?.[id];
    if (test?.type !== 'load') {
      writer.notes.add(`${id} is not a load test in this manifest, so it is left out.`);
      continue;
    }
    if (!test.target) {
      const written = test.flow
        ? flowLoad(writer, manifest, graph, env, id, test, (auth) => {
            const profile = environment.auth?.[auth] ?? manifest.auth?.[auth];
            if (!profile) return undefined;
            let signed = profiles.get(auth);
            if (!signed) {
              signed = signIn(writer, manifest, graph, env, auth, profile);
              profiles.set(auth, signed);
            }
            return signed;
          })
        : undefined;
      if (!written) {
        if (!test.flow) writer.notes.add(`${id} has neither a target nor a flow.`);
        continue;
      }
      scenarios.push(`    ${js(id)}: ${scenario(test, written.exec)},`);
      limits.push(...written.limits);
      functions.push(...written.lines);
      continue;
    }
    let planned: ReturnType<typeof planCall>;
    try {
      planned = planCall(graph, manifest, env, {
        endpoint: test.target,
        ...(test.params ? { params: test.params } : {}),
        ...(test.query ? { query: test.query } : {}),
        ...(test.headers ? { headers: test.headers } : {}),
        ...(test.body !== undefined ? { body: test.body } : {}),
        ...(test.auth ? { auth: test.auth } : {}),
      });
    } catch (error) {
      writer.notes.add(`${id}: ${(error as Error).message}`);
      continue;
    }
    // Prefixed, so that no test id can take the name of k6's own functions or of an import.
    const exec = `run_${id.replace(/[^A-Za-z0-9_]/g, '_')}`;
    let call: Request;
    try {
      call = request(writer, planned.parts, planned.method, id, undefined);
      if (planned.auth) {
        const profile = environment.auth?.[planned.auth] ?? manifest.auth?.[planned.auth];
        if (!profile) writer.notes.add(`${id}: there is no sign-in profile ${planned.auth}.`);
        else {
          let signed = profiles.get(planned.auth);
          if (!signed) {
            signed = signIn(writer, manifest, graph, env, planned.auth, profile);
            profiles.set(planned.auth, signed);
          }
          Object.assign(call.headers, signed.headers);
        }
      }
    } catch (error) {
      // A placeholder the manifest's validation would have refused: the test is left out.
      writer.notes.add(`${id}: ${(error as Error).message}`);
      continue;
    }
    const entry = resolveEndpointRef(graph, test.target);
    const tooMany = limitWarning(test.profile, entry?.endpoint.limits, planned.label);
    if (tooMany) writer.notes.add(tooMany);
    scenarios.push(`    ${js(id)}: ${scenario(test, exec)},`);
    const node = entry ? graph.nodes.get(entry.node) : undefined;
    limits.push(
      ...thresholds(
        id,
        test.thresholds ??
          entry?.endpoint.budget ??
          (node ? defaultBudget(node.kind, node.node.budget) : undefined),
        test.thresholds !== undefined,
      ),
    );
    const params = [
      `headers: ${headerObject(call.headers)}`,
      `tags: { name: ${js(planned.label)} }`,
      ...(test.timeout ? [`timeout: ${toMs(test.timeout)}`] : []),
    ];
    functions.push(
      '',
      `// ${comment(`${id}: ${planned.label}`)}`,
      `export function ${exec}(session) {`,
      `  const res = http.request(${js(call.method)}, ${call.url}, ${call.body ?? 'null'}, { ${params.join(', ')} });`,
      `  check(res, { "answers below 400": (r) => r.status < 400 });`,
      '}',
    );
  }

  const notes = [...writer.notes];
  const variables = [...writer.env].sort();
  const script = [
    `// k6 script exported by SystemScope from ${comment(manifest.name)}, for the ${comment(env)} environment.`,
    `// Run it with: k6 run${variables.map((name) => ` -e ${name}=…`).join('')} <this file>`,
    ...notes.map((note) => `// Note: ${comment(note)}`),
    `import http from "k6/http";`,
    writer.usesFlows ? `import { check, sleep } from "k6";` : `import { check } from "k6";`,
    ...(writer.usesEncoding ? [`import encoding from "k6/encoding";`] : []),
    ...(writer.usesFlows
      ? [
          `import { Rate } from "k6/metrics";`,
          '',
          '// Runs of a flow that stopped at a step that did not answer as expected.',
          'const runsFailed = new Rate("runs_failed");',
        ]
      : []),
    '',
    'export const options = {',
    '  scenarios: {',
    ...scenarios,
    '  },',
    '  thresholds: {',
    ...limits,
    '  },',
    '};',
    '',
    '// Signs in once; what it returns is given to every call.',
    'export function setup() {',
    '  const session = {};',
    ...[...profiles.keys()].sort().flatMap((id) => profiles.get(id)?.setup ?? []),
    '  return session;',
    '}',
    ...functions,
    '',
  ].join('\n');
  return { script, notes };
}
