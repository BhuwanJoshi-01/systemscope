import {
  type GraphNode,
  type NodeKind,
  type Severity,
  type TechCategory,
  techInfo,
  techName,
} from '@systemscope/spec';
import { Handle, type NodeProps, Position, useViewportStore } from '@xyflow/react';
import {
  Boxes,
  Clock,
  Cog,
  Database,
  Globe,
  HardDrive,
  Inbox,
  type LucideIcon,
  Mail,
  Monitor,
  Network,
  Search,
  Server,
  Smartphone,
  SquareFunction,
  Zap,
} from 'lucide-react';
import { memo } from 'react';
import { useNodeSpeed } from '../api/stats.ts';
import { useBusy } from '../live/packets.ts';
import { useEnvironment } from '../state/environment.ts';
import { useTests } from '../state/tests.ts';
import { describeChecks, HEALTH_LABEL, healthOf } from '../tests/health.ts';
import { SpeedBadge } from '../ui/speed.tsx';
import { TECH_ICONS } from './techIcons.ts';
import type { SystemFlowNode } from './toFlow.ts';

const KIND_ICONS: Record<NodeKind, LucideIcon> = {
  frontend: Monitor,
  mobile: Smartphone,
  service: Server,
  worker: Cog,
  job: Clock,
  gateway: Network,
  function: SquareFunction,
  database: Database,
  cache: Zap,
  queue: Inbox,
  stream: Inbox,
  storage: HardDrive,
  search: Search,
  email: Mail,
  external: Globe,
  other: Boxes,
};

/** The silhouette encodes what kind of thing a node is, like classic architecture diagrams. */
export type Silhouette = 'client' | 'box' | 'cylinder' | 'stack' | 'external';

export function silhouetteOf(kind: NodeKind): Silhouette {
  switch (kind) {
    case 'frontend':
    case 'mobile':
      return 'client';
    case 'database':
    case 'cache':
    case 'search':
    case 'storage':
      return 'cylinder';
    case 'queue':
    case 'stream':
      return 'stack';
    case 'external':
    case 'email':
      return 'external';
    default:
      return 'box';
  }
}

/** Which tech says the most about a node: the engine, then the framework, then the language. */
const LOGO_PRIORITY: TechCategory[] = [
  'database',
  'cache',
  'queue',
  'search',
  'storage',
  'email',
  'service',
  'framework',
  'infrastructure',
  'runtime',
  'protocol',
  'language',
];

/** The tech whose logo represents the node best, if any has a logo. */
export function logoTech(tech: readonly string[]): string | undefined {
  const withLogo = tech.filter((id) => {
    const slug = techInfo(id)?.icon;
    return slug !== undefined && TECH_ICONS[slug] !== undefined;
  });
  const rank = (id: string) => LOGO_PRIORITY.indexOf(techInfo(id)?.category ?? 'language');
  return [...withLogo].sort((a, b) => rank(a) - rank(b))[0];
}

/** Below this zoom the details are too small to read, so nodes show only their names, larger. */
export const CHIP_ZOOM = 0.45;

/** True while the map is zoomed out far enough for name-only chips. Re-renders only on crossing. */
export const useChipZoom = () => useViewportStore((s) => s.transform[2] < CHIP_ZOOM);

/** The tech logo when we have one, else an icon for the node kind. */
function NodeIcon({ node, size = 16 }: { node: GraphNode; size?: number }) {
  const tech = logoTech(node.node.tech ?? []);
  if (tech) {
    const icon = TECH_ICONS[techInfo(tech)?.icon ?? ''];
    if (icon) {
      return (
        <svg
          viewBox="0 0 24 24"
          width={size}
          height={size}
          role="img"
          aria-label={icon.title}
          fill="currentColor"
        >
          <path d={icon.path} />
        </svg>
      );
    }
  }
  const Icon = KIND_ICONS[node.kind];
  return <Icon size={size} strokeWidth={1.75} aria-hidden />;
}

const SEVERITY_COLOR: Record<Severity, string> = {
  critical: 'var(--err)',
  high: 'var(--err)',
  medium: 'var(--warn)',
  low: 'var(--text-3)',
};

/** How the node did in the latest tests in the chosen environment, and what they found. */
function useNodeHealth(id: string) {
  const env = useEnvironment((s) => s.env);
  const health = useTests((s) => (env ? healthOf(s.board[env]?.[id]) : undefined));
  const summary = useTests((s) => (env ? describeChecks(s.board[env]?.[id]) : ''));
  return { health, summary };
}

/** A status light: green when the node's checks passed, red when one failed. */
function HealthLight({ health, summary }: ReturnType<typeof useNodeHealth>) {
  if (!health) return null;
  return (
    <span
      role="img"
      aria-label={HEALTH_LABEL[health]}
      title={summary ? `${HEALTH_LABEL[health]}\n${summary}` : HEALTH_LABEL[health]}
      className="node-health"
      data-health={health}
    />
  );
}

export interface NodeIssues {
  count: number;
  worst: Severity;
}

/** A node on the map: shape for its kind, its logo, name, tech and what it exposes. */
export const NodeCard = memo(function NodeCard({ data, selected }: NodeProps<SystemFlowNode>) {
  const { node, issues } = data;
  const chip = useChipZoom();
  const health = useNodeHealth(node.id);
  const speed = useNodeSpeed(node.id);
  // Busy with calls seen live just now: the card's border glows.
  const busy = useBusy((s) => s.busy.has(node.id));
  const silhouette = silhouetteOf(node.kind);
  const style = { '--layer': `var(--layer-${node.layer})` } as React.CSSProperties;
  if (chip) {
    return (
      <div
        className={`node-card node-card--${silhouette} node-card--chip`}
        data-selected={selected ? 'true' : undefined}
        data-health={health.health}
        data-busy={busy ? 'true' : undefined}
        style={style}
      >
        <Handle type="target" position={Position.Left} className="node-handle" />
        <div className="flex min-h-0 flex-1 items-center gap-2.5">
          <span className="node-card__icon">
            <NodeIcon node={node} size={22} />
          </span>
          <span className="line-clamp-2 min-w-0 flex-1 break-words text-[24px] font-semibold leading-[1.05]">
            {node.label}
          </span>
          <HealthLight {...health} />
          {issues && (
            <span
              role="img"
              aria-label={`${issues.count} known issue${issues.count === 1 ? '' : 's'}`}
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ background: SEVERITY_COLOR[issues.worst] }}
            />
          )}
        </div>
        <Handle type="source" position={Position.Right} className="node-handle" />
      </div>
    );
  }
  const tech = (node.node.tech ?? []).slice(0, 3).map(techName).join(', ');
  const endpoints = node.endpointIds.length;
  return (
    <div
      className={`node-card node-card--${silhouette}`}
      data-selected={selected ? 'true' : undefined}
      data-health={health.health}
      data-busy={busy ? 'true' : undefined}
      style={style}
    >
      <Handle type="target" position={Position.Left} className="node-handle" />
      <div className="flex items-start gap-2.5">
        <span className="node-card__icon">
          <NodeIcon node={node} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold leading-tight">{node.label}</div>
          <div className="truncate text-[11.5px] text-text-3">{tech || node.kind}</div>
        </div>
        <HealthLight {...health} />
      </div>
      <div className="mt-auto flex items-center gap-2 text-[11px] text-text-3">
        {endpoints > 0 && (
          <span>
            {endpoints} endpoint{endpoints === 1 ? '' : 's'}
          </span>
        )}
        {node.node.confidence === 'inferred' && (
          <span title="Inferred from the code, not confirmed. Check this node.">inferred</span>
        )}
        <span className="ml-auto" />
        <SpeedBadge stat={speed} />
        {issues && (
          <span
            className="flex items-center gap-1"
            title={`${issues.count} known issue${issues.count === 1 ? '' : 's'}`}
            style={{ color: SEVERITY_COLOR[issues.worst] }}
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ background: SEVERITY_COLOR[issues.worst] }}
            />
            {issues.count}
          </span>
        )}
      </div>
      <Handle type="source" position={Position.Right} className="node-handle" />
    </div>
  );
});
