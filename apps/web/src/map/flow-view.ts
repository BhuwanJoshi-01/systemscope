import { type Flow, type Graph, type GraphEdge, resolveEndpointRef } from '@systemscope/spec';

/** What a flow touches on the map: its parts, and its arrows with the steps that walk them. */
export interface FlowView {
  nodes: Set<string>;
  /** Arrow id to the numbers of the steps along it, in order. */
  steps: Map<string, number[]>;
}

/** The arrow a step walks: drawn from `from` to `to`, as a subscription is drawn from its queue. */
function arrow(graph: Graph, from: string, to: string, name?: string): GraphEdge | undefined {
  return graph.edges.find(
    (edge) =>
      ((edge.flowFrom === from && edge.flowTo === to) || (edge.from === from && edge.to === to)) &&
      (name === undefined || edge.name === name),
  );
}

/**
 * The parts and arrows a flow goes through. A call goes from the part making it (the step's
 * `from`, or the flow's actor) to the part answering it; a hop names its arrow.
 */
export function flowView(graph: Graph, flow: Flow): FlowView {
  const nodes = new Set<string>();
  const steps = new Map<string, number[]>();
  const mark = (edge: GraphEdge | undefined, step: number) => {
    if (edge) steps.set(edge.id, [...(steps.get(edge.id) ?? []), step]);
  };
  if (flow.actor && graph.nodes.has(flow.actor)) nodes.add(flow.actor);
  flow.steps.forEach((step, index) => {
    const number = index + 1;
    if ('call' in step) {
      const target = resolveEndpointRef(graph, step.call)?.node;
      const caller = step.from ?? flow.actor;
      if (target) nodes.add(target);
      if (caller && target && caller !== target) {
        nodes.add(caller);
        mark(arrow(graph, caller, target), number);
      }
    } else if ('hop' in step) {
      const [left = '', right = ''] = step.hop.split('->').map((side) => side.trim());
      const [to = '', name] = right.split('#');
      for (const id of [left, to]) if (graph.nodes.has(id)) nodes.add(id);
      mark(arrow(graph, left, to, name), number);
    }
  });
  return { nodes, steps };
}
