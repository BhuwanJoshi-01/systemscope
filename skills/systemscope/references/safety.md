# Safety

SystemScope calls real systems. These rules keep that safe, and an agent must follow them as strictly as the tool does.

## Secrets

- Write placeholders, never values: `${env:NAME}` (an environment variable, or a `dotenv` file the environment lists), `${file:path#/pointer}` (one value of a file beside the manifest), `${totp:env:NAME}` (a one-time code).
- Never open real `.env` files, credential files or key stores to read values. Names are enough.
- `validate` warns (`SS302`) about values that look like real secrets: move them to an environment variable and tell the user to rotate them if they were ever committed.

## Trust

A workspace makes no calls and reads no secrets until the user trusts it, with `systemscope trust` or in the map. Trust is stored in the user's settings, never in the repository, so a repository cannot trust itself. Do not trust a workspace on the user's behalf; ask them to.

## Environments

| kind | rules |
|---|---|
| `local` | anything goes |
| `staging` and other shared kinds | asks before any call that can change data |
| `production` | locked (its name must be typed to unlock it, for 15 minutes) and read-only by default |

Set `readOnly: true` on any shared environment you are unsure about. Never unlock or confirm on the user's behalf: `--yes` and `--allow-env` are for the user to choose.

## What an agent may run

| command | without asking | with the user's yes |
|---|---|---|
| `scan`, `init --scan`, `validate`, `check`, `schema` | yes | |
| `serve`, `demo` | | yes: they start a server |
| `trust` | | the user runs it |
| `test` | | yes, for `local`; for anything shared, only with an explicit yes for that environment |
