import type { Addition, DriftItem, LiveFinding } from '@systemscope/spec';

/** One line of the tray: something the code has that the map lacks, or the other way round. */
export interface TrayItem {
  key: string;
  /** The part to select on the map when the line is clicked. */
  node?: string;
  /** What it is: `GET /users/{id}`, `web → api`. */
  label: string;
  /** Where it is: `api/src/users.ts:12`. */
  at?: string;
  severity: DriftItem['severity'];
  /** The line to add to the manifest, and where it goes, when there is one. */
  paste?: { yaml: string; under: string; file: string };
  /** The same addition as data, for the map to make as an edit. */
  add?: Addition;
  message: string;
}

export interface TraySection {
  title: string;
  /** What to do about the items, in a few words. */
  hint: string;
  items: TrayItem[];
}

const SECTIONS: { kinds: DriftItem['kind'][]; title: string; hint: string }[] = [
  {
    kinds: ['endpoint-missing-in-map'],
    title: 'Routes not on the map',
    hint: 'Add each one to the part that serves it.',
  },
  {
    kinds: ['edge-missing-in-map'],
    title: 'Calls not on the map',
    hint: 'Add an arrow from the part that makes the call.',
  },
  {
    kinds: ['node-missing-in-map'],
    title: 'Services not on the map',
    hint: 'Add a node for each, or ignore one that is only a tool.',
  },
  {
    kinds: ['endpoint-missing-in-code'],
    title: 'Endpoints not in the code',
    hint: 'Removed, renamed, or served by code the scan cannot read.',
  },
  {
    kinds: ['code-folder-missing', 'evidence-stale'],
    title: 'Moved or deleted code',
    hint: 'Point the map at where the code is now.',
  },
];

/**
 * A path from the project root as the tray shows it: code from the project root, and the
 * manifest's own files from the manifest's folder, as everywhere else in the UI.
 */
export function shownPath(file: string, manifestDir: string): string {
  if (manifestDir === '' || manifestDir === '.') return file;
  return file.startsWith(`${manifestDir}/`) ? file.slice(manifestDir.length + 1) : file;
}

/** Finds an endpoint on the map by its reference, so it can be named by its method and path. */
export type EndpointLookup = (
  ref: string,
) => { method?: string | undefined; path?: string | undefined } | undefined;

/** The line an item stands for: its route, its arrow, or its endpoint. */
function labelOf(item: DriftItem, endpointOf: EndpointLookup): string {
  if (item.kind === 'edge-missing-in-map') {
    const to = /\bto:\s*([\w-]+)/.exec(item.suggestion?.yaml ?? '')?.[1];
    return to && item.node ? `${item.node} → ${to}` : item.message;
  }
  if (item.kind === 'node-missing-in-map') {
    return /^([\w-]+):/.exec(item.suggestion?.yaml ?? '')?.[1] ?? item.message;
  }
  if (item.route) {
    return `${item.route.method === 'ALL' ? 'ANY' : item.route.method} ${item.route.path}`;
  }
  if (item.endpoint) {
    const endpoint = endpointOf(item.endpoint);
    return endpoint?.method && endpoint.path
      ? `${endpoint.method} ${endpoint.path}`
      : item.endpoint;
  }
  return item.message;
}

/**
 * The tray's sections, in the order a person fixes them: what the code has first, then what the
 * map has, then code that moved. Notes, such as parts no detector covers, are left out.
 */
export function traySections(
  items: readonly DriftItem[],
  endpointOf: EndpointLookup = () => undefined,
  manifestDir = '',
): TraySection[] {
  const shown = (file: string) => shownPath(file, manifestDir);
  return SECTIONS.map(({ kinds, title, hint }) => ({
    title,
    hint,
    items: items
      .filter((item) => kinds.includes(item.kind))
      .map((item) => ({
        key: item.fingerprint,
        ...(item.node ? { node: item.node } : {}),
        label: labelOf(item, endpointOf),
        ...(item.at
          ? { at: item.at.line ? `${shown(item.at.file)}:${item.at.line}` : shown(item.at.file) }
          : {}),
        severity: item.severity,
        ...(item.suggestion
          ? {
              paste: {
                yaml: item.suggestion.yaml,
                under: item.suggestion.under,
                file: shown(item.suggestion.file),
              },
            }
          : {}),
        ...(item.suggestion?.add ? { add: item.suggestion.add } : {}),
        message: item.message,
      })),
  })).filter((section) => section.items.length > 0);
}

/** How many lines the tray shows, and how many of them make `systemscope check` fail. */
/** The title of the tray's section for live findings: also how the tray tells them apart. */
export const LIVE_SECTION = 'Seen live, not on the map';

/**
 * What live traffic showed that the map lacks, as a tray section: the same rows as differences
 * from the code, each with how often it was seen instead of where it is.
 */
export function liveSection(findings: readonly LiveFinding[]): TraySection | undefined {
  if (findings.length === 0) return undefined;
  return {
    title: LIVE_SECTION,
    hint: 'Live traffic showed these. Add what belongs on the map.',
    items: findings.map((finding) => ({
      key: `live:${finding.key}`,
      ...(finding.node ? { node: finding.node } : {}),
      label: finding.label,
      at: `seen ${finding.count.toLocaleString('en')} ${finding.count === 1 ? 'time' : 'times'}`,
      severity: 'info' as const,
      ...(finding.suggestion
        ? {
            paste: {
              yaml: finding.suggestion.yaml,
              under: finding.suggestion.under,
              file: finding.suggestion.file,
            },
            ...(finding.suggestion.add ? { add: finding.suggestion.add } : {}),
          }
        : {}),
      message: finding.message,
    })),
  };
}

export function trayCount(sections: readonly TraySection[]): { total: number; errors: number } {
  const items = sections.flatMap((section) => section.items);
  return { total: items.length, errors: items.filter((item) => item.severity === 'error').length };
}
