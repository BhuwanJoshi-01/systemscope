# Security policy

SystemScope runs on your machine, reads your project's configuration and can send requests to your services. We take reports about it seriously.

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Report it privately through GitHub: **Security → Report a vulnerability** on this repository. Include what you found, how to reproduce it, and the impact you expect. You should get a first reply within 7 days.

## Supported versions

SystemScope is pre-1.0. Only the latest release gets security fixes.

## What we consider in scope

SystemScope's local runner is designed around these guarantees. A way to break any of them is a security bug:

- **Loopback only.** The runner binds to `127.0.0.1`. Requests that carry a non-loopback `Host` header are refused, which blocks DNS rebinding. Changing requests need a session cookie and a matching `Origin`.
- **Workspace trust.** A manifest you have not trusted resolves no secrets and makes no network calls. Trust is stored outside the repository, so a repository cannot pre-trust itself.
- **Secrets stay in the runner.** `${env:…}`, `${file:…}` and `${totp:…}` references are resolved only in the runner. Their values must never reach the UI, the event stream, logs or saved results.
- **Secrets stay with their hosts.** A secret resolved for one environment is only sent to that environment's hosts. File references cannot leave the project folder unless you allow a path in your user-level config.
- **No open proxy.** The runner only calls hosts named in the manifest. Redirects are re-checked, and link-local and cloud-metadata addresses are blocked.
- **The manifest is data, never code.** Nothing in `systemscope.yaml` is evaluated as code.
- **Safe defaults for real systems.** Production environments are locked and read-only by default. Changing requests ask for confirmation. Load tests are capped.

## Out of scope

- Attacks that need an already-compromised local machine or user account.
- Denial of service against your own services caused by tests you started on purpose within the documented limits.
- Findings in third-party dependencies that do not affect SystemScope (please report those upstream).
