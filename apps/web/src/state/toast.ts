import { create } from 'zustand';

/** How long a message stays: long enough to read two short sentences. */
export const TOAST_MS = 5000;

interface ToastState {
  /** What was just done, said once and then cleared. A new id restarts the fade-in. */
  message: { id: number; text: string } | undefined;
  show(text: string): void;
  clear(): void;
}

let timer: ReturnType<typeof setTimeout> | undefined;
let next = 0;

/**
 * A short message after an action that leaves nothing else on screen to show it worked, such as
 * copying from the command palette, which closes.
 */
export const useToast = create<ToastState>((set) => ({
  message: undefined,
  show(text) {
    next += 1;
    set({ message: { id: next, text } });
    clearTimeout(timer);
    timer = setTimeout(() => set({ message: undefined }), TOAST_MS);
  },
  clear() {
    clearTimeout(timer);
    set({ message: undefined });
  },
}));
