import type { Server } from 'node:http';
import {
  createDemoApi,
  createDemoPage,
  createDemoSearch,
  type DemoCredentials,
  listenOn,
} from './mock-api.ts';

/** Where the demo manifest's local environment expects each service. */
export const DEMO_PORTS = { api: 4401, search: 4402, web: 4410, admin: 4411 } as const;

export interface DemoServices {
  /** Services that could not start, in plain words; the map still works without them. */
  problems: string[];
  /** The ports that did start, by service. */
  ports: Partial<Record<keyof typeof DEMO_PORTS, number>>;
  close(): Promise<void>;
}

const NAMES: Record<keyof typeof DEMO_PORTS, string> = {
  api: 'the demo API',
  search: 'the demo search service',
  web: 'the demo web shop',
  admin: 'the demo admin app',
};

/**
 * Starts stand-ins for Demo Shop's services on the ports its manifest lists, so calls and tests
 * from the demo get real answers. A busy port is reported, not fatal.
 */
export async function startDemoServices(
  credentials: DemoCredentials,
  ports: Record<keyof typeof DEMO_PORTS, number> = DEMO_PORTS,
): Promise<DemoServices> {
  const servers: Server[] = [];
  const problems: string[] = [];
  const started: DemoServices['ports'] = {};
  const make: Record<keyof typeof DEMO_PORTS, () => Server> = {
    api: () => createDemoApi(credentials),
    search: () => createDemoSearch(),
    web: () => createDemoPage('Demo Shop'),
    admin: () => createDemoPage('Demo Shop admin'),
  };
  for (const name of Object.keys(make) as (keyof typeof DEMO_PORTS)[]) {
    const server = make[name]();
    try {
      started[name] = await listenOn(server, ports[name]);
      servers.push(server);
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
    close: async () => {
      await Promise.all(
        servers.map(
          (server) =>
            new Promise<void>((resolve) => {
              server.closeAllConnections();
              server.close(() => resolve());
            }),
        ),
      );
    },
  };
}
