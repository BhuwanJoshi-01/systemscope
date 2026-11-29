# Security model

SystemScope runs on your computer, reads a manifest that may come from someone else's repository, holds your secrets and sends requests to real systems. This page explains what could go wrong, what SystemScope does about it, and which test proves it. To report a problem, see [SECURITY.md](../SECURITY.md).

## What we protect

- **Your secrets**: passwords, tokens and keys that `${env:…}`, `${file:…}` and `${totp:…}` placeholders read.
- **Your systems**: production and shared environments that a careless or malicious call could change.
- **Your machine**: files outside the project, and services only your computer can reach, such as cloud metadata.

## The threats, one by one

### A manifest you did not write

You clone a repository and open its map. Its `systemscope.yaml` could try to send your secrets to its own server, read `~/.ssh/id_rsa`, or call your company's internal services.

- **Nothing runs before you trust the workspace.** An untrusted workspace resolves no secrets and makes no calls. The trust prompt lists every address it may call, every file and every environment variable it may read.
- **Trust is asked again when the manifest reaches further.** A new host, file or variable needs trust again; removing one does not.
- **Trust lives in your own settings folder** (`~/.config/systemscope/trust.json`), never in the repository, so a repository cannot trust itself.
- **The manifest is data, never code.** Nothing in it is evaluated. JSON paths are a small safe subset with no filters or scripts.
- **Response schemas are interpreted, never compiled into code**, and regular expressions that repeat a repetition (such as `(a+)+`), which could hang a check, are refused before anything is checked. The same goes for `matches` in `expect`.
- **Code made to slow scanning down cannot freeze the runner.** The scanner reads code it does not trust, so its patterns take time in proportion to a file's size. On top of that, the map's comparison with the code scans in a thread of its own and stops after 2 minutes, while the runner keeps answering.

Tests: `scan-hostile.test.ts`, `scan-worker.test.ts`, `trust-store.test.ts`, `trust-reach.test.ts`, the `untrusted` cases in `call-engine.test.ts` and `runner-calls.test.ts`, `e2e/trust.spec.ts`.

### Files outside the project

A placeholder such as `${file:../../.ssh/id_rsa}`, a symlink inside the project that points outside it, or a `project.root` that names some other folder, tries to read files the project has no business reading.

- **The manifest's own folder is the boundary.** Secret files and dotenv files are read only inside the folder that holds `systemscope.yaml`. Paths are resolved with `realpath`, so symlinks are followed before the check.
- **Included manifest files stay in the manifest's folder too** (SS116 otherwise): never through `..`, an absolute path or a link, and patterns never follow links. Only regular files up to 4 MB are read, so a manifest cannot name a device such as `/dev/zero`, which never ends.
- **`project.root` never widens it.** The manifest chooses `project.root`, so it could name any folder at all, such as `/proc/self`, whose `environ` holds the runner's own environment. It only says where the code is, for scanning. A map kept beside someone else's code (`init --out`) reads that code's files only when your `allowFiles` lists them. A project folder that holds the whole disk or your home folder is refused outright (SS114), even through a symlink, so `check` never scans that. The trust prompt shows the folder files are read from.
- **Files outside the project** are read only when **you** list them under `allowFiles` in `~/.config/systemscope/config.json`. A manifest can never allow them.
- Files are opened with `O_NOFOLLOW`, so a symlink swapped in after the check is refused too. Secret files are capped at 1 MB.
- **Schema files for contract tests** (`openapi:<file>#/<pointer>`) are read only from inside the project, never through `allowFiles`, and only once a call was allowed, so an untrusted workspace has none read. `$ref`s to other files are followed the same way, up to 50 files of at most 10 MB each, and **remote `$ref`s are never fetched**.

Tests: `secrets-resolve.test.ts` (paths that climb out, absolute paths, `~`, symlinks pointing out, `allowFiles`), `runner-file-root.test.ts` (a map whose `project.root` points at other code reads files only beside itself, and sends nothing from there), `includes.test.ts` (includes that climb out, are absolute, are links or are found through one; a 4 MB file; a device), `load.test.ts` (project folders that are too wide, directly or through a symlink), `trust-reach.test.ts` and `trust-store.test.ts` (another folder asks again, and keeps nothing agreed before), `environment-vars.test.ts`, `schema.test.ts` (schema files outside the project, symlinks out, remote `$ref`s, risky patterns, size).

### Links a repository ships

A repository can commit links where SystemScope keeps its own files: `.systemscope -> ../..`, a `systemscope.layout.json` that leads to `~/.ssh/authorized_keys`, a backup folder that leads to a folder of YAML files, or an event log named for today that leads to `~/.bashrc`. Written through, each would let the repository choose which of your files SystemScope replaces, adds to or clears out, before you trusted anything.

- **SystemScope writes its own files only into real folders.** `.systemscope/` and every folder below it (runs, events, backups) must be a folder, never a link; a link in its place is refused with a message saying to remove it.
- **Files with names anyone could guess are never opened through a link**: the data folder's `.gitignore`, today's event log, and the layout file, which is neither read nor written through one. Backups are created only if new, and old ones are cleared only inside SystemScope's own folder.
- **Stored runs are read only from real folders**, never through a link, and a file too big to be a run is skipped.
- **A run that cannot be stored or logged still finishes.** SystemScope says once why it could not write, rather than stopping the run or the runner.
- A manifest kept behind a link that **you** made stays one: saving an edit writes the file it leads to.
- **`systemscope init` writes the manifest only where there is no link**, with or without `--force`: a link named `systemscope.yaml`, even one that leads nowhere yet, could send it into a file your shell reads. It adds to `.gitignore` only when that is not a link, and names the map after `package.json` only when that holds a real package name.
- **`systemscope skill install` refuses a `.claude` or `.claude/skills` that is a link** in a project, where `--force` would otherwise delete, and the copy write, wherever the repository chose. Your own folders, with `--scope user` or `--dir`, may be links you made.
- **The drift baseline stays beside the manifest** (SS115 for an absolute path or one that climbs out), and is never read or written through a link.

Tests: `files-own.test.ts`, `run-store.test.ts` (a linked data folder, `.gitignore`, event log and runs folder, with what they lead to left untouched), `edit-write.test.ts` (a linked backup folder full of YAML keeps every file), `runner-layout.test.ts` (a linked layout file is not read or written), `call-engine.test.ts` (a run that cannot be stored still finishes), `init-command.test.ts` (a dangling link to a shell file, with a name made to run in a shell), `skill.test.ts`, `cli-check.test.ts` and `validate-graph.test.ts` (the baseline).

### Calls to places they should not go

A manifest, a redirect or a DNS answer could point a call at an internal service, or at the cloud metadata address that hands out credentials to anything inside a cloud machine.

- **Calls go only to the environment's hosts**: its URLs and connections, its extra `hosts`, external nodes' hosts and OAuth token URLs. Entries from URLs allow exactly their port.
- **The host comes from the URL alone.** No call may set a `Host` header, from an endpoint, a test, a flow or a sign-in profile. On a shared CDN or ingress, one address serves many sites, and the header would choose another one, a site the trust prompt never showed; Node would even ask TLS for that name, so its certificate would pass. TLS always asks for the URL's host.
- **Every redirect is checked again**, by hand, at most 5. When a redirect leaves the original origin, only headers that cannot carry a secret go with it (`Accept`, `User-Agent`, `Content-Type`, trace context and the like): an API key can travel under any header name a sign-in profile gives it.
- **Cloud metadata and link-local addresses are always refused**, even when a manifest names them: `169.254.0.0/16`, `100.100.100.200`, `fe80::/10`, `fd00:ec2::254` and `fd00:ec2::23` (AWS metadata and EKS Pod Identity over IPv6), `fd20:ce::254` (Compute Engine metadata on IPv6-only VMs), their IPv4-mapped IPv6 forms, and the metadata host names.
- **DNS is checked too**: a friendly name that resolves to a metadata address is refused. Database drivers never look names up themselves: SystemScope resolves the name through the same check and hands them the address.
- **Database sign-ins use the connection URL only.** The Postgres driver would otherwise fall back to `PGPASSWORD`, `~/.pgpass` and other `PG…` variables, and send *your* password to whichever host a manifest names; SystemScope sets every value itself, so it cannot.

Tests: `guards-hosts.test.ts`, `http-send.test.ts` (redirects out of the environment and to metadata, and a `Host` header in any case refused before anything is sent), `load-generator.test.ts` (the same for loads), `http-client.test.ts` (the DNS guard), `probes-sql.test.ts` (a fake Postgres records that `PGUSER`, `PGDATABASE`, `PGPASSWORD` and a wildcard `PGPASSFILE` are never used; made-up names reach the drivers only through the DNS check).

### Secrets leaking out of the runner

Even when a call is fine, its secrets could end up in a log, a stored result, the live event stream or the page in your browser.

- **Only the runner resolves secrets.** The page never sees them: it sends placeholders, and gets back redacted results.
- **Every value the runner resolves is tracked and hidden** wherever it appears, in each form it takes on the way out: as it is, URL-encoded, form-encoded (as query strings and form bodies write it, with `+` for a space) and JSON-escaped. Tokens obtained by signing in are tracked too.
- **Credential headers and secret fields are hidden by name**: `Authorization` keeps its scheme (`Bearer [redacted]`), cookies keep their names, and fields such as `password`, `token`, `apiKey` or your manifest's `redact.keys` are hidden in bodies and query strings.
- **Error messages never quote secrets**, for example for an unreadable TOTP secret or a `.env` line that cannot be read.
- **Copy as curl** uses shell variables (`${AUTHORIZATION}`) in place of hidden values.
- Stored runs live in `.systemscope/`, which ignores itself in git, with files readable only by you.

Tests: `redact.test.ts`, `run-store.test.ts` (planted secrets in every part of a run; no file contains them), `call-engine.test.ts`, and **`e2e/secrets.spec.ts`**. That last one makes signed-in calls against the demo and checks that the real password and admin token appear in no stored file, no live event, no API answer and not in the page. With redaction switched off for one run, it fails.

### Changing a real system by accident

A click in the Console, a test or an agent could change data in production or in a shared environment.

- **Production is locked and read-only by default.** Locked environments need their name typed to unlock, for 15 minutes. Read-only environments refuse calls that can change data, even when unlocked.
- **Calls that can change data ask first** everywhere except local environments. The answer works once, only for that exact call, and only for 2 minutes.
- **A load counts as local only when it really is.** A manifest says what kind each environment is, so `kind: local` alone is not trusted: a load gets the local limits only when its host is on this machine or a private network, and it is asked about first unless its address is this machine's own. The host is looked up once, and the load connects only to the addresses found then.
- **The guards live in the runner**, so the UI, the command line and agents get the same answers.

Tests: `load.test.ts` (an environment called local with a public host), `runner-tests.test.ts` (asking before a load to a named host), `guards-hosts.test.ts` and `http-client.test.ts` (looked up once, pinned), `guards-policy.test.ts`, the confirmation and lock cases in `call-engine.test.ts`, `e2e/console.spec.ts`.

### Other web pages in your browser

Any web page you visit can try to talk to `127.0.0.1`.

- The runner **listens only on `127.0.0.1`** and refuses requests addressed to any other name (this blocks DNS rebinding).
- **The API needs a session cookie**, set when you open the link the runner prints. It is `HttpOnly` and `SameSite=Strict`, so other pages can neither read nor send it. The link works for as long as the runner runs, in any browser on this machine, so keep it to yourself.
- **Whether a request is for the API is decided on the path the router matches,** after decoding. `/%61pi/workspace` is the API and needs a session like `/api/workspace` does.
- **Changes need the page's own `Origin`** and a JSON body, so a form on another site cannot submit one.

Tests: `runner-app.test.ts`, `runner-session.test.ts`, `runner-calls.test.ts`.

### Spans from anywhere on this machine

Live mode takes OpenTelemetry spans at `POST /v1/traces` without the session cookie: exporters
have none.

- **It still only answers requests addressed to this machine.**
- **A web page may send spans, or get past the CORS preflight, only from one of the map's
  frontends**, at the http or https URL an environment gives it. A page elsewhere is refused,
  preflight or not, and so is a page whose origin is `null`, such as a sandboxed frame or a local
  file. The OTLP content types are not ones a page can send without a preflight anyway.
- **Every request is limited:** 4 MB as sent, 16 MB unzipped (a gzip bomb gets a 413, not the
  memory), 10,000 spans, 50 exports a second on average, and 32 MB unzipped a second on average.
  An export over the rate is refused before its body is read, and unzipping runs off the
  runner's thread, so a flood of exports cannot keep it from answering.
- **Spans are only shown, and only in memory,** for 15 minutes. Only an allowlist of attributes is
  kept: never SQL text, full URLs with their query strings, headers or bodies. Names, services and
  status messages are cut to 256 characters, like every kept text, and secret values the runner
  knows are hidden in all of it. A call kept until the span that answers it arrives keeps only
  what placing it needs.
- **`serve --otlp-listen 0.0.0.0:4318`** opens a second address, for services in containers, that
  takes spans and nothing else: no page and no API. Anything that can reach it may send spans,
  and `serve` says so.

Tests: `runner-live.test.ts`, `runner-otlp-listen.test.ts`, `live-attributes.test.ts`,
`live-otlp.test.ts`.

### Maps you publish

`systemscope export static` writes a map meant for a web host, which may be public.

- **It keeps the map, from a list.** A field added to manifests later stays out until it is chosen. It never keeps the project folder, includes, variables, auth profiles, or an environment's connections, dotenv files, variables, auth and TLS files.
- **Addresses and issues stay out unless asked for**, and the page says what was left out.
- **No secret value is in it:** the export resolves nothing. Neither are stored runs or any path on the machine that wrote it.
- **The map is data, never code.** It sits in the page as JSON in an element the browser never runs, with every `<` escaped, so no text in the map can become markup or script.
- **It writes only into a new or empty folder, or over an earlier export**, and never through a link.

Tests: `snapshot.test.ts`, `export-static.test.ts`, `e2e/static.spec.ts`.

### Locking an account with one-time codes

Signing in with a TOTP code twice in the same 30 seconds is refused by most servers, and repeated refusals can lock the account.

- **The TOTP ledger never hands out a code twice.** It waits for the next time step instead, and it also waits when a code is about to expire.

Tests: `totp-ledger.test.ts`, `totp.test.ts` (every RFC 6238 test vector).

## What SystemScope does not protect against

- **A manifest you trusted without reading.** Trust means "SystemScope may reach these things": review the list.
- **A compromised computer.** Malware running as you can read what you can read.
- **Secrets pasted into the manifest as plain text.** `systemscope validate` warns about values that look like tokens or keys; use placeholders instead.
- **Services that transform secrets before echoing them**, for example base64-encoded inside a body. The redactor hides values it knows, in the forms it knows.
- **Your services themselves.** SystemScope sends the requests you ask for; it does not sandbox what your services do with them.
