import { diagnostic, type ManifestPath } from './diagnostics.ts';
import { resolveEndpointRef } from './graph.ts';
import { parseEdgeRef } from './refs.ts';
import { stepKind } from './schema/flow.ts';
import { didYouMean, type ValidationContext, type ValidationRule } from './validate.ts';

function checkEndpointRef(
  ctx: ValidationContext,
  ref: string,
  path: ManifestPath,
): string | undefined {
  const found = resolveEndpointRef(ctx.graph, ref);
  if (found) return found.node;
  const dot = ref.indexOf('.');
  const node = ref.slice(0, Math.min(...[dot, ref.indexOf(':')].filter((i) => i !== -1)));
  const target = ctx.manifest.nodes[node];
  const hint = target
    ? didYouMean(ref.slice(node.length + 1), Object.keys(target.endpoints ?? {}))
    : didYouMean(node, ctx.graph.nodes.keys());
  ctx.report(diagnostic('SS202', path, `Endpoint "${ref}" does not exist.`, { hint }));
  return undefined;
}

function checkAuthRef(ctx: ValidationContext, auth: string | undefined, path: ManifestPath): void {
  if (!auth || auth === 'none' || ctx.manifest.auth?.[auth]) return;
  ctx.report(
    diagnostic('SS204', path, `Auth profile "${auth}" does not exist.`, {
      hint:
        didYouMean(auth, Object.keys(ctx.manifest.auth ?? {})) ??
        'Add it under auth, or use "none".',
    }),
  );
}

function checkNodeRef(ctx: ValidationContext, id: string, path: ManifestPath, what: string): void {
  if (ctx.graph.nodes.has(id)) return;
  ctx.report(
    diagnostic('SS200', path, `${what} "${id}" is not a node in this manifest.`, {
      hint: didYouMean(id, ctx.graph.nodes.keys()),
    }),
  );
}

/** True when the manifest declares any edge between the two nodes, in either direction. */
function connected(ctx: ValidationContext, a: string, b: string): boolean {
  return ctx.graph.edges.some((e) => (e.from === a && e.to === b) || (e.from === b && e.to === a));
}

/** Login steps of auth profiles call real endpoints. */
export const authRule: ValidationRule = (ctx) => {
  for (const [id, profile] of Object.entries(ctx.manifest.auth ?? {})) {
    if (profile.type !== 'login') continue;
    profile.steps.forEach((step, i) => {
      checkEndpointRef(ctx, step.call, ['auth', id, 'steps', i, 'call']);
    });
  }
};

/** Flows: actor, call targets, auth, hops along declared edges and unique step ids. */
export const flowRule: ValidationRule = (ctx) => {
  for (const [flowId, flow] of Object.entries(ctx.manifest.flows ?? {})) {
    const base: ManifestPath = ['flows', flowId];
    if (flow.actor) checkNodeRef(ctx, flow.actor, [...base, 'actor'], 'Flow actor');
    const stepIds = new Map<string, number>();
    flow.steps.forEach((step, i) => {
      const path: ManifestPath = [...base, 'steps', i];
      switch (stepKind(step)) {
        case 'call': {
          if (!('call' in step)) break;
          if (step.id) {
            const earlier = stepIds.get(step.id);
            if (earlier !== undefined) {
              ctx.report(
                diagnostic(
                  'SS211',
                  [...path, 'id'],
                  `Step id "${step.id}" is already used by step ${earlier + 1}.`,
                  {
                    hint: 'Give every step in a flow its own id.',
                  },
                ),
              );
            } else {
              stepIds.set(step.id, i);
            }
          }
          if (step.from) checkNodeRef(ctx, step.from, [...path, 'from'], 'Caller');
          checkAuthRef(ctx, step.auth, [...path, 'auth']);
          const target = checkEndpointRef(ctx, step.call, [...path, 'call']);
          const caller = step.from ?? flow.actor;
          if (
            target &&
            caller &&
            caller !== target &&
            ctx.graph.nodes.has(caller) &&
            !connected(ctx, caller, target)
          ) {
            ctx.report(
              diagnostic(
                'SS210',
                [...path, 'call'],
                `This step calls "${target}" from "${caller}", but the map has no edge between them.`,
                {
                  hint: `Add { to: ${target}, protocol: http } to nodes.${caller}.uses.`,
                },
              ),
            );
          }
          break;
        }
        case 'hop': {
          if (!('hop' in step)) break;
          const edge = parseEdgeRef(step.hop);
          if (!edge) break; // the schema already reported the format
          for (const end of [edge.from, edge.to])
            checkNodeRef(ctx, end, [...path, 'hop'], 'Hop node');
          const exists = ctx.graph.edges.some(
            (e) =>
              ((e.from === edge.from && e.to === edge.to) ||
                (e.flowFrom === edge.from && e.flowTo === edge.to)) &&
              (edge.name === undefined || e.name === edge.name),
          );
          if (!exists && ctx.graph.nodes.has(edge.from) && ctx.graph.nodes.has(edge.to)) {
            ctx.report(
              diagnostic('SS206', [...path, 'hop'], `There is no edge "${step.hop}" on the map.`, {
                hint: `Declare it in nodes.${edge.from}.uses, or fix the hop.`,
              }),
            );
          }
          break;
        }
        default:
          break;
      }
    });
  }
};

/** Tests point at real nodes, endpoints, flows, environments and auth profiles. */
export const testRule: ValidationRule = (ctx) => {
  const environments = ctx.manifest.environments ?? {};
  for (const [testId, test] of Object.entries(ctx.manifest.tests ?? {})) {
    const base: ManifestPath = ['tests', testId];
    (test.env ?? []).forEach((env, i) => {
      if (!environments[env]) {
        ctx.report(
          diagnostic('SS203', [...base, 'env', i], `Environment "${env}" does not exist.`, {
            hint: didYouMean(env, Object.keys(environments)),
          }),
        );
      }
    });
    switch (test.type) {
      case 'health':
      case 'smoke': {
        const targets =
          test.target === undefined ? [] : Array.isArray(test.target) ? test.target : [test.target];
        targets.forEach((id, i) => {
          checkNodeRef(
            ctx,
            id,
            Array.isArray(test.target) ? [...base, 'target', i] : [...base, 'target'],
            'Test target',
          );
        });
        if (test.type === 'smoke') {
          (test.calls ?? []).forEach((ref, i) => {
            checkEndpointRef(ctx, ref, [...base, 'calls', i]);
          });
        }
        break;
      }
      case 'contract': {
        const targets = Array.isArray(test.target) ? test.target : [test.target];
        targets.forEach((ref, i) => {
          checkEndpointRef(
            ctx,
            ref,
            Array.isArray(test.target) ? [...base, 'target', i] : [...base, 'target'],
          );
        });
        checkAuthRef(ctx, test.auth, [...base, 'auth']);
        break;
      }
      case 'latency':
        checkEndpointRef(ctx, test.target, [...base, 'target']);
        checkAuthRef(ctx, test.auth, [...base, 'auth']);
        break;
      case 'flow':
      case 'load': {
        if (test.type === 'load') {
          if (test.target) checkEndpointRef(ctx, test.target, [...base, 'target']);
          checkAuthRef(ctx, test.auth, [...base, 'auth']);
        }
        if (test.flow && !ctx.manifest.flows?.[test.flow]) {
          ctx.report(
            diagnostic('SS205', [...base, 'flow'], `Flow "${test.flow}" does not exist.`, {
              hint: didYouMean(test.flow, Object.keys(ctx.manifest.flows ?? {})),
            }),
          );
        }
        break;
      }
    }
  }
};

/** Issues are pinned to real nodes and endpoints. */
export const issueRule: ValidationRule = (ctx) => {
  for (const [issueId, issue] of Object.entries(ctx.manifest.issues ?? {})) {
    issue.nodes.forEach((id, i) => {
      checkNodeRef(ctx, id, ['issues', issueId, 'nodes', i], 'Pinned node');
    });
    (issue.endpoints ?? []).forEach((ref, i) => {
      checkEndpointRef(ctx, ref, ['issues', issueId, 'endpoints', i]);
    });
  }
};

export const FLOW_RULES: ValidationRule[] = [authRule, flowRule, testRule, issueRule];
