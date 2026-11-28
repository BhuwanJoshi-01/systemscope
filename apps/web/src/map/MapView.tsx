import { type Graph, type Issue, severityRank } from '@systemscope/spec';
import { Background, BackgroundVariant, Controls, type NodeProps, ReactFlow } from '@xyflow/react';
import { memo, useMemo } from 'react';
import { useSelection } from '../state/selection.ts';
import { NodeCard, type NodeIssues } from './NodeCard.tsx';
import { ProtocolEdge } from './ProtocolEdge.tsx';
import { type GroupFlowNode, type MapFlowNode, toFlow } from './toFlow.ts';
import { useLayout } from './useLayout.ts';

const GroupFrame = memo(function GroupFrame({ data }: NodeProps<GroupFlowNode>) {
  return (
    <div className="h-full w-full rounded-xl border border-line bg-raised/40">
      <div className="px-4 pt-2.5 text-xs font-medium text-text-2">{data.group.label}</div>
    </div>
  );
});

// Defined once at module scope, as React Flow requires for performance.
const nodeTypes = { system: NodeCard, frame: GroupFrame };
const edgeTypes = { protocol: ProtocolEdge };

/** The architecture map. */
/** Count and worst severity of the open issues pinned to each node. */
export function issuesByNode(issues: Record<string, Issue> = {}): Map<string, NodeIssues> {
  const result = new Map<string, NodeIssues>();
  for (const issue of Object.values(issues)) {
    if (issue.status === 'resolved') continue;
    for (const id of issue.nodes) {
      const current = result.get(id);
      const worst =
        current && severityRank(current.worst) <= severityRank(issue.severity)
          ? current.worst
          : issue.severity;
      result.set(id, { count: (current?.count ?? 0) + 1, worst });
    }
  }
  return result;
}

export function MapView({ graph, issues }: { graph: Graph; issues?: Record<string, Issue> }) {
  const layout = useLayout(graph);
  const select = useSelection((s) => s.select);
  const pinned = useMemo(() => issuesByNode(issues), [issues]);
  const flow = useMemo(
    () => (layout ? toFlow(graph, layout, pinned) : undefined),
    [graph, layout, pinned],
  );

  if (!flow)
    return <div className="grid h-full place-items-center text-text-3">Arranging the map…</div>;

  return (
    <div className="h-full w-full bg-canvas" data-testid="map">
      <ReactFlow<MapFlowNode>
        nodes={flow.nodes}
        edges={flow.edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        forceColorMode={document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'}
        fitView
        fitViewOptions={{ padding: 0.12 }}
        minZoom={0.2}
        maxZoom={2}
        nodesConnectable={false}
        onNodeClick={(_event, node) =>
          select(
            node.type === 'frame'
              ? { kind: 'group', id: node.id.slice(2) }
              : { kind: 'node', id: node.id },
          )
        }
        onEdgeClick={(_event, edge) => select({ kind: 'edge', id: edge.id })}
        onPaneClick={() => select(null)}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--line-strong)" />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
    </div>
  );
}
