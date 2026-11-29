# Common problems and fixes

`systemscope validate --json` lists every problem with a `code`, a `file`, `line` and `column`, and usually a `hint`. The ones you will meet most:

| code | problem | fix |
|---|---|---|
| `SS100` | YAML syntax error | Check indentation and colons. Inside `{ … }`, quote values with `,` `:` `{` `}` or `#`, and every path with `{id}`. |
| `SS101` | unknown key | A typo: follow the "did you mean" hint. A key with no value often means an unquoted text with commas inside `{ … }`. |
| `SS102` | invalid value | The message names the rule: an id must match `^[a-z][a-z0-9_-]*$` (endpoint ids may also contain dots), a duration is `250ms` or `5s`, a share is `1%`. |
| `SS103` | missing required key | For example a node without `kind`. |
| `SS104` | wrong type | `tech: typescript` should be `tech: [typescript]`. |
| `SS200` | unknown node | An arrow, environment, test or flow names a node that does not exist. |
| `SS202` | unknown endpoint | A reference such as `api.orders.get` matches nothing: check the node id and the endpoint id. |
| `SS204` | unknown auth profile | Define it under `auth`, or use `auth: none`. |
| `SS206` | hop does not match an arrow | Add the arrow under `nodes.<from>.uses`, or fix the hop. |
| `SS212` | duplicate route | Two endpoints of one node have the same method and path. |
| `SS302` | possible real secret | Replace it with `${env:NAME}` and tell the user to rotate it. |

`docs/diagnostics.md` in the SystemScope repository lists every code.

## `check` keeps failing

- **A route is in the code but not on the map**, and it is not real (a test server, a mock): make sure it is under a test folder, or list the file under `drift.ignore`.
- **An endpoint is on the map but not in the code**, but it exists: the scanner may not read that framework yet (the node then says it cannot be checked), or the path differs in a parameter name only. Parameter names do not matter: `/users/{id}` and `/users/{userId}` match.
- **Many old items in a big repository**: `systemscope check --update-baseline`, then fix them over time.
