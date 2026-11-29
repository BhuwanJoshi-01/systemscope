import {
  applyOps,
  buildGraph,
  type EditOp,
  type Graph,
  type Manifest,
  type WorkspacePayload,
} from '@systemscope/spec';
import { useMemo } from 'react';
import { create } from 'zustand';

interface EditState {
  /** True while the map is being edited. */
  editing: boolean;
  /** The version of the manifest the edits are made against. */
  base: string | undefined;
  /** Unsaved edits, oldest first. */
  edits: EditOp[];
  /** Turns edit mode on, against a version of the manifest. */
  start: (version: string) => void;
  /** Leaves edit mode. Unsaved edits are dropped: callers ask first. */
  stop: () => void;
  push: (...edits: EditOp[]) => void;
  /** Takes back the last edit. */
  undo: () => void;
  discard: () => void;
  /** The edits are in the files now, at this version. */
  saved: (version: string) => void;
  /** Keeps the edits, on top of a newer version: they win where both changed the same thing. */
  rebase: (version: string) => void;
}

export const useEdit = create<EditState>((set) => ({
  editing: false,
  base: undefined,
  edits: [],
  start: (version) => set({ editing: true, base: version, edits: [] }),
  stop: () => set({ editing: false, base: undefined, edits: [] }),
  push: (...edits) => set((state) => ({ edits: [...state.edits, ...edits] })),
  undo: () => set((state) => ({ edits: state.edits.slice(0, -1) })),
  discard: () => set({ edits: [] }),
  saved: (version) => set({ base: version, edits: [] }),
  rebase: (version) => set({ base: version }),
}));

/**
 * The manifest with the unsaved edits applied: what the map and the inspector show while
 * editing. An edit that no longer fits, after someone else's change, is left out rather than
 * break the page; saving says why it cannot be written.
 */
export function draftOf(
  manifest: Manifest | undefined,
  edits: readonly EditOp[],
): Manifest | undefined {
  if (!manifest || edits.length === 0) return manifest;
  let draft = manifest;
  for (const edit of edits) {
    try {
      draft = applyOps(draft, [edit]);
    } catch {
      // Skipped: see above.
    }
  }
  return draft;
}

/** The workspace as the page shows it: with the unsaved edits, and the graph drawn from them. */
export function useDraft(payload: WorkspacePayload | undefined): {
  workspace: WorkspacePayload | undefined;
  graph: Graph | undefined;
} {
  const edits = useEdit((state) => state.edits);
  return useMemo(() => {
    if (!payload?.manifest) return { workspace: payload, graph: undefined };
    const manifest = draftOf(payload.manifest, edits) as Manifest;
    return { workspace: { ...payload, manifest }, graph: buildGraph(manifest) };
  }, [payload, edits]);
}
