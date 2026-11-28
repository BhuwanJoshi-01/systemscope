import { type FSWatcher, watch } from 'node:fs';
import { basename, dirname, relative } from 'node:path';
import { countBySeverity, type Diagnostic, type Manifest } from '@systemscope/spec';
import { type LoadedManifest, loadManifest } from '../manifest/load.ts';
import type { EventHub } from './events.ts';

/** What GET /api/workspace returns. */
export interface WorkspacePayload {
  path: string;
  projectRoot: string;
  /** Files relative to the manifest folder, the root first. */
  files: string[];
  version: string;
  /** The newest manifest that had no errors; kept while the file on disk is broken. */
  manifest?: Manifest;
  /** True when the file on disk has errors and `manifest` is the last good one. */
  stale: boolean;
  diagnostics: Diagnostic[];
}

export interface WorkspaceOptions {
  /** Wait this long after a change before reloading, so editors can finish writing. */
  debounceMs?: number;
}

/**
 * The manifest the runner serves. Reloads when any of its files change and
 * tells connected UIs through `workspace.changed`.
 */
export class Workspace {
  current: LoadedManifest | undefined;
  lastGood: LoadedManifest | undefined;
  private readonly watchers = new Map<string, FSWatcher>();
  private timer: NodeJS.Timeout | undefined;
  private readonly debounceMs: number;
  private reloading: Promise<void> | undefined;
  readonly manifestPath: string;
  private readonly hub: EventHub;

  constructor(manifestPath: string, hub: EventHub, options: WorkspaceOptions = {}) {
    this.manifestPath = manifestPath;
    this.hub = hub;
    this.debounceMs = options.debounceMs ?? 150;
  }

  /** Loads (or reloads) the manifest. Publishes an event when its content changed. */
  async load(origin: 'initial' | 'external' | 'save' = 'initial'): Promise<LoadedManifest> {
    const result = await loadManifest(this.manifestPath);
    const changed = this.current?.version !== result.version;
    this.current = result;
    if (result.manifest) this.lastGood = result;
    if (changed && origin !== 'initial') {
      const counts = countBySeverity(result.diagnostics);
      this.hub.publish('workspace.changed', {
        version: result.version,
        ok: result.manifest !== undefined,
        errors: counts.error,
        warnings: counts.warning,
        origin,
      });
    }
    this.syncWatchers(result.files);
    return result;
  }

  payload(): WorkspacePayload {
    const current = this.current;
    if (!current) throw new Error('Workspace.load() has not run yet.');
    const base = dirname(current.path);
    const shown = this.lastGood ?? current;
    const payload: WorkspacePayload = {
      path: current.path,
      projectRoot: shown.projectRoot,
      files: current.files.map((f) => relative(base, f) || basename(f)),
      version: current.version,
      stale: current.manifest === undefined && this.lastGood !== undefined,
      diagnostics: current.diagnostics,
    };
    if (shown.manifest) payload.manifest = shown.manifest;
    return payload;
  }

  /** Watches the folder of every manifest file; folders survive editors that replace files. */
  private syncWatchers(files: readonly string[]): void {
    const wanted = new Set(
      files.length ? files.map((f) => dirname(f)) : [dirname(this.manifestPath)],
    );
    for (const [dir, watcher] of this.watchers) {
      if (!wanted.has(dir)) {
        watcher.close();
        this.watchers.delete(dir);
      }
    }
    const names = new Set([...files, this.manifestPath].map((f) => basename(f)));
    for (const dir of wanted) {
      if (this.watchers.has(dir)) continue;
      try {
        const watcher = watch(dir, { persistent: false }, (_event, filename) => {
          if (filename && !names.has(filename.toString())) return;
          this.scheduleReload();
        });
        watcher.on('error', () => this.watchers.delete(dir));
        this.watchers.set(dir, watcher);
      } catch {
        // A folder that cannot be watched simply does not trigger live reloads.
      }
    }
  }

  private scheduleReload(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.reloading = (this.reloading ?? Promise.resolve())
        .then(() => this.load('external'))
        .then(
          () => undefined,
          () => undefined,
        );
    }, this.debounceMs);
  }

  close(): void {
    clearTimeout(this.timer);
    for (const watcher of this.watchers.values()) watcher.close();
    this.watchers.clear();
  }
}
