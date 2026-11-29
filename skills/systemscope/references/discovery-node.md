# Discovery: JavaScript and TypeScript

## Routes

The scanner reads **Express, Fastify, Hono, Koa and NestJS** routes, following routers across files and mounts with middleware, and routers handed to functions (`registerRoutes(app)`). For Fastify it follows plugins and `register(plugin, { prefix })`, `route({ method, url })`, fastify-plugin (which ignores the prefix), `@fastify/autoload` folders, and the file `fastify start` runs. For NestJS it reads `@Controller` paths (strings, arrays, `{ path, version }`), the route decorators, `setGlobalPrefix` with its `exclude`, and URI versioning; RouterModule prefixes are not read yet, so with RouterModule every route is inferred. For Next.js it reads App Router handlers (`app/**/route.ts`, by the methods they export) and Pages Router API routes (`pages/api/**`, every method), with route groups, private folders, catch-alls and `basePath`. For SvelteKit it reads `src/routes/**/+server.ts` by the handlers they export (`fallback` answers every other method), with `paths.base`; for Nuxt, `server/api/**` and `server/routes/**`, where a suffix such as `users.get.ts` names the method. Check its `inferred` routes by hand: their `note` says what it could not follow.

For other frameworks, read the routes yourself and mark them `confirmed` with their `file:line`:

| framework | where routes are | full path |
|---|---|---|
| NestJS with RouterModule | `RouterModule.register([{ path: 'admin', module: AdminModule }])`: the module's controllers sit under `admin` | global prefix + version + RouterModule path + controller path + method path |
| Remix | `app/routes/*.tsx` with `loader` (GET) and `action` (POST) | from the file name: dots are slashes, `$id` a parameter |

## Arrows (`uses:`)

| look for | arrow |
|---|---|
| `fetch(`, `axios.create({ baseURL })`, `ky`, `ofetch`, a generated API client, and where its base URL comes from (`import.meta.env.VITE_API_URL`, `process.env.API_URL`) | `{ to: <service>, protocol: http }` from the app or service that calls |
| `new WebSocket(url)`, `io(url)`, `new EventSource(url)` | `protocol: websocket` or `sse` |
| `pg`, `postgres`, Prisma `datasource db { provider = "postgresql" }`, TypeORM or Drizzle config | `{ to: <database>, protocol: sql, mode: read \| write \| readwrite }` |
| `mongoose.connect`, `MongoClient` | `protocol: mongodb` |
| `ioredis`, `redis.createClient` | `protocol: redis` to the cache |
| BullMQ `new Queue('name')` (producer) and `new Worker('name', …)` (consumer) | `{ to: <queue>, protocol: redis, mode: publish, topic: name }` from the producer; `mode: subscribe` from the worker |
| `kafkajs` `producer.send({ topic })`, `consumer.subscribe({ topic })` | `protocol: kafka` with `topic` |
| `@aws-sdk/client-s3`, `nodemailer`, `stripe`, `openai` | `s3`, `smtp`, or `http` to the external node |

Put `evidence` on every arrow: the line where the client is created or called.

## Endpoint details

- `auth`: the middleware on the route or router (`requireAuth`, `passport.authenticate('jwt')`, a Hono `jwt()`); `none` for public routes. Define a matching profile under `auth`.
- `touches`: the stores the handler reads or writes (`[db, cache]`).
- `limits`: rate limiters on the route or a parent router: `{ requests: 20, window: 60s }`.
- `handler`: `file:line` of the handler function, when it is not inline.

## Environment variables

Collect the names the code reads (`process.env.X`, `import.meta.env.VITE_X`) and the keys of `.env.example`. Never read real `.env` files' values. Use the names in placeholders: `connections: { db: "${env:DATABASE_URL}" }`.
