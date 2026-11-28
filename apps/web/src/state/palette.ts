import { create } from 'zustand';

interface PaletteState {
  open: boolean;
  setOpen(open: boolean): void;
}

/** Whether the command palette is open. Ctrl+K or the Search button opens it. */
export const usePalette = create<PaletteState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

const isMac = typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.userAgent);

/** How the shortcut is written on this computer. */
export const PALETTE_SHORTCUT = isMac ? '⌘K' : 'Ctrl K';
