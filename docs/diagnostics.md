# Diagnostics reference

Every problem SystemScope reports has a stable code. `systemscope validate` prints the code next to each message, and `--json` includes it. The codes never change meaning between versions, so scripts and agents can rely on them.

- **1xx**: the file itself: YAML syntax, the schema, includes.
- **2xx**: references and consistency: things that point at nodes, endpoints or edges that do not exist.
- **3xx**: placeholders and secrets.

Severity: **error** stops the manifest from loading, **warning** loads but deserves a look, **info** is a note.

## Files and schema (1xx)

| code | severity | meaning | how to fix |
|---|---|---|---|
| SS100 | error | **YAML syntax error.** The file is not valid YAML. Only the first error of each line, and at most three, are shown. | Check indentation and colons on that line. Inside `{ … }`, quote any value that contains `,` `:` `{` `}` or `#`. |
| SS101 | error | **Unknown key.** A key the schema does not know, usually a typo. | Follow the "did you mean" hint, or remove the key. A key with no value often comes from an unquoted text with commas inside `{ … }`. |
| SS102 | error | **Invalid value.** The value has the right type but breaks a rule: not one of the allowed values, a malformed id, duration or reference, an empty string. | The message names the rule and lists the allowed values. |
| SS103 | error | **Missing required key.** For example `name`, `version` or a node's `kind`. | Add the key. |
| SS104 | error | **Wrong type.** For example text where a list is expected (`tech: typescript` instead of `tech: [typescript]`). | Change the value to the expected type. |
| SS105 | error | **Duplicate key.** The same key twice in one map. | Keep one of them. |
| SS110 | error / warning | **Included file not found** (error), or an include pattern that matches no files (warning). | Fix the path in `include`. Paths are relative to the file that includes them. |
| SS111 | error | **Include cycle.** File A includes B, which includes A again. | Remove one of the includes so files form a tree. |
| SS112 | error | **Defined in two files.** The same node, flow, test or other entry exists in two manifest files. | Keep one definition. The message names the other file and line. |
| SS113 | warning | **Section not allowed in an included file.** `name`, `version`, `project`, `drift`, `redact` and `live` only count in the root manifest. | Move the section to the root manifest. |
| SS114 | error | **Project folder too wide.** `project.root` is the whole disk, your home folder or a folder above it. Files are only read inside the project folder, and `check` scans it, so it must be the project itself. A symlink that leads there counts too. | Set `project.root` to the folder with the code, such as `.` or `../my-project`. |
| SS115 | error | **Baseline outside the manifest folder.** `drift.baseline` is an absolute path or climbs out of the manifest's folder with `..`. `check --update-baseline` writes that file, so it must stay beside the manifest. | Name a file in the manifest's folder, such as `drift/baseline.json`. |
| SS116 | error | **Included file outside the manifest folder.** An `include` names a file, or a pattern matches one, outside the folder of the root manifest: an absolute path, one that climbs out with `..`, or one a link leads out to. It is not read. | Keep included files in the manifest's folder or below it. |

## References and consistency (2xx)

| code | severity | meaning | how to fix |
|---|---|---|---|
| SS200 | error | **Unknown node.** An edge, environment, test, flow or issue names a node that is not defined. | Fix the id (see the hint) or add the node. |
| SS201 | error | **Unknown group.** A node or group uses a group id that is not defined. | Add it under `groups`, or fix the id. |
| SS202 | error | **Unknown endpoint.** A reference such as `api.orders.get` or `api:GET /orders/{id}` matches no endpoint. | Fix the reference, or add the endpoint to that node. |
| SS203 | error | **Unknown environment.** | Add it under `environments`, or fix the id. |
| SS204 | error | **Unknown auth profile.** An endpoint, step or test uses an `auth` value that is neither `none` nor a defined profile. | Add the profile under `auth`, or use `none`. |
| SS205 | error | **Unknown flow.** A flow or load test names a flow that does not exist. | Fix the flow id. |
| SS206 | error | **Hop does not match an edge.** A flow `hop: a -> b` follows no edge declared on the map. | Declare the edge in `nodes.a.uses`, or fix the hop. |
| SS207 | error | **Duplicate edge.** A node has two edges to the same target with the same name, or both without a name. | Give each edge a different `name`, or merge them. |
| SS208 | warning | **Node uses itself.** | Remove the edge, unless the self-call is intended. |
| SS209 | error | **Group cycle.** Groups are nested inside each other in a loop. | Remove one `parent` link. |
| SS210 | warning | **Step implies an undeclared edge.** A flow step calls a node from its actor, but the map has no edge between them. | Add the edge. The hint shows the exact line to add. |
| SS211 | error | **Unknown step.** A step id is used twice, or `${steps.x.y}` points at a step that does not exist before it. | Give steps unique ids, and only refer to earlier steps. |
| SS212 | warning | **Duplicate route.** Two endpoints of a node have the same method and path (`/x/{id}` and `/x/{other}` are the same route). | Remove one, or change its method or path. |
| SS213 | warning | **Several default environments.** | Keep `default: true` on one environment. |
| SS214 | info | **Node has no address in this environment.** | Add its URL or connection, or list the environments it runs in with `envs`. |
| SS215 | warning | **Endpoint kind does not fit the node.** For example HTTP endpoints on a database node. | Move the endpoint to the service in front of the database, or change the node kind. |

## Placeholders and secrets (3xx)

| code | severity | meaning | how to fix |
|---|---|---|---|
| SS300 | error | **Placeholder syntax error.** A malformed `${…}`, for example an unclosed `${env:NAME`. | Fix the placeholder. Write `$${` for a literal `${`. |
| SS301 | error | **Secret in a plain-value field.** `${env:…}`, `${file:…}` or `${totp:…}` inside `vars`. Vars are shown in the UI. | Use the secret placeholder directly where it is needed. |
| SS302 | warning | **Possible real secret.** A JWT, an API key, a private key, a password inside a URL, or a random-looking token in a credential field. | Move it to an environment variable, write `${env:NAME}` instead, and rotate the secret if it was ever committed. |
| SS303 | warning | **Unknown variable.** `${vars.x}` where no `vars` section defines `x`. | Add the variable to the top-level `vars` or to the environments that need it. |
| SS304 | warning | **Variable not extracted before use.** `${name}` or `${steps.x.name}` that no earlier step extracts. | Add `extract: { name: $.path }` to the step that returns the value. |
