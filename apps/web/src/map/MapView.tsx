import type { Graph } from '@systemscope/spec';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  type NodeProps,
  Position,
  ReactFlow,
} from '@xyflow/react';
import { memo, useMemo } from 'react';
import { useSelection } from '../state/selection.ts';
import { type GroupFlowNode, type MapFlowNode, type SystemFlowNode, toFlow } from './toFlow.ts';
import { useLayout } from './useLayout.ts';

/** A first, plain node card; the kind-shaped cards replace it next. */
const SystemNode = memo(function SystemNode({ data, selected }: NodeProps<SystemFlowNode>) {
  const { node } = data;
  return (
    <div
      className={`h-full w-full rounded-lg border bg-panel px-3 py-2 ${selected ? 'border-accent' : 'border-line-strong'}`}
    >
      <Handle type="target" position={Position.Left} className="!opacity-0" />
      <div className="truncate font-semibold">{node.label}</div>
      <div className="truncate text-xs text-text-3">{node.kind}</div>
      <Handle type="source" position={Position.Right} className="!opacity-0" />
    </div>
  );
});

const GroupFrame = memo(function GroupFrame({ data }: NodeProps<GroupFlowNode>) {
  return (
    <div className="h-full w-full rounded-xl border border-line bg-raised/40">
      <div className="px-4 pt-2.5 text-xs font-medium text-text-2">{data.group.label}</div>
    </div>
  );
});

// Defined once at module scope, as React Flow requires for performance.
const nodeTypes = { system: SystemNode, frame: GroupFrame };

/** The architecture map. */
export function MapView({ graph }: { graph: Graph }) {
  const layout = useLayout(graph);
  const select = useSelection((s) => s.select);
  const flow = useMemo(() => (layout ? toFlow(graph, layout) : undefined), [graph, layout]);

  if (!flow)
    return <div className="grid h-full place-items-center text-text-3">Arranging the map…</div>;

  return (
    <div className="h-full w-full bg-canvas" data-testid="map">
      <ReactFlow<MapFlowNode>
        nodes={flow.nodes}
        edges={flow.edges}
        nodeTypes={nodeTypes}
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
        onPaneClick={() => select(null)}
      >
        <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--line-strong)" />
        <Controls showInteractive={false} position="bottom-left" />
      </ReactFlow>
    </div>
  );
}
