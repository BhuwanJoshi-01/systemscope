/**
 * The technology catalog: what the ids in a node's `tech` list mean. The UI
 * uses it for names, icons and the Stack page; the runner uses the latency
 * ballparks as default budgets until a manifest sets its own.
 */

import type { Budget } from './schema/primitives.ts';

export type TechCategory =
  | 'language'
  | 'framework'
  | 'runtime'
  | 'database'
  | 'cache'
  | 'queue'
  | 'search'
  | 'storage'
  | 'email'
  | 'service'
  | 'infrastructure'
  | 'protocol';

export interface TechInfo {
  name: string;
  category: TechCategory;
  /** One plain sentence: what it is. */
  description: string;
  /** Typical latency of one simple operation on a local or same-region network. A rough order of magnitude, not a promise. */
  typical?: { minMs: number; maxMs: number; operation: string };
  docs?: string;
  /** simple-icons slug, when the project publishes a logo. */
  icon?: string;
}

const t = (
  name: string,
  category: TechCategory,
  description: string,
  extra: Omit<TechInfo, 'name' | 'category' | 'description'> = {},
): TechInfo => ({ name, category, description, ...extra });

export const TECH_CATALOG: Record<string, TechInfo> = {
  // Languages
  typescript: t('TypeScript', 'language', 'JavaScript with types, checked before the code runs.', {
    icon: 'typescript',
    docs: 'https://www.typescriptlang.org/docs/',
  }),
  javascript: t(
    'JavaScript',
    'language',
    'The language of the web, also used on servers with Node.js.',
    { icon: 'javascript' },
  ),
  python: t('Python', 'language', 'A general-purpose language popular for APIs, data and AI.', {
    icon: 'python',
    docs: 'https://docs.python.org/3/',
  }),
  go: t(
    'Go',
    'language',
    'A compiled language from Google, known for fast, simple network services.',
    { icon: 'go', docs: 'https://go.dev/doc/' },
  ),
  java: t('Java', 'language', 'A long-established language for large backend systems on the JVM.', {
    icon: 'openjdk',
  }),
  kotlin: t(
    'Kotlin',
    'language',
    'A modern JVM language, common for Android and Spring services.',
    { icon: 'kotlin' },
  ),
  csharp: t('C#', 'language', "Microsoft's language for .NET applications.", { icon: 'dotnet' }),
  ruby: t('Ruby', 'language', 'A dynamic language best known for Ruby on Rails.', { icon: 'ruby' }),
  php: t(
    'PHP',
    'language',
    'A server-side language that powers much of the web, including Laravel.',
    { icon: 'php' },
  ),
  rust: t('Rust', 'language', 'A compiled language focused on speed and memory safety.', {
    icon: 'rust',
  }),
  swift: t('Swift', 'language', "Apple's language for iOS and macOS apps.", { icon: 'swift' }),
  dart: t('Dart', 'language', 'The language behind Flutter apps.', { icon: 'dart' }),
  elixir: t(
    'Elixir',
    'language',
    'A functional language on the Erlang VM, built for concurrency.',
    { icon: 'elixir' },
  ),

  // Frontend and app frameworks
  react: t('React', 'framework', 'A library for building user interfaces from components.', {
    icon: 'react',
    docs: 'https://react.dev',
  }),
  'react-native': t('React Native', 'framework', 'React for native iOS and Android apps.', {
    icon: 'react',
  }),
  vue: t('Vue', 'framework', 'A progressive framework for building web interfaces.', {
    icon: 'vuedotjs',
  }),
  svelte: t(
    'Svelte',
    'framework',
    'A compiler that turns components into small, fast JavaScript.',
    { icon: 'svelte' },
  ),
  angular: t('Angular', 'framework', "Google's full framework for web applications.", {
    icon: 'angular',
  }),
  nextjs: t('Next.js', 'framework', 'A React framework with server rendering and API routes.', {
    icon: 'nextdotjs',
  }),
  nuxt: t('Nuxt', 'framework', 'A Vue framework with server rendering.', { icon: 'nuxt' }),
  sveltekit: t('SvelteKit', 'framework', 'The application framework for Svelte.', {
    icon: 'svelte',
  }),
  remix: t('Remix', 'framework', 'A React framework built on web standards.', { icon: 'remix' }),
  vite: t('Vite', 'framework', 'A fast build tool and dev server for web projects.', {
    icon: 'vite',
  }),
  flutter: t(
    'Flutter',
    'framework',
    "Google's toolkit for apps on mobile, web and desktop from one codebase.",
    { icon: 'flutter' },
  ),

  // Backend frameworks
  express: t('Express', 'framework', 'A minimal web framework for Node.js.', {
    icon: 'express',
    docs: 'https://expressjs.com',
  }),
  fastify: t('Fastify', 'framework', 'A fast, low-overhead web framework for Node.js.', {
    icon: 'fastify',
  }),
  hono: t('Hono', 'framework', 'A small web framework that runs on any JavaScript runtime.', {
    icon: 'hono',
  }),
  koa: t('Koa', 'framework', 'A small Node.js web framework from the team behind Express.', {
    icon: 'koa',
  }),
  nestjs: t('NestJS', 'framework', 'A structured Node.js framework with modules and decorators.', {
    icon: 'nestjs',
  }),
  fastapi: t(
    'FastAPI',
    'framework',
    'A Python framework for APIs, with types and automatic docs.',
    { icon: 'fastapi', docs: 'https://fastapi.tiangolo.com' },
  ),
  flask: t('Flask', 'framework', 'A lightweight Python web framework.', { icon: 'flask' }),
  django: t('Django', 'framework', 'A complete Python web framework with an ORM and admin.', {
    icon: 'django',
  }),
  rails: t('Ruby on Rails', 'framework', 'A full-stack Ruby framework.', { icon: 'rubyonrails' }),
  ktor: t('Ktor', 'framework', 'A Kotlin framework for servers, with a routing DSL.', {
    icon: 'ktor',
  }),
  phoenix: t('Phoenix', 'framework', 'A web framework for Elixir, with real-time LiveView pages.', {
    icon: 'phoenixframework',
  }),
  laravel: t('Laravel', 'framework', 'A full-stack PHP framework.', { icon: 'laravel' }),
  spring: t('Spring Boot', 'framework', 'The most common framework for Java backend services.', {
    icon: 'springboot',
  }),
  quarkus: t('Quarkus', 'framework', 'A Kubernetes-native Java framework, with JAX-RS endpoints.', {
    icon: 'quarkus',
  }),
  micronaut: t(
    'Micronaut',
    'framework',
    'A JVM framework for microservices, with compile-time injection.',
  ),
  'jax-rs': t(
    'JAX-RS',
    'framework',
    'The Jakarta standard for REST endpoints in Java (Jersey, RESTEasy).',
  ),
  aspnet: t('ASP.NET Core', 'framework', "Microsoft's framework for web APIs in .NET.", {
    icon: 'dotnet',
  }),
  gin: t('Gin', 'framework', 'A fast HTTP framework for Go.'),
  echo: t('Echo', 'framework', 'A minimalist HTTP framework for Go.'),
  fiber: t('Fiber', 'framework', 'An Express-style HTTP framework for Go.'),
  chi: t('chi', 'framework', 'A lightweight HTTP router for Go.'),
  'gorilla-mux': t(
    'gorilla/mux',
    'framework',
    'A request router for Go with path and method matching.',
  ),
  'net-http': t('net/http', 'framework', "Go's standard library HTTP server and router."),
  axum: t('axum', 'framework', 'An HTTP framework for Rust, built on Tokio.'),
  actix: t('actix-web', 'framework', 'A fast, actor-based HTTP framework for Rust.'),
  celery: t('Celery', 'queue', 'A Python task queue that runs background jobs.', {
    icon: 'celery',
  }),
  bullmq: t('BullMQ', 'queue', 'A job queue for Node.js that stores jobs in Redis.', {
    typical: { minMs: 1, maxMs: 5, operation: 'add a job' },
  }),
  sidekiq: t('Sidekiq', 'queue', 'Background jobs for Ruby, stored in Redis.'),

  // Runtimes
  node: t('Node.js', 'runtime', 'Runs JavaScript and TypeScript on servers.', {
    icon: 'nodedotjs',
    docs: 'https://nodejs.org/docs/latest/api/',
  }),
  deno: t('Deno', 'runtime', 'A JavaScript runtime with TypeScript and security built in.', {
    icon: 'deno',
  }),
  bun: t('Bun', 'runtime', 'A fast all-in-one JavaScript runtime.', { icon: 'bun' }),

  // Databases
  postgresql: t('PostgreSQL', 'database', 'An open-source relational database.', {
    icon: 'postgresql',
    docs: 'https://www.postgresql.org/docs/',
    typical: { minMs: 1, maxMs: 10, operation: 'indexed query' },
  }),
  mysql: t('MySQL', 'database', 'A widely used open-source relational database.', {
    icon: 'mysql',
    typical: { minMs: 1, maxMs: 10, operation: 'indexed query' },
  }),
  mariadb: t('MariaDB', 'database', 'A community fork of MySQL.', {
    icon: 'mariadb',
    typical: { minMs: 1, maxMs: 10, operation: 'indexed query' },
  }),
  sqlite: t('SQLite', 'database', 'A database stored in a single file, inside the application.', {
    icon: 'sqlite',
    typical: { minMs: 0.05, maxMs: 1, operation: 'indexed query' },
  }),
  mongodb: t('MongoDB', 'database', 'A document database that stores JSON-like records.', {
    icon: 'mongodb',
    typical: { minMs: 1, maxMs: 10, operation: 'find by key' },
  }),
  cockroachdb: t(
    'CockroachDB',
    'database',
    'A distributed SQL database compatible with PostgreSQL.',
    { icon: 'cockroachlabs', typical: { minMs: 2, maxMs: 20, operation: 'indexed query' } },
  ),
  dynamodb: t('DynamoDB', 'database', "Amazon's managed key-value and document database.", {
    typical: { minMs: 2, maxMs: 15, operation: 'get item' },
  }),
  cassandra: t(
    'Cassandra',
    'database',
    'A wide-column database built for very large write volumes.',
    { icon: 'apachecassandra', typical: { minMs: 1, maxMs: 15, operation: 'read by key' } },
  ),
  supabase: t('Supabase', 'database', 'Hosted PostgreSQL with auth, storage and APIs.', {
    icon: 'supabase',
    typical: { minMs: 5, maxMs: 50, operation: 'API query' },
  }),

  // Caches
  redis: t('Redis', 'cache', 'An in-memory data store used for caches, sessions and queues.', {
    icon: 'redis',
    docs: 'https://redis.io/docs/',
    typical: { minMs: 0.1, maxMs: 1, operation: 'GET' },
  }),
  valkey: t('Valkey', 'cache', 'An open-source fork of Redis.', {
    typical: { minMs: 0.1, maxMs: 1, operation: 'GET' },
  }),
  memcached: t('Memcached', 'cache', 'A simple in-memory key-value cache.', {
    typical: { minMs: 0.1, maxMs: 1, operation: 'get' },
  }),
  dragonfly: t('Dragonfly', 'cache', 'A Redis-compatible in-memory store.', {
    typical: { minMs: 0.1, maxMs: 1, operation: 'GET' },
  }),

  // Queues and streams
  rabbitmq: t('RabbitMQ', 'queue', 'A message broker that routes messages between services.', {
    icon: 'rabbitmq',
    typical: { minMs: 1, maxMs: 5, operation: 'publish' },
  }),
  kafka: t('Kafka', 'queue', 'A distributed log for event streams.', {
    icon: 'apachekafka',
    typical: { minMs: 2, maxMs: 10, operation: 'produce' },
  }),
  nats: t('NATS', 'queue', 'A lightweight messaging system.', {
    icon: 'natsdotio',
    typical: { minMs: 0.2, maxMs: 2, operation: 'publish' },
  }),
  sqs: t('Amazon SQS', 'queue', "Amazon's managed message queue.", {
    typical: { minMs: 10, maxMs: 50, operation: 'send message' },
  }),

  // Search
  elasticsearch: t('Elasticsearch', 'search', 'A search and analytics engine.', {
    icon: 'elasticsearch',
    typical: { minMs: 5, maxMs: 50, operation: 'search' },
  }),
  opensearch: t('OpenSearch', 'search', 'An open-source fork of Elasticsearch.', {
    icon: 'opensearch',
    typical: { minMs: 5, maxMs: 50, operation: 'search' },
  }),
  meilisearch: t('Meilisearch', 'search', 'A fast, typo-tolerant search engine.', {
    icon: 'meilisearch',
    typical: { minMs: 1, maxMs: 20, operation: 'search' },
  }),
  typesense: t('Typesense', 'search', 'An open-source, typo-tolerant search engine.', {
    typical: { minMs: 1, maxMs: 20, operation: 'search' },
  }),
  algolia: t('Algolia', 'search', 'A hosted search service.', {
    icon: 'algolia',
    typical: { minMs: 20, maxMs: 100, operation: 'search' },
  }),

  // Storage
  s3: t('S3', 'storage', 'Object storage for files such as images and backups.', {
    typical: { minMs: 20, maxMs: 100, operation: 'get a small object' },
  }),
  minio: t('MinIO', 'storage', 'Self-hosted object storage compatible with S3.', {
    icon: 'minio',
    typical: { minMs: 2, maxMs: 20, operation: 'get a small object' },
  }),
  seaweedfs: t('SeaweedFS', 'storage', 'A distributed file and object store compatible with S3.', {
    typical: { minMs: 2, maxMs: 20, operation: 'get a small object' },
  }),

  // Email
  smtp: t('SMTP', 'email', 'The standard protocol for sending email.', {
    typical: { minMs: 100, maxMs: 1000, operation: 'send a message' },
  }),
  sendgrid: t('SendGrid', 'email', 'A hosted email delivery service.', {
    typical: { minMs: 100, maxMs: 500, operation: 'send a message' },
  }),
  postmark: t('Postmark', 'email', 'A hosted service for transactional email.', {
    typical: { minMs: 100, maxMs: 500, operation: 'send a message' },
  }),

  // External services
  stripe: t('Stripe', 'service', 'An online payments platform.', {
    icon: 'stripe',
    docs: 'https://docs.stripe.com/api',
    typical: { minMs: 200, maxMs: 800, operation: 'API call' },
  }),
  twilio: t('Twilio', 'service', 'An API for SMS, voice and messaging.', {
    typical: { minMs: 200, maxMs: 800, operation: 'API call' },
  }),
  openai: t('OpenAI', 'service', 'Hosted AI models behind an HTTP API.', {
    typical: { minMs: 500, maxMs: 10_000, operation: 'model call' },
  }),
  anthropic: t('Anthropic', 'service', 'Hosted Claude models behind an HTTP API.', {
    icon: 'anthropic',
    typical: { minMs: 500, maxMs: 10_000, operation: 'model call' },
  }),
  auth0: t('Auth0', 'service', 'A hosted sign-in and identity service.', {
    icon: 'auth0',
    typical: { minMs: 100, maxMs: 500, operation: 'token request' },
  }),
  firebase: t('Firebase', 'service', "Google's app platform with a database, auth and hosting.", {
    icon: 'firebase',
    typical: { minMs: 20, maxMs: 200, operation: 'API call' },
  }),

  // Infrastructure
  nginx: t('nginx', 'infrastructure', 'A web server and reverse proxy.', {
    icon: 'nginx',
    typical: { minMs: 0.1, maxMs: 2, operation: 'proxy a request' },
  }),
  caddy: t('Caddy', 'infrastructure', 'A web server with automatic HTTPS.', {
    icon: 'caddy',
    typical: { minMs: 0.1, maxMs: 2, operation: 'proxy a request' },
  }),
  traefik: t('Traefik', 'infrastructure', 'A reverse proxy built for containers.', {
    icon: 'traefikproxy',
    typical: { minMs: 0.1, maxMs: 2, operation: 'proxy a request' },
  }),
  docker: t('Docker', 'infrastructure', 'Packages applications into containers.', {
    icon: 'docker',
  }),
  kubernetes: t('Kubernetes', 'infrastructure', 'Runs and scales containers across machines.', {
    icon: 'kubernetes',
  }),

  // Protocols
  graphql: t(
    'GraphQL',
    'protocol',
    'A query language for APIs: clients ask for exactly the fields they need.',
    { icon: 'graphql' },
  ),
  grpc: t('gRPC', 'protocol', 'A fast binary RPC protocol built on HTTP/2.'),
};

/** Catalog entry for a tech id (case-insensitive), or undefined for unknown tech. */
export function techInfo(id: string): TechInfo | undefined {
  return TECH_CATALOG[id.toLowerCase()];
}

/** A readable name for a tech id, falling back to the id itself. */
export function techName(id: string): string {
  return techInfo(id)?.name ?? id;
}

/** Default budgets by node kind, used until a manifest sets its own. */
const KIND_BUDGETS: Record<string, Budget> = {
  cache: { p95: '5ms' },
  database: { p95: '50ms' },
  queue: { p95: '20ms' },
  stream: { p95: '20ms' },
  search: { p95: '100ms' },
  storage: { p95: '200ms' },
  email: { p95: '2s' },
  external: { p95: '1s' },
  service: { p95: '300ms' },
  gateway: { p95: '50ms' },
  function: { p95: '500ms' },
  frontend: { p95: '1s' },
};

/** The budget to judge a node by: its own, else a default for its kind. */
export function defaultBudget(kind: string, own?: Budget): Budget | undefined {
  return own ?? KIND_BUDGETS[kind];
}
