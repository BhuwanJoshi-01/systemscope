import type { Protocol } from '@systemscope/spec';
import {
  BaseEdge,
  EdgeLabelRenderer,
  type EdgeProps,
  getBezierPath,
  getSmoothStepPath,
  useViewportStore,
} from '@xyflow/react';
import { memo } from 'react';
import type { MapFlowEdge } from './toFlow.ts';

/** Zoom level from which edge labels are shown; below it they would only collide. */
export const LABEL_ZOOM = 0.85;

/** Protocols that read or write stored data, drawn in the data colour. */
const DATA_PROTOCOLS: ReadonlySet<Protocol> = new Set(['sql', 'redis', 'mongodb', 's3', 'file']);

export type EdgeStyle = 'call' | 'async' | 'data';

/** How an edge is drawn: request/response, fire-and-forget, or data access. */
export function edgeStyle(edge: { protocol: Protocol; async: boolean }): EdgeStyle {
  if (edge.async) return 'async';
  if (DATA_PROTOCOLS.has(edge.protocol)) return 'data';
  return 'call';
}

/**
 * A point on React Flow's bezier between a right-hand source and a left-hand
 * target. Its control points sit half the horizontal distance out from each
 * end. Labels go at t = 0.6: edges fanning out of one node then spread toward
 * their different targets instead of piling up in the middle.
 */
export function bezierPoint(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  t: number,
): [number, number] {
  const offset = 0.5 * (tx - sx);
  const u = 1 - t;
  const x =
    u ** 3 * sx + 3 * u ** 2 * t * (sx + offset) + 3 * u * t ** 2 * (tx - offset) + t ** 3 * tx;
  const y = u ** 3 * sy + 3 * u ** 2 * t * sy + 3 * u * t ** 2 * ty + t ** 3 * ty;
  return [x, y];
}

const LABEL_AT = 0.6;

/** An edge drawn by protocol, with a label pill when zoomed in or selected. */
export const ProtocolEdge = memo(function ProtocolEdge(props: EdgeProps<MapFlowEdge>) {
  const {
    id,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    data,
    selected,
    markerEnd,
  } = props;
  const edge = data?.edge;
  const zoomedIn = useViewportStore((s) => s.transform[2] >= LABEL_ZOOM);
  // An edge whose target sits left of its source would loop as a curve; route it in steps instead.
  const backwards = targetX < sourceX + 24;
  const [path, labelX, labelY] = backwards
    ? getSmoothStepPath({
        sourceX,
        sourceY,
        targetX,
        targetY,
        sourcePosition,
        targetPosition,
        borderRadius: 10,
        offset: 22,
      })
    : [
        getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition })[0],
        ...bezierPoint(sourceX, sourceY, targetX, targetY, LABEL_AT),
      ];
  const style = edge ? edgeStyle(edge) : 'call';
  const steps = data?.steps;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        interactionWidth={14}
        className={`protocol-edge protocol-edge--${style}${steps ? ' protocol-edge--flow' : ''}`}
        data-selected={selected ? 'true' : undefined}
      />
      {/* Calls seen live travel along this track: the packet engine draws into the group. */}
      <g className="packets" data-packets={id} aria-hidden>
        <path className="packet-track" d={path} />
      </g>
      {steps ? (
        <EdgeLabelRenderer>
          <div
            className="flow-badge nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            {steps.join(' · ')}
          </div>
        </EdgeLabelRenderer>
      ) : null}
      {edge && !steps && (zoomedIn || selected) && (
        <EdgeLabelRenderer>
          <div
            className="edge-label nodrag nopan"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            <span className="text-text-3">{edge.protocol}</span>
            {edge.label && <span> {edge.label}</span>}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});
