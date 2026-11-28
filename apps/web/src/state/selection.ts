import { create } from 'zustand';

export type Selection =
  | { kind: 'node'; id: string }
  | { kind: 'edge'; id: string }
  | { kind: 'group'; id: string }
  | { kind: 'endpoint'; id: string };

interface SelectionState {
  selected: Selection | null;
  select(selection: Selection | null): void;
}

/** What the inspector shows. Shared by the map, the tables and the command palette. */
export const useSelection = create<SelectionState>((set) => ({
  selected: null,
  select: (selected) => set({ selected }),
}));
