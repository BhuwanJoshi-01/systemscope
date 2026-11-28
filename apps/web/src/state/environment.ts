import type { Manifest } from '@systemscope/spec';
import { create } from 'zustand';

const storageKey = (manifestPath: string) => `systemscope.env:${manifestPath}`;

/**
 * The environment to show: the one this browser chose last for this manifest, if it still
 * exists, else the one the manifest marks `default`, else the first.
 */
export function pickEnvironment(
  manifest: Manifest | undefined,
  saved?: string | null,
): string | null {
  const ids = Object.keys(manifest?.environments ?? {});
  if (saved && ids.includes(saved)) return saved;
  const marked = ids.find((id) => manifest?.environments?.[id]?.default);
  return marked ?? ids[0] ?? null;
}

function readSaved(manifestPath: string): string | null {
  try {
    return window.localStorage.getItem(storageKey(manifestPath));
  } catch {
    return null;
  }
}

interface EnvironmentState {
  /** The chosen environment's id, or null when the manifest has none. */
  env: string | null;
  /** Picks the environment for a (new or changed) manifest, keeping the choice when it still exists. */
  sync(manifest: Manifest | undefined, manifestPath: string): void;
  choose(env: string, manifestPath: string): void;
}

/** Which environment the Console, tests and probes call. Remembered per manifest in this browser. */
export const useEnvironment = create<EnvironmentState>((set, get) => ({
  env: null,
  sync(manifest, manifestPath) {
    const next = pickEnvironment(manifest, get().env ?? readSaved(manifestPath));
    if (next !== get().env) set({ env: next });
  },
  choose(env, manifestPath) {
    try {
      window.localStorage.setItem(storageKey(manifestPath), env);
    } catch {
      // Storage can be blocked; the choice then lasts until the tab closes.
    }
    set({ env });
  },
}));
