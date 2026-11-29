import {
  type Graph,
  type Issue,
  type Manifest,
  type MapPositions,
  severityRank,
} from '@systemscope/spec';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  type NodeProps,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Viewport,
} from '@xyflow/react';
import { LayoutGrid, Plus } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSavedLayout, useSaveLayout } from '../api/layout.ts';
import { useDemo } from '../demo/demo.ts';
import { addPart, connect, deleteArrow, deletePart } from '../edit/map-edits.ts';
import { useEdit } from '../edit/store.ts';
import { onHops } from '../live/hops.ts';
import { PacketEngine } from '../live/packets.ts';
import { useRoute } from '../router.ts';
import { type Selection, useSelection } from '../state/selection.ts';
import { useTheme } from '../state/theme.ts';
import { DriftTray } from './DriftTray.tsx';
import { flowView } from './flow-view.ts';
import { LARGE_MAP } from './layout.ts';
import { NodeCard, type NodeIssues, useChipZoom } from './NodeCard.tsx';
import { ProtocolEdge } from './ProtocolEdge.tsx';
import { applyPositions } from './positions.ts';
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

/**
 * Where a large map opens: readable cards at the top-level frame or node nearest the top left,
 * where the flow starts. Fitting 500 nodes on one screen would draw them all as unreadable
 * specks; the minimap shows the whole map and F still fits it.
 */
export function largeMapStart(nodes: readonly MapFlowNode[]): Viewport {
  const zoom = 0.75;
  let anchor = { x: 0, y: 0 };
  let best = Number.POSITIVE_INFINITY;
  for (const node of nodes) {
    if (node.parentId) continue;
    const distance = node.position.x + node.position.y;
    if (distance < best) {
      best = distance;
      anchor = node.position;
    }
  }
  return { x: 24 - anchor.x * zoom, y: 24 - anchor.y * zoom, zoom };
}

/** Minimap colours come from CSS classes: SVG fill attributes cannot read CSS variables. */
export function minimapClass(node: MapFlowNode): string {
  return node.type === 'frame' ? 'minimap-frame' : `minimap-node--${node.data.node.layer}`;
}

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

/**
 * Fit using each node's declared size. React Flow otherwise counts only nodes it has drawn,
 * and large maps draw only what is on screen, so "fit" would zoom onto the few visible nodes
 * and could never pan to an off-screen one. No node is ever hidden, so nothing extra is fitted.
 */
const FIT_ALL = { includeHiddenNodes: true, padding: 0.12 } as const;

const reducedMotion = () =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function MapCanvas({
  graph,
  issues,
  flows,
}: {
  graph: Graph;
  issues?: Record<string, Issue>;
  flows?: Manifest['flows'];
}) {
  const layout = useLayout(graph);
  const selected = useSelection((s) => s.selected);
  const select = useSelection((s) => s.select);
  const editing = useEdit((s) => s.editing);
  const push = useEdit((s) => s.push);
  const addNewPart = useCallback(() => {
    const { id, edit } = addPart(graph);
    push(edit);
    select({ kind: 'node', id });
  }, [graph, push, select]);
  const deleteSelected = useCallback(() => {
    if (selected?.kind === 'node') push(...deletePart(graph, selected.id));
    else if (selected?.kind === 'edge') push(...deleteArrow(graph, selected.id));
    else return;
    select(null);
  }, [graph, push, select, selected]);
  // The tray needs a runner to scan the code: not in the demo (see `live` above).
  const theme = useTheme((s) => s.theme);
  const large = graph.nodes.size > LARGE_MAP;
  const { fitView } = useReactFlow();
  const clickedOnMap = useRef(false);
  const pinned = useMemo(() => issuesByNode(issues), [issues]);
  // Parts people placed by hand, saved next to the manifest, and the ones moving right now.
  const live = useDemo((s) => s.reason) === null;
  const saved = useSavedLayout(live);
  const saveLayout = useSaveLayout();
  const [moving, setMoving] = useState<MapPositions>({});
  const placed = useMemo(() => ({ ...(saved.data?.nodes ?? {}), ...moving }), [saved.data, moving]);
  // A drag saves when it ends. Arrow keys move a selected part with no end, so their moves are
  // saved once the keys go quiet, from the positions as they are by then.
  const dragging = useRef(false);
  const latest = useRef(placed);
  const keyMoves = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    latest.current = placed;
  }, [placed]);
  useEffect(() => () => clearTimeout(keyMoves.current), []);
  const flow = useMemo(
    () => (layout ? toFlow(graph, applyPositions(layout, placed, graph), pinned) : undefined),
    [graph, layout, pinned, placed],
  );
  // A flow shown from the Flows page: its parts and arrows stand out, numbered by step.
  const search = useRoute((s) => s.search);
  const navigate = useRoute((s) => s.navigate);
  const flowId = search.get('flow') ?? undefined;
  const journey = flowId ? flows?.[flowId] : undefined;
  const view = useMemo(() => (journey ? flowView(graph, journey) : undefined), [graph, journey]);
  const shown = useMemo(() => {
    if (!flow) return undefined;
    const selection = applySelection(flow.nodes, flow.edges, selected);
    if (!view) return selection;
    return {
      nodes: selection.nodes.map((node) =>
        node.type === 'system' && !view.nodes.has(node.id)
          ? { ...node, style: { ...node.style, opacity: 0.4 } }
          : node,
      ),
      edges: selection.edges.map((edge) => {
        const steps = view.steps.get(edge.id);
        return steps && edge.data
          ? { ...edge, data: { ...edge.data, steps } }
          : { ...edge, style: { ...edge.style, opacity: 0.25 } };
      }),
    };
  }, [flow, selected, view]);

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
      includeHiddenNodes: true,
      nodes: ids.map((id) => ({ id: id as string })),
      duration: reducedMotion() ? 0 : 300,
      maxZoom: 1.1,
      padding: 0.4,
    });
  }, [selected, shown, graph, fitView]);

  // F fits the whole map; Esc clears the selection. While editing, N adds a part and Delete
  // removes the selection. Typing in a field is never intercepted.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        void fitView({ ...FIT_ALL, duration: reducedMotion() ? 0 : 300 });
      } else if (event.key === 'Escape') {
        select(null);
      } else if (editing && (event.key === 'n' || event.key === 'N')) {
        event.preventDefault();
        addNewPart();
      } else if (editing && (event.key === 'Delete' || event.key === 'Backspace')) {
        event.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fitView, select, editing, addNewPart, deleteSelected]);

  if (!shown)
    return <div className="grid h-full place-items-center text-text-3">Arranging the map…</div>;

  return (
    <ReactFlow<MapFlowNode, MapFlowEdge>
      nodes={shown.nodes}
      edges={shown.edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      forceColorMode={theme}
      fitView={!large}
      fitViewOptions={FIT_ALL}
      {...(large ? { defaultViewport: largeMapStart(shown.nodes) } : {})}
      // Large maps draw only what is on screen, and may zoom out further to fit as a whole.
      onlyRenderVisibleElements={large}
      minZoom={large ? 0.05 : 0.2}
      maxZoom={2}
      nodesConnectable={editing}
      nodesDraggable={editing}
      // Arrows are reached from each part's connections in the inspector, so the tab order
      // holds the parts alone.
      edgesFocusable={false}
      ariaLabelConfig={editing ? EDITING_KEYS : VIEWING_KEYS}
      onNodesChange={(changes) => {
        const moved: MapPositions = {};
        let keyed = false;
        for (const change of changes) {
          // Enter or Space on a focused part selects it, as a click does.
          if (change.type === 'select' && change.selected) {
            clickedOnMap.current = true;
            select(
              change.id.startsWith('g:')
                ? { kind: 'group', id: change.id.slice(2) }
                : { kind: 'node', id: change.id },
            );
          }
          if (change.type === 'position' && change.position && !change.id.startsWith('g:')) {
            moved[change.id] = change.position;
            if (!change.dragging && !dragging.current) keyed = true;
          }
        }
        if (Object.keys(moved).length > 0) setMoving((now) => ({ ...now, ...moved }));
        if (keyed) {
          clearTimeout(keyMoves.current);
          keyMoves.current = setTimeout(() => {
            void saveLayout(latest.current).then(() => setMoving({}));
          }, 400);
        }
      }}
      onNodeDragStart={() => {
        dragging.current = true;
      }}
      onNodeDragStop={(_event, node, nodes) => {
        dragging.current = false;
        const next: MapPositions = { ...placed };
        for (const each of nodes.length > 0 ? nodes : [node]) {
          if (!each.id.startsWith('g:')) next[each.id] = each.position;
        }
        void saveLayout(next).then(() => setMoving({}));
      }}
      onConnect={(connection) => {
        // Frames are drawn as nodes too: arrows only join parts.
        if (connection.source.startsWith('g:') || connection.target.startsWith('g:')) return;
        const edit = connect(graph, connection.source, connection.target);
        if (edit) push(edit);
      }}
      deleteKeyCode={null}
      className={editing ? 'editing' : undefined}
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
      <Controls showInteractive={false} position="bottom-left" fitViewOptions={FIT_ALL} />
      {journey && flowId ? (
        <Panel position="top-center" className="!mt-3">
          <div
            className="flex items-center gap-2 rounded-full border border-accent/60 bg-panel py-1 pl-3 pr-1 text-[12.5px] shadow-md"
            data-testid="flow-on-map"
          >
            <span className="text-text">{journey.label ?? flowId}</span>
            <span className="text-text-3">{journey.steps.length} steps</span>
            <button
              type="button"
              onClick={() => navigate('/map')}
              className="rounded-full px-2 py-0.5 text-text-2 hover:bg-raised hover:text-text"
            >
              Clear
            </button>
          </div>
        </Panel>
      ) : null}
      {editing ? (
        <Panel position="top-left" className="!m-3">
          <div className="flex max-w-[560px] items-center gap-2.5 rounded-lg border border-line bg-panel py-1.5 pl-1.5 pr-3 text-[12px] text-text-3 shadow-md">
            <button
              type="button"
              aria-keyshortcuts="N"
              title="Add a part (N)"
              onClick={addNewPart}
              className="flex shrink-0 items-center gap-1 rounded-md border border-line px-2 py-1 text-text-2 hover:border-line-strong hover:text-text"
            >
              <Plus size={13} aria-hidden />
              Add part
            </button>
            <span>
              Drag a part to move it. Drag from its right edge to another part to draw an arrow.
              Delete removes what is selected.
            </span>
            {Object.keys(saved.data?.nodes ?? {}).length > 0 ? (
              <button
                type="button"
                title="Lay the map out again, forgetting where parts were placed"
                onClick={() => void saveLayout({})}
                className="flex shrink-0 items-center gap-1 rounded-md border border-line px-2 py-1 text-text-2 hover:border-line-strong hover:text-text"
              >
                <LayoutGrid size={13} aria-hidden />
                Tidy up
              </button>
            ) : null}
          </div>
        </Panel>
      ) : null}
      {live ? <DriftTray graph={graph} onSelect={(id) => select({ kind: 'node', id })} /> : null}
      {large && (
        <MiniMap<MapFlowNode>
          pannable
          zoomable
          position="bottom-right"
          nodeClassName={minimapClass}
          bgColor="var(--panel)"
          maskColor="color-mix(in srgb, var(--canvas) 72%, transparent)"
          ariaLabel="Overview of the whole map"
        />
      )}
    </ReactFlow>
  );
}

/** What a screen reader says a focused part does, as the map is now. */
const VIEWING_KEYS = {
  'node.a11yDescription.default': 'Press Enter or Space to see this part in the inspector.',
  'node.a11yDescription.keyboardDisabled':
    'Press Enter or Space to see this part in the inspector.',
};
const EDITING_KEYS = {
  'node.a11yDescription.default':
    'Press Enter or Space to select this part, then the arrow keys to move it or Delete to remove it.',
  'node.a11yDescription.keyboardDisabled':
    'Press Enter or Space to select this part, then the arrow keys to move it or Delete to remove it.',
};

/** The architecture map. */
export function MapView(props: {
  graph: Graph;
  issues?: Record<string, Issue>;
  flows?: Manifest['flows'];
}) {
  const container = useRef<HTMLDivElement>(null);
  // Calls seen live move along the map's edges while it is open.
  useEffect(() => {
    if (!container.current) return;
    const engine = new PacketEngine(container.current);
    const stop = onHops((event) => engine.add(event));
    return () => {
      stop();
      engine.stop();
    };
  }, []);
  return (
    <div ref={container} className="h-full w-full bg-canvas" data-testid="map">
      <ReactFlowProvider>
        <MapCanvas {...props} />
      </ReactFlowProvider>
    </div>
  );
}
