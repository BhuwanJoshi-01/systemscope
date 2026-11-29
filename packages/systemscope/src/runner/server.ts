import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { getRequestListener } from '@hono/node-server';
import type { RunRecord } from '@systemscope/spec';
import { configDir, loadUserConfig } from '../config/user-config.ts';
import { LiveService } from '../live/service.ts';
import type { StatsBook } from '../runs/stats.ts';
import { EventTail } from '../runs/tail.ts';
import { TrustStore } from '../trust/store.ts';
import { createApp } from './app.ts';
import { CallService } from './calls.ts';
import { EventHub } from './events.ts';
import { createOtlpApp, OTLP_TRACES } from './live-routes.ts';
import { createSessions } from './session.ts';
import { resolveUiDir } from './static.ts';
import { Workspace } from './workspace.ts';

export const DEFAULT_PORT = 7357;

export interface StartOptions {
  manifestPath: string;
  /** Port to use; 0 picks a free one. Defaults to 7357, trying the next ports when busy. */
  port?: number;
  /** When false, a busy port is an error instead of trying the next one. */
  portFallback?: boolean;
  /** Fixed startup token (tests); random otherwise. */
  token?: string;
  uiDir?: string;
  debounceMs?: number;
  /** SystemScope's own settings folder (trust, allowFiles); the user's by default. */
  configDir?: string;
  /** False when the project has no code to compare the map with, like the demo. */
  drift?: boolean;
  /**
   * Also take spans at this address, for exporters that cannot reach 127.0.0.1, such as
   * services in containers. Only spans: no page and no API.
   */
  otlpListen?: { host: string; port: number };
}

export interface RunningRunner {
  port: number;
  /** The link to open: includes the one-time token. */
  url: string;
  workspace: Workspace;
  hub: EventHub;
  calls: CallService;
  /** Settings in the user's config file that were ignored, and why. */
  configProblems: string[];
  /** Where the extra listener for spans takes them, when there is one. */
  otlpUrl?: string;
  close(): Promise<void>;
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

/** Starts the runner: loads the workspace, binds to 127.0.0.1 and serves the API and UI. */
export async function startRunner(options: StartOptions): Promise<RunningRunner> {
  const hub = new EventHub();
  const workspace = new Workspace(options.manifestPath, hub, { debounceMs: options.debounceMs });
  await workspace.load();

  const server = createServer();
  const wanted = options.port ?? DEFAULT_PORT;
  const attempts = options.portFallback === false || wanted === 0 ? 1 : 10;
  let port = -1;
  for (let i = 0; i < attempts; i++) {
    try {
      port = await listen(server, wanted === 0 ? 0 : wanted + i);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || i === attempts - 1) {
        workspace.close();
        throw error;
      }
    }
  }

  const settingsDir = options.configDir ?? configDir();
  const settings = await loadUserConfig(settingsDir);
  // Run results live next to the manifest; the folder ignores itself in git.
  const dataDir = join(dirname(options.manifestPath), '.systemscope');
  const calls = new CallService({
    workspace,
    trust: new TrustStore(join(settingsDir, 'trust.json')),
    allowFiles: settings.config.allowFiles,
    hub,
    dataDir,
  });
  // Every finished run, from here or elsewhere, feeds the stats; the page hears when they move.
  await calls.rebuildStats();
  const stopStats = followStats(hub, calls.stats);
  // Runs started elsewhere (a terminal, an agent, CI on this machine) appear live too.
  const tail = new EventTail({
    dir: join(dataDir, 'events'),
    onEvent: (event) => hub.publish(event.type, event.data),
  });
  await tail.start();
  // Live mode: spans from OpenTelemetry exporters, placed on the map, kept in memory only.
  const live = new LiveService({
    workspace: () => {
      const loaded = workspace.lastGood;
      return loaded?.manifest && loaded.graph
        ? { version: loaded.version, manifest: loaded.manifest, graph: loaded.graph }
        : undefined;
    },
    publish: (event) => hub.publish('live.hops', event),
    redactor: calls.redactor,
    endpoint: `http://127.0.0.1:${port}/v1/traces`,
    manifestFile: () => basename(options.manifestPath),
  });
  const sessions = createSessions(port, options.token);
  const app = createApp({
    port,
    manifestPath: options.manifestPath,
    sessions,
    hub,
    workspace,
    calls,
    live,
    uiDir: options.uiDir ?? resolveUiDir(),
    ...(options.drift === false ? { drift: false } : {}),
  });
  server.on('request', getRequestListener(app.fetch));

  let otlp: Server | undefined;
  let otlpUrl: string | undefined;
  if (options.otlpListen) {
    const { host, port: wantedPort } = options.otlpListen;
    const listener = createServer(getRequestListener(createOtlpApp(live).fetch));
    try {
      const bound = await new Promise<number>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(wantedPort, host, () => resolve((listener.address() as AddressInfo).port));
      });
      otlp = listener;
      otlpUrl = `http://${host.includes(':') ? `[${host}]` : host}:${bound}${OTLP_TRACES}`;
    } catch (error) {
      tail.stop();
      stopStats();
      live.close();
      workspace.close();
      server.close();
      throw error;
    }
  }

  return {
    port,
    url: `http://127.0.0.1:${port}/?token=${sessions.token}`,
    workspace,
    hub,
    calls,
    configProblems: settings.problems,
    ...(otlpUrl ? { otlpUrl } : {}),
    close: () =>
      new Promise<void>((resolve) => {
        tail.stop();
        stopStats();
        live.close();
        workspace.close();
        otlp?.closeAllConnections();
        otlp?.close();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/**
 * Records every finished run in the stats and says `stats.updated` for its environment, at most
 * every 300 ms, so a long suite does not flood the page. Returns a function that stops it.
 */
export function followStats(hub: EventHub, stats: StatsBook): () => void {
  const pending = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  const unsubscribe = hub.subscribe((event) => {
    if (event.type !== 'run.finished') return;
    const run = event.data as RunRecord;
    stats.record(run);
    pending.add(run.env);
    timer ??= setTimeout(() => {
      timer = undefined;
      for (const env of pending) hub.publish('stats.updated', { env });
      pending.clear();
    }, 300);
  });
  return () => {
    unsubscribe();
    if (timer) clearTimeout(timer);
  };
}
