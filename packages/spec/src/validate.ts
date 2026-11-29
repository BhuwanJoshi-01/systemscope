import { type Diagnostic, diagnostic, type ManifestPath } from './diagnostics.ts';
import { buildGraph, type Graph } from './graph.ts';
import type { Manifest } from './schema/manifest.ts';
import type { NodeKind } from './schema/node.ts';
import { suggestKey } from './schema-diagnostics.ts';

/** Shared state for validation rules. */
export interface ValidationContext {
  manifest: Manifest;
  graph: Graph;
  report(d: Diagnostic): void;
}

export type ValidationRule = (ctx: ValidationContext) => void;

/** "Did you mean …?" for an unknown id, using the ids that do exist. */
export function didYouMean(id: string, known: Iterable<string>): string | undefined {
  const suggestion = suggestKey(id, [...known]);
  return suggestion ? `Did you mean "${suggestion}"?` : undefined;
}

function unknownNode(ctx: ValidationContext, id: string, path: ManifestPath, what: string): void {
  if (ctx.graph.nodes.has(id)) return;
  const hint =
    didYouMean(id, ctx.graph.nodes.keys()) ?? `Add a node "${id}" under nodes, or fix the id.`;
  ctx.report(
    diagnostic('SS200', path, `${what} "${id}" is not a node in this manifest.`, { hint }),
  );
}

/** Groups: parents exist and do not loop. */
export const groupRule: ValidationRule = (ctx) => {
  const groups = ctx.manifest.groups ?? {};
  for (const [id, group] of Object.entries(groups)) {
    if (!group.parent) continue;
    if (!groups[group.parent]) {
      ctx.report(
        diagnostic('SS201', ['groups', id, 'parent'], `Group "${group.parent}" does not exist.`, {
          hint: didYouMean(group.parent, Object.keys(groups)) ?? 'Add the group or remove parent.',
        }),
      );
      continue;
    }
    const seen = new Set([id]);
    let current: string | undefined = group.parent;
    while (current) {
      if (seen.has(current)) {
        ctx.report(
          diagnostic('SS209', ['groups', id, 'parent'], `Group "${id}" is nested inside itself.`, {
            hint: 'Remove one of the parent links so the groups form a tree.',
          }),
        );
        break;
      }
      seen.add(current);
      current = groups[current]?.parent;
    }
  }
};

const HTTP_KINDS: ReadonlySet<NodeKind> = new Set([
  'frontend',
  'service',
  'gateway',
  'function',
  'worker',
  'job',
  'external',
  'other',
  'search',
  'storage',
]);

/** Nodes, their edges and their endpoints. */
export const nodeRule: ValidationRule = (ctx) => {
  const environments = ctx.manifest.environments ?? {};
  const groups = ctx.manifest.groups ?? {};
  for (const [id, node] of Object.entries(ctx.manifest.nodes)) {
    if (node.group && !groups[node.group]) {
      ctx.report(
        diagnostic('SS201', ['nodes', id, 'group'], `Group "${node.group}" does not exist.`, {
          hint:
            didYouMean(node.group, Object.keys(groups)) ??
            `Add it under groups: ${node.group}: { label: … }.`,
        }),
      );
    }
    (node.envs ?? []).forEach((env, i) => {
      if (!environments[env]) {
        ctx.report(
          diagnostic('SS203', ['nodes', id, 'envs', i], `Environment "${env}" does not exist.`, {
            hint: didYouMean(env, Object.keys(environments)),
          }),
        );
      }
    });

    const seenEdges = new Map<string, number>();
    (node.uses ?? []).forEach((edge, i) => {
      const path: ManifestPath = ['nodes', id, 'uses', i];
      unknownNode(ctx, edge.to, [...path, 'to'], 'Edge target');
      if (edge.to === id) {
        ctx.report(diagnostic('SS208', [...path, 'to'], `Node "${id}" uses itself.`));
      }
      const key = `${edge.to}#${edge.name ?? ''}`;
      const earlier = seenEdges.get(key);
      if (earlier !== undefined) {
        ctx.report(
          diagnostic(
            'SS207',
            path,
            `Node "${id}" already has an edge to "${edge.to}"${edge.name ? ` named "${edge.name}"` : ''} (uses[${earlier}]).`,
            { hint: 'Give each edge to the same node a different name, or merge them.' },
          ),
        );
      } else {
        seenEdges.set(key, i);
      }
      const target = ctx.manifest.nodes[edge.to];
      (edge.calls ?? []).forEach((call, j) => {
        if (target && !target.endpoints?.[call]) {
          ctx.report(
            diagnostic('SS202', [...path, 'calls', j], `"${edge.to}" has no endpoint "${call}".`, {
              hint: didYouMean(call, Object.keys(target.endpoints ?? {})),
            }),
          );
        }
      });
    });

    const routes = new Map<string, string>();
    for (const [endpointId, endpoint] of Object.entries(node.endpoints ?? {})) {
      const path: ManifestPath = ['nodes', id, 'endpoints', endpointId];
      (endpoint.touches ?? []).forEach((touched, i) => {
        unknownNode(ctx, touched, [...path, 'touches', i], 'Touched node');
      });
      if (endpoint.auth && endpoint.auth !== 'none' && !ctx.manifest.auth?.[endpoint.auth]) {
        ctx.report(
          diagnostic(
            'SS204',
            [...path, 'auth'],
            `Auth profile "${endpoint.auth}" does not exist.`,
            {
              hint:
                didYouMean(endpoint.auth, Object.keys(ctx.manifest.auth ?? {})) ??
                'Add it under auth, or use "none".',
            },
          ),
        );
      }
      const key = ctx.graph.endpoints.get(`${id}.${endpointId}`)?.routeKey;
      if (key) {
        const other = routes.get(key);
        if (other) {
          ctx.report(
            diagnostic(
              'SS212',
              path,
              `"${endpointId}" has the same route as "${other}" (${key}).`,
              {
                hint: 'Remove the duplicate, or give one of them a different method or path.',
              },
            ),
          );
        } else {
          routes.set(key, endpointId);
        }
      }
      if (endpoint.method && !HTTP_KINDS.has(node.kind)) {
        ctx.report(
          diagnostic('SS215', path, `A ${node.kind} node usually has no HTTP endpoints.`, {
            hint: 'Move the endpoint to the service in front of it, or change the node kind.',
          }),
        );
      }
    }
  }
};

/** Environments: addresses point at real nodes; at most one default. */
export const environmentRule: ValidationRule = (ctx) => {
  const defaults: string[] = [];
  for (const [id, env] of Object.entries(ctx.manifest.environments ?? {})) {
    if (env.default) defaults.push(id);
    for (const section of ['urls', 'connections'] as const) {
      for (const nodeId of Object.keys(env[section] ?? {})) {
        unknownNode(
          ctx,
          nodeId,
          ['environments', id, section, nodeId],
          `The ${section === 'urls' ? 'URL' : 'connection'} for`,
        );
      }
    }
  }
  if (defaults.length > 1) {
    ctx.report(
      diagnostic(
        'SS213',
        ['environments', defaults[1] as string, 'default'],
        `Several environments are marked default: ${defaults.join(', ')}.`,
        {
          hint: 'Keep default: true on one environment only.',
        },
      ),
    );
  }
};

/**
 * True when a relative path stays inside the folder it is relative to: no absolute path, no
 * drive letter, and never more `..` than folders gone down. `/` and `\` both separate.
 */
export function staysInside(path: string): boolean {
  if (/^([a-zA-Z]:)?[\\/]/.test(path)) return false;
  let depth = 0;
  for (const part of path.split(/[\\/]/)) {
    if (part === '..') depth -= 1;
    else if (part !== '' && part !== '.') depth += 1;
    if (depth < 0) return false;
  }
  return true;
}

/**
 * `check --update-baseline` writes the baseline file the manifest names. Anywhere else than
 * beside the manifest, a repository could choose which of your files it replaces.
 */
export const driftRule: ValidationRule = (ctx) => {
  const baseline = ctx.manifest.drift?.baseline;
  if (baseline !== undefined && !staysInside(baseline)) {
    ctx.report(
      diagnostic(
        'SS115',
        ['drift', 'baseline'],
        `The baseline ${baseline} is outside the manifest's folder.`,
        {
          hint: 'Keep it beside the manifest, such as .systemscope-baseline.json or drift/baseline.json.',
        },
      ),
    );
  }
};

export const DEFAULT_RULES: ValidationRule[] = [groupRule, nodeRule, environmentRule, driftRule];

let extraRules: ValidationRule[] = [];

/** Lets other modules (flows, placeholders) add their rules without import cycles. */
export function registerRules(rules: ValidationRule[]): void {
  extraRules = [...extraRules, ...rules];
}

/** Checks everything the schema cannot: references, duplicates and consistency. */
export function validateManifest(
  manifest: Manifest,
  rules: ValidationRule[] = [...DEFAULT_RULES, ...extraRules],
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const ctx: ValidationContext = {
    manifest,
    graph: buildGraph(manifest),
    report: (d) => diagnostics.push(d),
  };
  for (const rule of rules) rule(ctx);
  return diagnostics;
}
