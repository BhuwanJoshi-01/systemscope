import { type Graph, type Issue, severityRank } from '@systemscope/spec';
import {
  Background,
  BackgroundVariant,
  Controls,
  type NodeProps,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import { memo, useEffect, useMemo, useRef } from 'react';
import { type Selection, useSelection } from '../state/selection.ts';
import { useTheme } from '../state/theme.ts';
import { NodeCard, type NodeIssues, useChipZoom } from './NodeCard.tsx';
import { ProtocolEdge } from './ProtocolEdge.tsx';
import { type GroupFlowNode, type MapFlowEdge, type MapFlowNode, toFlow } from './toFlow.ts';
import { useLayout } from './useLayout.ts';

const GroupFrame = memo(function GroupFrame({ data }: NodeProps<GroupFlowNode>) {
  const chip = useChipZoom();
  return (
    <div className="h-full w-full rounded-xl border border-line bg-raised/40">
      <div
        className={
          chip
            ? 'truncate px-4 pt-1 text-[24px] font-semibold text-text-2'
            : 'px-4 pt-2.5 text-xs font-medium text-text-2'
        }
      >
        {data.group.label}
      </div>
    </div>
  );
});

// Defined once at module scope, as React Flow requires for performance.
const nodeTypes = { system: NodeCard, frame: GroupFrame };
const edgeTypes = { protocol: ProtocolEdge };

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

/** The map id to highlight for a selection: an endpoint highlights the node that owns it. */
export function highlightedId(selected: Selection | null): string | undefined {
  switch (selected?.kind) {
    case 'node':
      return selected.id;
    case 'group':
      return `g:${selected.id}`;
    case 'endpoint':
      return selected.id.slice(0, selected.id.indexOf('.'));
    default:
      return undefined;
  }
}

/** Marks the selection on the map, so a choice made in a panel shows up there too. */
export function applySelection(
  nodes: MapFlowNode[],
  edges: MapFlowEdge[],
  selected: Selection | null,
): { nodes: MapFlowNode[]; edges: MapFlowEdge[] } {
  const nodeId = highlightedId(selected);
  const edgeId = selected?.kind === 'edge' ? selected.id : undefined;
  return {
    nodes: nodes.map((n) =>
      n.id === nodeId || n.selected ? { ...n, selected: n.id === nodeId } : n,
    ),
    edges: edges.map((e) =>
      e.id === edgeId || e.selected ? { ...e, selected: e.id === edgeId } : e,
    ),
  };
}

const reducedMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function MapCanvas({ graph, issues }: { graph: Graph; issues?: Record<string, Issue> }) {
  const layout = useLayout(graph);
  const selected = useSelection((s) => s.selected);
  const select = useSelection((s) => s.select);
  const theme = useTheme((s) => s.theme);
  const { fitView } = useReactFlow();
  const clickedOnMap = useRef(false);
  const pinned = useMemo(() => issuesByNode(issues), [issues]);
  const flow = useMemo(
    () => (layout ? toFlow(graph, layout, pinned) : undefined),
    [graph, layout, pinned],
  );
  const shown = useMemo(
    () => (flow ? applySelection(flow.nodes, flow.edges, selected) : undefined),
    [flow, selected],
  );

  // A selection made outside the map (inspector, tables, palette) brings the item into view.
  useEffect(() => {
    if (clickedOnMap.current) {
      clickedOnMap.current = false;
      return;
    }
    if (!selected || !shown) return;
    const edge = selected.kind === 'edge' ? graph.edgesById.get(selected.id) : undefined;
    const ids = edge ? [edge.flowFrom, edge.flowTo] : [highlightedId(selected)].filter(Boolean);
    if (ids.length === 0) return;
    void fitView({
      nodes: ids.map((id) => ({ id: id as string })),
      duration: reducedMotion() ? 0 : 300,
      maxZoom: 1.1,
      padding: 0.4,
    });
  }, [selected, shown, graph, fitView]);

  // F fits the whole map; Esc clears the selection. Typing in a field is never intercepted.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        void fitView({ duration: reducedMotion() ? 0 : 300, padding: 0.12 });
      } else if (event.key === 'Escape') {
        select(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fitView, select]);

  if (!shown)
    return <div className="grid h-full place-items-center text-text-3">Arranging the map…</div>;

  return (
    <ReactFlow<MapFlowNode, MapFlowEdge>
      nodes={shown.nodes}
      edges={shown.edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      forceColorMode={theme}
      fitView
      fitViewOptions={{ padding: 0.12 }}
      minZoom={0.2}
      maxZoom={2}
      nodesConnectable={false}
      onNodeClick={(_event, node) => {
        clickedOnMap.current = true;
        select(
          node.type === 'frame'
            ? { kind: 'group', id: node.id.slice(2) }
            : { kind: 'node', id: node.id },
        );
      }}
      onEdgeClick={(_event, edge) => {
        clickedOnMap.current = true;
        select({ kind: 'edge', id: edge.id });
      }}
      onPaneClick={() => select(null)}
    >
      <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="var(--line-strong)" />
      <Controls showInteractive={false} position="bottom-left" />
    </ReactFlow>
  );
}

/** The architecture map. */
export function MapView(props: { graph: Graph; issues?: Record<string, Issue> }) {
  return (
    <div className="h-full w-full bg-canvas" data-testid="map">
      <ReactFlowProvider>
        <MapCanvas {...props} />
      </ReactFlowProvider>
    </div>
  );
}
