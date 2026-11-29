import { randomUUID } from 'node:crypto';
import {
  collectPlaceholders,
  type Placeholder,
  renderDeep,
  type SecretSource,
  type TemplateFn,
} from '@systemscope/spec';

/** Placeholders that could not be filled in, all listed. */
export class RenderError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join(' '));
    this.name = 'RenderError';
    this.problems = problems;
  }
}

export interface RenderContext {
  /** `${vars.name}`: the manifest's vars, with the environment's on top. */
  vars: Readonly<Record<string, unknown>>;
  /** `${steps.id.name}`: values saved by earlier steps of a flow. */
  steps?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** `${name}`: values saved by a sign-in or by this step's own extract. */
  values?: Readonly<Record<string, unknown>>;
  /** Resolves `${env:…}`, `${file:…}` and `${totp:…}`. Only the runner can. */
  secret: (source: SecretSource) => Promise<string>;
  now?: () => Date;
  uuid?: () => string;
}

/** The value of a function such as `${uuid()}`, made fresh each time it is asked for. */
export function fnValue(fn: TemplateFn, now: () => Date, uuid: () => string): unknown {
  switch (fn) {
    case 'uuid':
      return uuid();
    case 'now':
      return now().toISOString();
    case 'timestamp':
      return now().getTime();
    case 'randomEmail':
      return `ss-${uuid().slice(0, 8)}@example.com`;
  }
}

/** Why a value saved by a flow step is missing, as the flow runner says it. */
export function missingStepValue(
  steps: RenderContext['steps'],
  placeholder: { step: string; name: string; raw: string },
): string | undefined {
  const saved = steps?.[placeholder.step];
  if (saved && Object.hasOwn(saved, placeholder.name)) return undefined;
  return saved
    ? `Step ${placeholder.step} did not save ${placeholder.name}.`
    : `Step ${placeholder.step} has not run yet, so ${placeholder.raw} has no value.`;
}

/**
 * Checks every placeholder's syntax and resolves the secrets among them, one at a time and each
 * only once (a TOTP code must never be asked for twice). Then gives back what fills in each
 * placeholder; what cannot be filled in goes into `problems`.
 */
export async function resolverFor(
  value: unknown,
  ctx: RenderContext,
  problems: string[],
): Promise<(placeholder: Placeholder) => unknown> {
  const found = collectPlaceholders(value, (_path, error) => problems.push(error.message));
  if (problems.length > 0) throw new RenderError(problems);

  const secrets = new Map<string, string>();
  for (const { placeholder } of found) {
    if (placeholder.type === 'secret' && !secrets.has(placeholder.raw)) {
      secrets.set(placeholder.raw, await ctx.secret(placeholder.source));
    }
  }

  const now = ctx.now ?? (() => new Date());
  const uuid = ctx.uuid ?? randomUUID;
  return (placeholder: Placeholder): unknown => {
    switch (placeholder.type) {
      case 'secret':
        return secrets.get(placeholder.raw);
      case 'vars':
        if (Object.hasOwn(ctx.vars, placeholder.name)) return ctx.vars[placeholder.name];
        problems.push(`There is no variable vars.${placeholder.name} in this environment.`);
        return '';
      case 'step': {
        const missing = missingStepValue(ctx.steps, placeholder);
        if (missing === undefined) return ctx.steps?.[placeholder.step]?.[placeholder.name];
        problems.push(missing);
        return '';
      }
      case 'var':
        if (ctx.values && Object.hasOwn(ctx.values, placeholder.name)) {
          return ctx.values[placeholder.name];
        }
        problems.push(
          `${placeholder.raw} has no value yet; it comes from a sign-in step or an extract.`,
        );
        return '';
      case 'fn':
        return fnValue(placeholder.fn, now, uuid);
    }
  };
}

/**
 * Fills in every placeholder inside a JSON-like value. Secrets are resolved first, one at a time
 * and each only once (a TOTP code must never be asked for twice), then the value is rendered.
 * A string that is exactly one placeholder keeps its value's type, so `${vars.port}` stays a
 * number. Everything that cannot be filled in is reported together.
 */
export async function render(value: unknown, ctx: RenderContext): Promise<unknown> {
  const problems: string[] = [];
  const resolve = await resolverFor(value, ctx, problems);
  const result = renderDeep(value, resolve);
  if (problems.length > 0) throw new RenderError(problems);
  return result;
}
