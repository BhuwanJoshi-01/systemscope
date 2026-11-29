/** Bumped whenever the shape or meaning of a scan changes, so old results are not misread. */
export const SCAN_VERSION = 3;

/** One language of the project, by non-blank lines. */
export interface ScanLanguage {
  /** A catalog id where there is one (`typescript`), otherwise a plain id (`shell`). */
  id: string;
  name: string;
  files: number;
  lines: number;
  /** Its share of all counted lines, from 0 to 1. */
  share: number;
}

/** Files the scan looked at, and why it left some unread. */
export interface ScanFiles {
  /** Files git (or the folder walk) listed. */
  listed: number;
  /** Files read and counted. */
  read: number;
  skipped: {
    /** Over the size limit. */
    tooLarge: number;
    binary: number;
    /** Dependencies kept in the repository, such as `vendor/` or `node_modules/`. */
    vendored: number;
    /** Build output or files marked as generated. */
    generated: number;
    /** Symbolic links are never followed: they could lead outside the project. */
    symlink: number;
  };
}

/** A framework, datastore, queue or service the project's dependency files name. */
export interface ScanTech {
  /** The catalog id: `express`, `postgresql`, `bullmq`. */
  id: string;
  /**
   * The packages that named it, each with the versions the files declare (`4.21.2`, `>=5`). A
   * version belongs to its package: `pg 8.13.0` is the client library, not PostgreSQL itself.
   */
  packages: ScanPackage[];
  /** The files that name it, sorted. */
  where: string[];
}

/** A dependency as a file declares it. */
export interface ScanPackage {
  /** `express`, `pg`, `github.com/jackc/pgx/v5`. */
  name: string;
  /** Sorted; empty when the files give no version, such as `latest`. */
  versions: string[];
}

/** A folder with its own dependency file: a service, an app, or a library of the project. */
export interface ScanModule {
  /** The folder, relative to the project: `api`, `apps/web`, or `.` for the root. */
  path: string;
  /** Its dependency files, sorted: `package.json`, `go.mod`. */
  files: string[];
  /** The name it gives itself, when it does: a package or module name. */
  name?: string;
}

/** A runtime and the versions the project asks for. */
export interface ScanRuntime {
  /** `node`, `python`, `go`, `java`, `ruby`, `php`, `dotnet`, `rust`, `bun`, `deno`, `dart`. */
  id: string;
  versions: string[];
  where: string[];
}

/** An HTTP route found in the code. */
export interface ScanRoute {
  /** `GET`, `POST`…, or `ALL` for a route that answers every method. */
  method: string;
  /** The full path the server answers, mounts included, with named parameters: `/v1/users/{id}`. */
  path: string;
  /** The form used to match it with the manifest: `/v1/users/{}`. */
  canonical: string;
  /** The catalog id of the framework: `express`, `hono`, `koa`… */
  framework: string;
  /** Where it is defined: `src/routes/users.ts:12`. */
  evidence: string;
  /** Confirmed when every mount on the way was read; inferred when the scan had to guess. */
  confidence: 'confirmed' | 'inferred';
  /** Why it is only inferred. */
  note?: string;
  /**
   * Set when the route is mounted at a prefix the scan could not read: where that happens
   * (`src/app.ts:5`), and the canonical path before it (`/api`, or empty when it comes first).
   * The route's path lacks that prefix; drift fills it in from the map.
   */
  unreadablePrefix?: { at: string; before: string };
}

/** A call the code makes to an HTTP API, a WebSocket or an event stream. */
export interface ScanCall {
  /** `GET`, `POST`…, or `ALL` when the code chooses the method when it runs. */
  method: string;
  /** The path it asks for, with a named parameter where the code puts a value: `/users/{id}`. */
  path: string;
  /** The form used to match it with routes: `/users/{}`. */
  canonical: string;
  /** What makes it: `fetch`, `axios`, `ky`, `ofetch`, `swr`, `websocket`, `eventsource`, `client`. */
  client: string;
  protocol: 'http' | 'websocket' | 'sse';
  /** Where it is made: `web/src/api.ts:14`. */
  evidence: string;
  /**
   * What comes before the path, as the code writes it: a host (`https://api.stripe.com`), or a
   * value known when it runs (`${import.meta.env.VITE_API_URL}`).
   */
  base?: string;
  /** Confirmed when the client and the whole path are read; inferred when either is a guess. */
  confidence: 'confirmed' | 'inferred';
}

/**
 * What `systemscope scan` found in a project. Deterministic: the same files give the same
 * bytes, with no timestamps or absolute paths, so scans can be compared and committed.
 */
/** A port a service publishes on this machine: `host` here, `container` inside it. */
export interface ScanPort {
  host: number;
  container: number;
}

/**
 * A service a Docker Compose file runs. Its environment's values are never kept, only the names
 * of its variables and the other services they name as a host.
 */
export interface ScanService {
  /** Its name in the Compose file: `db`, `api`. */
  name: string;
  /** The Compose file and the line the service starts on: `docker-compose.yml:12`. */
  evidence: string;
  /** The image it runs, as written: `postgres:16-alpine`. */
  image?: string;
  /** The catalog tech the image is, when it is known: `postgresql`. */
  tech?: string;
  /** The folder it is built from, relative to the project: `api`. */
  build?: string;
  /** Ports it publishes on this machine, sorted. */
  ports: ScanPort[];
  /** Services it starts after (`depends_on`), sorted. */
  dependsOn: string[];
  /** Other services its environment names as a host, as in `postgres://db:5432`, sorted. */
  talksTo: string[];
  /** The names of its environment variables, sorted. Their values are never kept. */
  env: string[];
}

/**
 * A workload Kubernetes manifests run: a Deployment, StatefulSet, DaemonSet, Job or CronJob. As
 * for Compose, its environment's values are never kept.
 */
export interface ScanWorkload {
  /** Its name in the manifests: `api`. */
  name: string;
  /** `Deployment`, `StatefulSet`, `DaemonSet`, `Job` or `CronJob`. */
  kind: string;
  /** The file and the line its manifest starts on: `k8s/api.yaml:1`. */
  evidence: string;
  /** Its namespace, when the manifest gives one. */
  namespace?: string;
  /** The images its containers run, as written, sorted. */
  images: string[];
  /** The catalog tech the first known image is: `postgresql`. */
  tech?: string;
  /** The Services that send it traffic (their selector matches its pods' labels), sorted. */
  services: string[];
  /** Other Services its containers' environment names as a host, sorted. */
  talksTo: string[];
  /** The names of its containers' environment variables, sorted. Their values are never kept. */
  env: string[];
  /** What Ingresses route to it, as `host/path` (`shop.example.com/api`), sorted. */
  routes: string[];
}

export interface ScanResult {
  scanVersion: number;
  /** How the files were listed: from git, which honours .gitignore, or by walking the folder. */
  source: 'git' | 'walk';
  files: ScanFiles;
  /** Most lines first. */
  languages: ScanLanguage[];
  /** Sorted by id. */
  tech: ScanTech[];
  /** Sorted by id. */
  runtimes: ScanRuntime[];
  /** Folders with a dependency file, sorted by path. */
  modules: ScanModule[];
  /** Sorted by canonical path, then method. */
  routes: ScanRoute[];
  /** Calls the code makes to APIs, sorted by canonical path, then method. */
  calls: ScanCall[];
  /** Services that Docker Compose files run, sorted by name, then file. */
  services: ScanService[];
  /** Workloads that Kubernetes manifests run, sorted by name, then file. */
  workloads: ScanWorkload[];
}
