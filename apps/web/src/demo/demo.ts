import { Manifest, type WorkspacePayload } from '@systemscope/spec';
import { create } from 'zustand';

/** Why the demo is showing: the address asked for it, or no runner answered. */
export type DemoReason = 'requested' | 'no-runner';

/** True when the address asks for the demo, as in `?demo=1`. */
export function demoRequested(search: string): boolean {
  const params = new URLSearchParams(search);
  if (!params.has('demo')) return false;
  const value = (params.get('demo') ?? '').toLowerCase();
  return value !== '0' && value !== 'false' && value !== 'no';
}

interface DemoState {
  reason: DemoReason | null;
  start(reason: DemoReason): void;
}

/** Whether the app shows the bundled demo instead of a runner's workspace, and why. */
export const useDemo = create<DemoState>((set) => ({
  reason:
    typeof window !== 'undefined' && demoRequested(window.location.search) ? 'requested' : null,
  start: (reason) => set({ reason }),
}));

/** Wraps a parsed demo manifest the way the runner wraps a workspace. */
export function demoWorkspace(raw: unknown): WorkspacePayload {
  return {
    path: 'demo-shop/systemscope.yaml',
    projectRoot: 'demo-shop',
    files: ['systemscope.yaml'],
    version: 'demo',
    manifest: Manifest.parse(raw),
    stale: false,
    diagnostics: [],
  };
}

/**
 * The bundled demo, shaped like the runner's answer. It is a separate chunk loaded only when
 * the demo shows, so opening your own project never downloads it.
 */
export async function loadDemoWorkspace(): Promise<WorkspacePayload> {
  const [{ parse }, { default: text }] = await Promise.all([
    import('yaml'),
    import('../../../../examples/demo-shop/systemscope.yaml?raw'),
  ]);
  return demoWorkspace(parse(text));
}
