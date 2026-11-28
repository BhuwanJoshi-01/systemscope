import { diagnostic, type ManifestPath } from './diagnostics.ts';
import { collectPlaceholders, hasPlaceholders, type Placeholder } from './template.ts';
import type { ValidationRule } from './validate.ts';

/** Patterns that almost always mean a real credential was pasted. */
const STRONG_SECRETS: [RegExp, string][] = [
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/, 'a JSON Web Token'],
  [/\b[sr]k_(?:live|test)_[0-9A-Za-z]{10,}/, 'a Stripe key'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/\bgh[pousr]_[0-9A-Za-z]{30,}/, 'a GitHub token'],
  [/\bxox[abprs]-[0-9A-Za-z-]{10,}/, 'a Slack token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
];

/** Field names whose values are credentials. */
const SECRET_FIELD =
  /^(token|value|password|clientsecret|secret|apikey|authorization|cookie|x-api-key)$/i;

const URL_PASSWORD = /^[a-z][a-z0-9+.-]*:\/\/[^:@/\s]+:([^@/\s]+)@/i;

/** Bits of entropy per character: high for random tokens, low for words. */
export function shannonEntropy(text: string): number {
  const counts = new Map<string, number>();
  for (const c of text) counts.set(c, (counts.get(c) ?? 0) + 1);
  let entropy = 0;
  for (const n of counts.values()) {
    const p = n / text.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** A long, random-looking string with mixed character classes. */
export function looksRandom(text: string): boolean {
  if (text.length < 20 || /\s/.test(text)) return false;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(text)).length;
  return classes >= 3 && shannonEntropy(text) >= 3.5;
}

/** What kind of secret a literal looks like, or undefined. */
export function detectSecretLiteral(value: string, field?: string): string | undefined {
  if (hasPlaceholdersSafe(value)) return undefined;
  for (const [pattern, name] of STRONG_SECRETS) if (pattern.test(value)) return name;
  const password = URL_PASSWORD.exec(value)?.[1];
  if (password && !password.startsWith('${')) return 'a password inside a URL';
  if (field && SECRET_FIELD.test(field)) {
    const token = value.replace(/^(Bearer|Basic|Token)\s+/i, '');
    if (looksRandom(token)) return 'a token';
  }
  return undefined;
}

function hasPlaceholdersSafe(value: string): boolean {
  try {
    return hasPlaceholders(value);
  } catch {
    return false;
  }
}

function walkStrings(
  value: unknown,
  path: ManifestPath,
  visit: (text: string, path: ManifestPath) => void,
) {
  if (typeof value === 'string') visit(value, path);
  else if (Array.isArray(value)) {
    value.forEach((item, i) => {
      walkStrings(item, [...path, i], visit);
    });
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) walkStrings(item, [...path, key], visit);
  }
}

/** Placeholder syntax, secrets in plain fields, unknown vars and hard-coded credentials. */
export const placeholderRule: ValidationRule = (ctx) => {
  const { manifest } = ctx;

  // 1. Syntax everywhere.
  const found = collectPlaceholders(manifest, (path, error) => {
    ctx.report(diagnostic('SS300', path, error.message, { hint: 'Write $${ for a literal "${".' }));
  });

  // 2. Secrets must never go in vars: vars are plain values and are shown in the UI.
  const varSections: [ManifestPath, Record<string, unknown> | undefined][] = [
    [['vars'], manifest.vars],
    ...Object.entries(manifest.environments ?? {}).map(
      ([id, env]) =>
        [['environments', id, 'vars'], env.vars] as [
          ManifestPath,
          Record<string, unknown> | undefined,
        ],
    ),
  ];
  for (const [base, vars] of varSections) {
    for (const { path, placeholder } of collectPlaceholders(vars ?? {})) {
      if (placeholder.type === 'secret') {
        ctx.report(
          diagnostic(
            'SS301',
            [...base, ...path],
            'Secrets cannot go in vars, because vars are shown in the UI.',
            {
              hint: `Use ${placeholder.raw} directly where the value is needed.`,
            },
          ),
        );
      }
    }
  }

  // 3. ${vars.x} must exist somewhere.
  const knownVars = new Set([
    ...Object.keys(manifest.vars ?? {}),
    ...Object.values(manifest.environments ?? {}).flatMap((env) => Object.keys(env.vars ?? {})),
  ]);
  for (const { path, placeholder } of found) {
    if (placeholder.type === 'vars' && !knownVars.has(placeholder.name)) {
      ctx.report(
        diagnostic('SS303', path, `The variable "${placeholder.name}" is not defined in vars.`, {
          hint: 'Add it to the top-level vars or to every environment that needs it.',
        }),
      );
    }
  }

  // 4. Hard-coded credentials anywhere.
  walkStrings(manifest, [], (text, path) => {
    const field = path.findLast((p): p is string => typeof p === 'string');
    const kind = detectSecretLiteral(text, field);
    if (kind) {
      ctx.report(
        diagnostic('SS302', path, `This looks like ${kind} written into the manifest.`, {
          hint: 'Move the value to an environment variable and write ${env:NAME} instead. Rotate it if it was committed.',
        }),
      );
    }
  });
};

function extractedNames(
  steps: readonly { extract?: Record<string, string> | undefined }[],
): Set<string> {
  return new Set(steps.flatMap((s) => Object.keys(s.extract ?? {})));
}

/** ${steps.x.y} and ${name} refer to values that earlier steps actually extract. */
export const variableFlowRule: ValidationRule = (ctx) => {
  for (const [flowId, flow] of Object.entries(ctx.manifest.flows ?? {})) {
    const earlier = new Map<string, Set<string>>();
    const names = new Set<string>();
    flow.steps.forEach((step, i) => {
      const path: ManifestPath = ['flows', flowId, 'steps', i];
      for (const { path: inner, placeholder } of collectPlaceholders(step)) {
        checkVariable(ctx, placeholder, [...path, ...inner], earlier, names, flowId);
      }
      if ('call' in step) {
        const extracted = new Set(Object.keys(step.extract ?? {}));
        if (step.id) earlier.set(step.id, extracted);
        for (const name of extracted) names.add(name);
      }
    });
  }

  for (const [profileId, profile] of Object.entries(ctx.manifest.auth ?? {})) {
    if (profile.type !== 'login') continue;
    const names = new Set<string>();
    profile.steps.forEach((step, i) => {
      for (const { path, placeholder } of collectPlaceholders(step)) {
        if (placeholder.type === 'var' && !names.has(placeholder.name)) {
          ctx.report(
            diagnostic(
              'SS304',
              ['auth', profileId, 'steps', i, ...path],
              `"${placeholder.name}" is used before a step extracts it.`,
              {
                hint: 'Extract it in an earlier step of this login.',
              },
            ),
          );
        }
      }
      for (const name of Object.keys(step.extract ?? {})) names.add(name);
    });
    const all = extractedNames(profile.steps);
    for (const { path, placeholder } of collectPlaceholders(profile.apply)) {
      if (placeholder.type === 'var' && !all.has(placeholder.name)) {
        ctx.report(
          diagnostic(
            'SS304',
            ['auth', profileId, 'apply', ...path],
            `"${placeholder.name}" is never extracted by this login.`,
            {
              hint: `Add extract: { ${placeholder.name}: $.path } to one of the steps.`,
            },
          ),
        );
      }
    }
  }
};

function checkVariable(
  ctx: Parameters<ValidationRule>[0],
  placeholder: Placeholder,
  path: ManifestPath,
  earlier: Map<string, Set<string>>,
  names: Set<string>,
  flowId: string,
): void {
  if (placeholder.type === 'step') {
    const extracted = earlier.get(placeholder.step);
    if (!extracted) {
      ctx.report(
        diagnostic(
          'SS211',
          path,
          `No earlier step in flow "${flowId}" has the id "${placeholder.step}".`,
          {
            hint: 'Give the step that produces the value an id, and put it before this step.',
          },
        ),
      );
    } else if (!extracted.has(placeholder.name)) {
      ctx.report(
        diagnostic(
          'SS304',
          path,
          `Step "${placeholder.step}" does not extract "${placeholder.name}".`,
          {
            hint: `Add extract: { ${placeholder.name}: $.path } to that step.`,
          },
        ),
      );
    }
  } else if (placeholder.type === 'var' && !names.has(placeholder.name)) {
    ctx.report(
      diagnostic('SS304', path, `"${placeholder.name}" is used before any step extracts it.`, {
        hint: `Extract it in an earlier step, or use \${steps.<id>.${placeholder.name}}.`,
      }),
    );
  }
}

export const PLACEHOLDER_RULES: ValidationRule[] = [placeholderRule, variableFlowRule];
