import type { Server as NetServer } from 'node:net';
import {
  createDemoApi,
  createDemoPage,
  createDemoSearch,
  type DemoCredentials,
  listenOn,
} from './mock-api.ts';
import { createDemoDatabase, createDemoRedis } from './stand-ins.ts';
import { DemoTracer } from './tracing.ts';

/** Where the demo manifest's local environment expects each service. */
export const DEMO_PORTS = {
  api: 4401,
  search: 4402,
  web: 4410,
  admin: 4411,
  cache: 4379,
  db: 4432,
} as const;

export interface DemoServices {
  /** Services that could not start, in plain words; the map still works without them. */
  problems: string[];
  /** The ports that did start, by service. */
  ports: Partial<Record<keyof typeof DEMO_PORTS, number>>;
  /** Traces the stand-ins' work; it sends spans once it is told where the runner is. */
  tracer: DemoTracer;
  close(): Promise<void>;
}

const NAMES: Record<keyof typeof DEMO_PORTS, string> = {
  api: 'the demo API',
  search: 'the demo search service',
  web: 'the demo web shop',
  admin: 'the demo admin app',
  cache: 'the demo Redis stand-in',
  db: 'the demo database stand-in',
};

/** A server and how to close it without waiting on open connections. */
interface Running {
  server: NetServer;
  close(): Promise<void>;
}

/** HTTP servers can drop their own connections. */
const http = (server: import('node:http').Server): Running => ({
  server,
  close: () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    }),
});

/**
 * Starts stand-ins for Demo Shop's services on the ports its manifest lists, so calls and tests
 * from the demo get real answers. A busy port is reported, not fatal.
 */
export async function startDemoServices(
  credentials: DemoCredentials,
  ports: Record<keyof typeof DEMO_PORTS, number> = DEMO_PORTS,
): Promise<DemoServices> {
  const servers: Running[] = [];
  const problems: string[] = [];
  const started: DemoServices['ports'] = {};
  const tracer = new DemoTracer();
  const make: Record<keyof typeof DEMO_PORTS, () => Running> = {
    api: () => http(createDemoApi(credentials, 1500, tracer)),
    search: () => http(createDemoSearch()),
    web: () => http(createDemoPage('Demo Shop')),
    admin: () => http(createDemoPage('Demo Shop admin')),
    cache: () => createDemoRedis(),
    db: () => createDemoDatabase(),
  };
  for (const name of Object.keys(make) as (keyof typeof DEMO_PORTS)[]) {
    const running = make[name]();
    try {
      started[name] = await listenOn(running.server, ports[name]);
      servers.push(running);
    } catch (error) {
      const busy = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
      problems.push(
        busy
          ? `Port ${ports[name]} is in use, so ${NAMES[name]} will not answer.`
          : `${NAMES[name]} could not start: ${(error as Error).message}`,
      );
    }
  }
  return {
    problems,
    ports: started,
    tracer,
    close: async () => {
      await tracer.stop();
      await Promise.all(servers.map((running) => running.close()));
    },
  };
}
