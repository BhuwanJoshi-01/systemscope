import { type Graph, techName } from '@systemscope/spec';
import { PAGES, type PageId } from '../router.ts';
import type { Selection } from '../state/selection.ts';

export type PaletteAction =
  | { type: 'select'; selection: Selection }
  | { type: 'navigate'; page: PageId }
  | { type: 'toggle-theme' }
  | { type: 'copy-mermaid' };

export interface PaletteEntry {
  /** Unique within the palette. */
  key: string;
  title: string;
  /** A second line: a summary or the technology. */
  detail?: string;
  /** Shown on the right: what kind of thing this is, or where it lives. */
  hint: string;
  /** Extra words that should find this entry. */
  keywords?: string;
  action: PaletteAction;
}

/** Everything the palette can jump to or do, in the order shown before anything is typed. */
export function paletteEntries(graph: Graph | undefined, theme: 'dark' | 'light'): PaletteEntry[] {
  const entries: PaletteEntry[] = PAGES.map((page) => ({
    key: `page:${page.id}`,
    title: page.label,
    hint: 'page',
    keywords: 'go open show',
    action: { type: 'navigate', page: page.id },
  }));
  entries.push({
    key: 'action:theme',
    title: `Switch to the ${theme === 'dark' ? 'light' : 'dark'} theme`,
    hint: 'action',
    keywords: 'theme dark light colour color appearance',
    action: { type: 'toggle-theme' },
  });
  if (!graph) return entries;
  entries.push({
    key: 'action:mermaid',
    title: 'Copy the map as Mermaid',
    detail: 'A chart GitHub draws in a README or an issue',
    hint: 'action',
    keywords: 'export mermaid diagram chart markdown readme issue share copy',
    action: { type: 'copy-mermaid' },
  });

  for (const node of graph.nodes.values()) {
    const tech = (node.node.tech ?? []).map(techName).join(', ');
    entries.push({
      key: `node:${node.id}`,
      title: node.label,
      ...(tech ? { detail: tech } : {}),
      hint: node.kind,
      keywords: [node.id, node.node.description, ...(node.node.tags ?? [])]
        .filter(Boolean)
        .join(' '),
      action: { type: 'select', selection: { kind: 'node', id: node.id } },
    });
  }
  for (const entry of graph.endpoints.values()) {
    const { endpoint } = entry;
    const target = endpoint.path ?? endpoint.operation ?? endpoint.channel ?? entry.id;
    entries.push({
      key: `endpoint:${entry.ref}`,
      title: endpoint.method ? `${endpoint.method} ${target}` : target,
      ...(endpoint.summary ? { detail: endpoint.summary } : {}),
      hint: graph.nodes.get(entry.node)?.label ?? entry.node,
      keywords: [entry.ref, ...(endpoint.tags ?? [])].join(' '),
      action: { type: 'select', selection: { kind: 'endpoint', id: entry.ref } },
    });
  }
  for (const edge of graph.edges) {
    const from = graph.nodes.get(edge.from)?.label ?? edge.from;
    const to = graph.nodes.get(edge.to)?.label ?? edge.to;
    entries.push({
      key: `edge:${edge.id}`,
      title: `${from} → ${to}`,
      ...(edge.label ? { detail: edge.label } : {}),
      hint: edge.protocol,
      keywords: [edge.id, edge.mode, edge.name, 'connection uses calls'].filter(Boolean).join(' '),
      action: { type: 'select', selection: { kind: 'edge', id: edge.id } },
    });
  }
  for (const group of graph.groups.values()) {
    entries.push({
      key: `group:${group.id}`,
      title: group.label ?? group.id,
      detail: `${group.nodes.length} node${group.nodes.length === 1 ? '' : 's'}`,
      hint: 'group',
      keywords: group.id,
      action: { type: 'select', selection: { kind: 'group', id: group.id } },
    });
  }
  return entries;
}

const WORD_BREAK = /[\s./:_\-{}()→,]+/;

/** How well one query word matches one text: 0 is no match, higher is better. */
export function matchScore(text: string, word: string): number {
  const t = text.toLowerCase();
  if (!word) return 1;
  if (t === word) return 100;
  if (t.startsWith(word)) return 80;
  if (t.split(WORD_BREAK).some((part) => part.startsWith(word))) return 60;
  const at = t.indexOf(word);
  if (at >= 0) return 40 - Math.min(at, 20) / 2;
  // The letters in order, as in "pgs" for "postgres".
  let i = 0;
  for (const ch of t) {
    if (ch === word[i]) i += 1;
    if (i === word.length) return 10;
  }
  return 0;
}

/**
 * Entries that match every word of the query, best first. The title counts most, then the
 * hint and detail, then keywords. With no query, the original order is kept.
 */
export function searchPalette(entries: PaletteEntry[], query: string, limit = 50): PaletteEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return entries.slice(0, limit);
  const scored: { entry: PaletteEntry; score: number; index: number }[] = [];
  entries.forEach((entry, index) => {
    let total = 0;
    for (const word of words) {
      const best = Math.max(
        matchScore(entry.title, word),
        matchScore(entry.hint, word) * 0.7,
        matchScore(entry.detail ?? '', word) * 0.6,
        matchScore(entry.keywords ?? '', word) * 0.5,
      );
      if (best === 0) return;
      total += best;
    }
    scored.push({ entry, score: total, index });
  });
  return scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((s) => s.entry);
}

/** Where a selection opens: the endpoints table keeps endpoints; everything else shows on the map. */
export function pageForSelection(selection: Selection, current: PageId): PageId {
  if (current === 'map') return 'map';
  if (current === 'endpoints' && selection.kind === 'endpoint') return 'endpoints';
  return 'map';
}
