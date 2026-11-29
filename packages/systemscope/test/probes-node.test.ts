import { createHash } from 'node:crypto';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { buildGraph, Manifest } from '@systemscope/spec';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HostAllowlist } from '../src/guards/hosts.ts';
import { decodeMessage, encodeMessage } from '../src/probes/mongo.ts';
import { probeNode } from '../src/probes/node.ts';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
let web: HttpServer;
let badSocket: HttpServer;
let redis: Server;
let db: Server;
let mongo: Server;
const sockets = new Set<Socket>();
let base = '';
let bad = '';
let redisPort = 0;
let dbPort = 0;
let mongoPort = 0;

const port = (s: { address(): unknown }) => (s.address() as AddressInfo).port;
const track = (server: Server | HttpServer) =>
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

beforeAll(async () => {
  web = createHttpServer((req, res) => {
    res.writeHead(req.url === '/down' ? 503 : 200).end('ok');
  });
  web.on('upgrade', (req, socket) => {
    const accept = createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}${GUID}`)
      .digest('base64');
    socket.end(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  badSocket = createHttpServer();
  badSocket.on('upgrade', (_req, socket) => {
    socket.end(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: wrong\r\n\r\n',
    );
  });
  redis = createServer((socket) => {
    socket.on('data', (chunk) => {
      const text = chunk.toString();
      if (text.includes('PING')) socket.write('+PONG\r\n');
      else if (text.includes('INFO')) socket.write('$15\r\nredis_version:7\r\n');
    });
  });
  db = createServer(() => {});
  // A stand-in MongoDB: answers hello and buildInfo, as a primary of rs0 would.
  mongo = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let read = decodeMessage(buffer); read; read = decodeMessage(buffer)) {
        buffer = buffer.subarray(read.used);
        const command = Object.keys(read.reply)[0];
        socket.write(
          encodeMessage(
            1,
            command === 'hello'
              ? { isWritablePrimary: true, setName: 'rs0', ok: 1 }
              : { version: '7.0.4', ok: 1 },
          ),
        );
      }
    });
  });
  for (const server of [web, badSocket, redis, db, mongo]) {
    track(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  }
  base = `http://127.0.0.1:${port(web)}`;
  bad = `http://127.0.0.1:${port(badSocket)}`;
  redisPort = port(redis);
  dbPort = port(db);
  mongoPort = port(mongo);
});

afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  for (const server of [web, badSocket, redis, db, mongo])
    await new Promise((resolve) => server.close(() => resolve(null)));
});

function setup() {
  const manifest = Manifest.parse({
    version: 1,
    name: 'probes',
    nodes: {
      api: { kind: 'service', health: { path: '/health' } },
      down: { kind: 'service', health: { path: '/down' } },
      live: { kind: 'service', health: { probe: 'websocket', path: '/live' } },
      broken: { kind: 'service', health: { probe: 'websocket' } },
      cache: { kind: 'cache', tech: ['redis'] },
      db: { kind: 'database', tech: ['postgresql'] },
      signed: { kind: 'database', tech: ['postgresql'] },
      pay: { kind: 'external' },
      worker: { kind: 'worker' },
      web: { kind: 'frontend' },
      far: { kind: 'database', tech: ['mysql'] },
      docs: { kind: 'database', tech: ['mongodb'] },
      cluster: { kind: 'database', tech: ['mongodb'] },
      set: { kind: 'database', tech: ['mongodb'] },
      plain: { kind: 'database', tech: ['mongodb'] },
    },
    environments: {
      local: {
        urls: { api: base, down: base, live: base, broken: bad },
        connections: {
          cache: '${env:REDIS_URL}',
          db: `postgres://127.0.0.1:${dbPort}/shop`,
          signed: `postgres://shop:pw@127.0.0.1:${dbPort}/shop`,
          far: 'mysql://db.elsewhere.example:3306/x',
          docs: `mongodb://127.0.0.1:${mongoPort}/shop`,
          cluster: 'mongodb+srv://cluster0.example.net/shop',
          set: 'mongodb://127.0.0.1:27017,127.0.0.1:27018/?replicaSet=rs0',
          plain: `tcp://127.0.0.1:${mongoPort}`,
        },
      },
    },
  });
  const graph = buildGraph(manifest);
  const environment = manifest.environments?.local ?? {};
  const allowlist = new HostAllowlist([
    base,
    bad,
    `postgres://127.0.0.1:${dbPort}`,
    `mongodb://127.0.0.1:${mongoPort}`,
  ]);
  const deps = {
    allowlist,
    resolve: async (template: string) =>
      template.replace('${env:REDIS_URL}', `redis://127.0.0.1:${redisPort}`),
    options: { timeoutMs: 1_000 },
  };
  const probe = (id: string) => {
    const node = graph.nodes.get(id);
    if (!node) throw new Error(`no node ${id}`);
    return probeNode(node, environment, deps);
  };
  return { probe };
}

describe('probeNode', () => {
  it('checks HTTP nodes on their health path', async () => {
    const { probe } = setup();
    expect(await probe('api')).toMatchObject({
      kind: 'http',
      result: { ok: true, detail: '200 OK' },
    });
    expect(await probe('down')).toMatchObject({
      kind: 'http',
      result: { ok: false, error: '/down answered 503.' },
    });
  });

  it('opens a WebSocket and checks the server accepted the key', async () => {
    const { probe } = setup();
    expect(await probe('live')).toMatchObject({ kind: 'websocket', result: { ok: true } });
    expect(await probe('broken')).toMatchObject({
      result: {
        ok: false,
        error: 'The server switched protocols but did not accept the WebSocket key.',
      },
    });
  });

  it('checks Redis through a connection that hides in a secret', async () => {
    const { probe } = setup();
    expect(await probe('cache')).toMatchObject({
      kind: 'redis',
      result: { ok: true, detail: 'PONG' },
    });
  });

  it('connects to databases without a user, saying how to get a sign-in check', async () => {
    const { probe } = setup();
    expect(await probe('db')).toMatchObject({
      kind: 'postgres',
      result: { ok: true },
      note: 'Checked with a TCP connection; a postgres:// connection with a user name and password gives a sign-in check.',
    });
  });

  it('signs in to databases whose connection names a user', async () => {
    const { probe } = setup();
    // The stand-in accepts the connection but never speaks Postgres.
    expect(await probe('signed')).toMatchObject({
      kind: 'postgres',
      result: { ok: false, error: `No answer from 127.0.0.1:${dbPort} within 1 s.` },
    });
  });

  it('says hello to MongoDB, and tells the part it plays and its version', async () => {
    const { probe } = setup();
    expect(await probe('docs')).toMatchObject({
      kind: 'mongodb',
      result: {
        ok: true,
        target: `127.0.0.1:${mongoPort}`,
        detail: 'the primary of rs0',
        version: '7.0.4',
      },
    });
    // Another kind of address still gets a connection, and says how to get the hello check.
    expect(await probe('plain')).toMatchObject({
      kind: 'mongodb',
      result: { ok: true },
      note: 'Checked with a TCP connection; a mongodb://host:27017 connection gives a hello check.',
    });
  });

  it('follows no MongoDB servers named in DNS or in a list, saying which to give', async () => {
    const { probe } = setup();
    expect(await probe('cluster')).toEqual({
      node: 'cluster',
      skipped:
        'A mongodb+srv:// address finds its servers through DNS; give one of them, such as mongodb://db1:27017, to check it.',
    });
    expect(await probe('set')).toEqual({
      node: 'set',
      skipped:
        'Its connection lists several servers; give one of them, such as mongodb://db1:27017, to check it.',
    });
  });

  it('refuses connections outside the environment', async () => {
    const { probe } = setup();
    expect(await probe('far')).toMatchObject({
      kind: 'mysql',
      result: { ok: false, error: expect.stringContaining('is not one of this environment') },
    });
  });

  it('skips what should not or cannot be checked, saying why', async () => {
    const { probe } = setup();
    expect(await probe('pay')).toEqual({ node: 'pay', skipped: 'An external is not checked.' });
    expect(await probe('worker')).toEqual({
      node: 'worker',
      skipped: 'It has no connection in this environment.',
    });
    expect(await probe('web')).toEqual({
      node: 'web',
      skipped: 'It has no URL in this environment.',
    });
  });
});
