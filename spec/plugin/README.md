# Plexus specification: plugins and extension packages

Status: draft for review. Protocol version 1.

This unit specifies how code and non-code extensions plug into the Plexus server. It adds to the design document and does not repeat it. Where this unit and the design document disagree, the design document wins and the difference is a defect in this unit.

"Must" and "must not" are requirements a contract test or a unit test checks. "May" is permitted, not required. "The server" is the Plexus server process. "Doctor" is `plexus doctor`.

## Files

| File | Contents |
|---|---|
| `README.md` (this file) | Package layout and manifest, plugin process model, protocol, Spec decisions, Names introduced |
| `host.md` | Host interface, with Orca and Claude Code mappings |
| `runtime.md` | Agent runtime interface, with the Claude Code mapping |
| `integration.md` | Integration interface, with GitHub, a Jira-like tracker and Slack |
| `layers.md` | Layer resolver, overlays, protected sections, config merge |
| `dashboard.md` | `cardRenderer` and `action` contributions |
| `contract-tests.md` | Contract test kit and fake plugins |
| `author-guide.md` | From an empty folder to an installed plugin |
| `schemas/*.schema.json` | JSON Schema 2020-12 for every message and file in this unit: `protocol` (envelopes, results, shared protocol types), `host`, `runtime`, `integration`, `extension-manifest`, `overlay` |
| `examples/<id>/` | Skeleton packages: manifest, config schema, method mapping, contract-test list |

## 1. Names and identifiers

| Thing | Rule | Example |
|---|---|---|
| Package id | `^[a-z0-9][a-z0-9-]{1,62}$`, unique among installed packages | `example-team-pack` |
| Plugin id | `<interface>-<name>`, where `<interface>` is `host`, `runtime` or `integration` | `integration-github` |
| Plugin name | The part of the plugin id after the first hyphen | `github` |
| Interface value | `host`, `runtime` (the Agent runtime interface) or `integration` | |

The plugin name is the value used everywhere else:

- `plexus.yaml` `host:` and `runtime:` hold a host name and a runtime name (`host: orca` selects plugin `host-orca`).
- An integration's name is `ref.system`, `action.integration`, the inbox key prefix and the `send_policy` key (`github`).
- Plugin settings live under `plugins.<plugin id>`; plugin fields in documents live under `ext.<plugin id>`.

A plugin id must be unique across all installed packages. Installing a package whose plugin id is already provided by another installed package must fail with `conflict`.

## 2. Extension packages

### 2.1 Layout

A package is a folder. Only `plexus-extension.yaml` is required.

```
example-team-pack/
  plexus-extension.yaml      manifest (required)
  package.json               only when published to npm; "name" must equal id or @<scope>/<id>
  config.schema.json         if config_schema is set
  skills/<name>/SKILL.md     one folder per skill; other files in the folder are copied with it
  fragments/<stem>.md        instruction fragments
  overlays/<kinds>/<name>.md overlays (layers.md); <kinds> is roles, skills or fragments
  job-types/<type>.yaml      job types (schema owned by the data spec)
  ui/<file>.js               dashboard modules (dashboard.md)
  bin/, dist/, src/          plugin code
  test/fixtures/             recorded API responses for the contract kit
```

### 2.2 Manifest fields

Schema: `schemas/extension-manifest.schema.json`. Unknown top-level fields are invalid, except names starting `x-`, which are kept and ignored. The one `x-` field the server reads is `x-oauth` (2.2.1).

| Field | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | Package id |
| `version` | semver | yes | Package version |
| `description` | string | no | One line, shown at install |
| `requires.plexus` | npm semver range | yes | Server versions the package works with |
| `plugins[]` | list | no | Code entry points (2.3) |
| `skills[]` | paths | no | Skill folders; each must hold `SKILL.md` whose front matter `name` equals the folder name |
| `fragments[]` | `{file, roles, job_types?, modes?}` | no | Instruction fragments added to the listed roles' text; `job_types` and `modes` narrow them to sessions whose job type or run mode is listed (instructions README 2.2) |
| `overlays[]` | paths | no | Overlay files (layers.md 2) |
| `job_types[]` | paths | no | Job type files |
| `schedules[]` | list | no | Agent-run sources (2.4) |
| `dashboard[]` | list | no | `cardRenderer` and `action` contributions (dashboard.md) |
| `config_schema` | path | no | JSON Schema for settings (layers.md 4) |
| `secrets[]` | names or `{name, description, required}` | no | Secret names the package's plugins may receive |
| `agent_policy[]` | `{action, effect, roles?}` | no | Deny or ask rules added to agent permission files, including `{mcp, tool}` denies for MCP write tools (runtime.md 4.1) |
| `protected[]` | list | core only | Protected sections (layers.md 3) |
| `x-oauth` | object | no | Browser sign-in for an integration plugin (2.2.1) |

### 2.2.1 `x-oauth`

A package whose plugin needs a user token may declare how the server obtains it. The schema defines the field; the name keeps its `x-` prefix so that a server without sign-in ignores it.

| Key | Required | Meaning |
|---|---|---|
| `authorize_url`, `token_url` | yes | `https`, or `http` on a loopback host |
| `scopes_default` | yes | Scopes asked for; the user may replace them with the setting `scopes_config` names |
| `client_id_config` | yes | The `plugins.<id>` setting that holds the OAuth client id |
| `scopes_config` | no | The `plugins.<id>` setting that overrides `scopes_default` |
| `client_secret` | no | Name of a package secret sent to the token endpoint when set. The plugin never receives it (3.7) |
| `secret`, `refresh_secret` | yes | Package secret names the access token and the refresh token are stored under |
| `config_from_token` | no | `{<setting>: "user_id"}`: the setting is filled from the sign-in's user id while it is unset |

Every secret name must be declared in the package's `secrets`; a declaration that is malformed or names an undeclared secret is ignored. The flow is in 3.7.

### 2.3 Plugin entries

| Field | Meaning |
|---|---|
| `id` | Plugin id; its prefix must equal `interface` |
| `interface` | `host`, `runtime` or `integration` |
| `entry.node` | Path of a JavaScript file run with the server's own Node binary (`process.execPath`) |
| `entry.command` | Path of an executable in the package, for other languages |
| `entry.args` | Extra arguments |
| `config_schema` | Per-plugin schema; overrides the package's `config_schema` for this plugin |
| `secrets` | Subset of the package's `secrets`; default all of them |
| `env_passthrough` | Extra environment variable names the plugin receives (3.2) |
| `whoami_env` | Host plugins: environment variable names the CLI forwards to `whoami` (host.md 2.5) |

### 2.4 Agent-run sources

A `schedules[]` entry is an agent-run source: a scheduler entry that runs an unattended session with role `poll`. Fields: `id`, `role` (must be `poll` in v1), `skill`, `prompt`, `tier` (default `cheap`), exactly one of `interval` (`<n>m` or `<n>h`) or `cron`, `working_hours` (default true), and `mcp_read` (MCP read tools the run may use, `[{server, tools}]`). The scheduler entry id is `source:<package id>/<schedule id>`; the source id that `inbox.add` and `cursor.set` take is `<package id>/<schedule id>`. The server mints a session token for each run and launches it with `runtime.launch` (`interactive: false`) and the permission files for role `poll` (runtime.md 4). The user overrides the timing with the setting `schedules.<entry id>` (data spec, `config.md` section 3).

### 2.5 Validation

The server validates a manifest at `plexus package add`, at start-up and in doctor. Each rule below is a contract test (contract-tests.md, group M).

| # | Rule | Failure |
|---|---|---|
| M1 | Manifest parses as YAML 1.2 and matches the schema | `invalid`, with JSON Pointer |
| M2 | `requires.plexus` is a valid range and the running version satisfies it | `invalid` ("needs Plexus <range>") |
| M3 | Every path is relative, has no `..` segment, resolves inside the package after symlink resolution, and exists | `invalid` |
| M4 | Plugin id prefix equals `interface` | `invalid` |
| M5 | Plugin ids are unique within the package and across installed packages | `conflict` |
| M6 | Each skill folder has `SKILL.md` with front matter `name` equal to the folder name and a non-empty `description` | `invalid` |
| M7 | Fragment roles are role names; fragment files are Markdown | `invalid` |
| M8 | `config_schema` files are valid JSON Schema 2020-12 with root `type: object` | `invalid` |
| M9 | Plugin `secrets` are a subset of package `secrets` | `invalid` |
| M10 | Each `action` contribution names a registry command whose effect class is `read` or `local` and whose `callers` include `user` | `invalid`; the contribution is disabled |
| M11 | `protected` appears only in the core manifest | `invalid` |
| M12 | Overlays and job types validate against their schemas | `invalid` |

A package that fails M1 to M9, M11 or M12 is not installed (at `package add`) or not loaded (at start-up); the server still starts and doctor reports it. M10 disables only the contribution.

### 2.6 Install, enable and activation

- Installing is a user-credential action done in the dashboard. `plexus package add <npm name | path | git url>` prints the dashboard link. The dashboard calls `package.inspect`, which fetches the package into a staging folder, validates it, and returns the install preview: id, version, each plugin with its interface, each declared secret, skills, job types, each `cardRenderer` module with its kind, each plugin's `env_passthrough` names, the `agent_policy` rules, the `schedules` entries and the `overlays` (the API's `package.inspect` result). After the user confirms, `package.add {source, confirm}` copies the package to `.plexus/packages/<id>/`, appends `{id, source, version}` to `packages:` in `plexus.yaml`, appends its plugin ids to `plugins:`, and starts the plugins.
- npm sources are installed with `npm install --ignore-scripts --omit=dev` into the staging folder. Lifecycle scripts never run.
- First-party packages (`host-orca`, `host-claude-code`, `runtime-claude-code`, `integration-github`) ship inside the `plexus` npm package. They are not listed in `packages:`. Their non-code contributions are active only while one of their plugins runs: for a host or runtime package, only while its plugin is the one `host:` or `runtime:` selects.
- A plugin starts only when its id is in `plugins:`. For hosts and runtimes, only the plugin selected by `host:` or `runtime:` starts, plus any host plugin that still has a live session (host.md 4).
- `package.remove` (user credential) stops the package's plugins, removes it from `packages:` and its plugin ids from `plugins:`, and deletes `.plexus/packages/<id>/`. Data under `ext.<plugin id>` and its `plugin_state` rows are kept.
- `plexus.yaml` is in the config folder, so an agent can enable a package or plugin only through a config proposal, which is always approved by the user (data spec, `documents.md` section 13).
- Doctor reports a package listed in `packages:` but missing from `.plexus/packages/`, with the fix "reinstall `<source>` from the dashboard".

## 3. Plugin process model

### 3.1 Launch

The plugin supervisor starts each enabled plugin when the server starts, after the store opens and before the HTTP listener (design section 7, start-up). Each plugin is one child process:

| Property | Value |
|---|---|
| Executable | `process.execPath <package>/<entry.node> <args>`, or `<package>/<entry.command> <args>` |
| Working directory | The package folder |
| stdin, stdout | JSON-RPC (section 4) |
| stderr | Plugin log (3.6) |
| Shell | None; arguments are passed as an array |
| Windows | `entry.command` may be `.exe` or `.cmd`; `.cmd` runs through `cmd.exe /d /s /c` |

### 3.2 Environment

The server builds the plugin's environment from an allow-list. It must not pass anything else.

On Windows the process launcher also adds `HOMEDRIVE`, `HOMEPATH`, `LOGONSERVER`, `SYSTEMDRIVE`, `USERDOMAIN`, `USERNAME` and `WINDIR` from the server's environment; these are allowed. Names are compared case-insensitively on Windows. On macOS the system adds `__CF_USER_TEXT_ENCODING`; it is allowed.

| Variable | Source |
|---|---|
| `PATH`, `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TMPDIR`, `TEMP`, `TMP`, `LANG`, `LC_ALL`, `SystemRoot`, `ComSpec`, `PATHEXT`, `XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `XDG_RUNTIME_DIR`, `DBUS_SESSION_BUS_ADDRESS` | The server's environment, where set |
| Names in `env_passthrough` | The server's environment, where set; shown at install |
| `PLEXUS_PLUGIN_ID` | The plugin id |
| `PLEXUS_PLUGIN_DIR` | `<OS cache folder>/plexus/plugins/<plugin id>/`, created by the server |
| `PLEXUS_PROTOCOL` | `1` |
| `ELECTRON_RUN_AS_NODE` | `1`, only for a Node plugin and only when the server itself runs as Electron-as-node (started by the tray): the plugin runs with the server's own binary (`process.execPath`) |

The environment must never contain `PLEXUS_TOKEN`, a secret value, or any variable whose name starts with a prefix the server marks as session identity (`ORCA_`, `CLAUDE`, `TMUX`, `TERM_SESSION_ID`, `VSCODE_`). An `env_passthrough` entry with such a prefix is refused at install (M1). This applies the design rule that spawned processes never inherit a session identity.

### 3.3 Plugin directories

`PLEXUS_PLUGIN_DIR` is the only place a plugin may create files on its own initiative. Host plugins may also write `folder_files` into a placement folder (host.md 2.1). A plugin must not write into the data folder or the config folder, and must not read `.plexus/`; `init.data_dir` is given for reading the rest of the data folder only. State a plugin needs across restarts travels in fields the server stores for it: the poll `cursor` (integration.md 3) and `SessionRef.data` (host.md 1). Anything else a plugin keeps must be in `PLEXUS_PLUGIN_DIR` and must be rebuildable if that folder is deleted. The `plugin_state` table holds the server's own per-plugin records (crash counts, permission file hashes); plugins never read or write it.

### 3.4 Start sequence and states

```
stopped ──spawn──▶ starting ──describe ok, init ok──▶ ready
                      │                                │
                      └── fail ──▶ failed ◀── crash ───┘ (restart with backoff)
failed ──3 crashes in 10 min──▶ disabled
```

1. Spawn the process.
2. Send `describe` with timeout 10 s. The result must have `protocol: 1`, `interface` equal to the manifest's, and `id` equal to the manifest plugin id. A mismatch moves the plugin to `disabled` with reason `protocol_mismatch` or `identity_mismatch`; the server still starts. An error response or no reply within 10 s is a crash (3.5).
3. Validate the plugin's effective settings (`plugins.<id>`) against its config schema. A failure moves the plugin to `failed` with reason `config_invalid`; the server starts without it, and the plugin is not restarted until its config changes. Resolve secrets (3.7). A missing required secret moves the plugin to `failed` with reason `missing_secret:<name>`; it is not restarted until the user sets the secret (`secret.set`).
4. Send `init` with timeout 30 s (or the plugin's declared `timeouts.init`). `{ok:false}` moves the plugin to `failed` with reason `init:<code>`; it is not restarted until its config or secrets change or the user restarts it (`plugin.restart`).
5. `ready`: the server routes calls to it.

Calls to a plugin that is not `ready` return `{ok:false, code:"disabled"}` at once, without waiting.

### 3.5 Crash handling and restart

A crash is any of: the process exits while not shutting down; a line on stdout is not valid JSON or not a valid response; a response has an unknown `id`; `ping` gets no reply within 5 s.

| Rule | Value |
|---|---|
| In-flight calls on crash | Fail with `{ok:false, code:"crashed"}` |
| Restart delay | 1 s, 2 s, 4 s, 8 s, … doubling, at most 60 s: the n-th crash since the count was last cleared (`plugin.enable`, `plugin.restart` or a server restart) waits 2^(n-1) s |
| Disable | The third crash within any 10-minute window moves the plugin to `disabled` (a crash exactly 10 minutes old still counts) |
| Re-enable | `plugin.restart` (user credential), or a server restart; both clear the crash count |
| Reporting | Each crash is a `plugin.state` event with state `crashed`, shown in doctor with the last 20 stderr lines |

A send interrupted by a crash or a timeout has an unknown outcome. The server must not retry it automatically; the action moves to `failed` with an unknown outcome stated in its reason (integration.md 4.4).

### 3.6 Timeouts

- Every call has a timeout: 30 s by default; `describe` 10 s; `ping` 5 s; `shutdown` 5 s. A plugin may declare `timeouts` in `describe` (1 s to 600 s per method). For `actions.send`, an action definition's `timeout_ms` overrides the plugin's.
- On timeout the server fails the call with `code: "timeout"` and sends `ping`. A late response to a timed-out id is discarded and is not a crash. The plugin is not told of the timeout; a call it is still working on finishes and its response is discarded.

### 3.7 Secrets

- Config holds no secret values. A package declares secret names; the user sets values in the dashboard (`secret.set`, user credential), stored in the OS secret store (data spec, `config.md` section 7).
- At init the server passes, in `init.secrets`, only the names the plugin may receive (2.3) that resolve. Values are never passed in the environment, in arguments, or in any other call.
- When a secret value changes, the server restarts each plugin that receives it (`shutdown`, then the start sequence).

#### Managed sign-in (`x-oauth`)

For a plugin whose package declares `x-oauth` (2.2.1) the server runs an OAuth 2 authorization-code flow with PKCE (S256) and a loopback redirect on `127.0.0.1`, started by `plugin.oauthStart` (user credential). The browser sign-in needs the client id setting (`client_id_config`).

- The server stores the access token under `secret` and the refresh token under `refresh_secret`, in the OS secret store. The plugin receives only the access token, in `init.secrets`, like any secret.
- The server refreshes the access token shortly before it expires and before the plugin starts, and restarts the plugin when the stored token changes. A refresh that fails keeps the old token and is retried later, unless the provider says the refresh token will never work (a permanent error), which asks the user to sign in again.
- The sign-in state (user id, expiry, last refresh error) is the `plugin_state` record `core.oauth` of the plugin id. `plugin.oauthStatus` reports it and `plugin.oauthSignOut` ends it.
- A static token wins: a hand-set value of the `secret` name (`secret.set` or `secret.delete`) ends the managed sign-in and deletes the refresh token.
- A setting named in `config_from_token` takes the sign-in's user id while the user has not set it.
- Completing the sign-in, like `plugin.enable`, runs the plugin's `poll:<id>` entry at once (integration.md 3).
- The plugin log writer replaces each secret value passed to the plugin with `[secret:<name>]`. The server's log writer replaces every known secret value with `[redacted]` (data spec README 2.3).

### 3.8 Logging

- Each stderr line is written to `.plexus/logs/plugins/<plugin id>.log` as `<ISO time> <line>`, after redaction. A line that parses as JSON `{level, msg, ...}` is written as is, with the time added.
- The file rotates at 5 MB; three rotated files are kept. Retention (design section 4) applies.
- stdout must carry only protocol messages. Any other output on stdout is a crash (3.5).

### 3.9 Shutdown

The server sends `shutdown`, waits for its response (5 s), and closes the plugin's stdin. The plugin must exit within 5 s of stdin closing. Otherwise the server sends SIGTERM, waits 2 s, then SIGKILL (on Windows, `taskkill /pid <pid> /t /f`). The server shuts all plugins down in parallel when it stops.

## 4. Protocol

Schemas: `schemas/protocol.schema.json`, and one schema per interface.

### 4.1 Framing

- Each message is one JSON text encoded as UTF-8, followed by `\n`. A reader must accept `\r\n`. Messages must not contain a literal newline; JSON escapes are used.
- A message must be at most 8 MiB. A longer line from a plugin is a crash; the server never sends one.
- No byte-order mark, no headers, no batching (JSON-RPC batch arrays are invalid).

### 4.2 Messages

| Direction | Kind | Shape |
|---|---|---|
| Server → plugin | Request | `{"jsonrpc":"2.0","id":<int>,"method":<string>,"params":<object>}` |
| Plugin → server | Response | `{"jsonrpc":"2.0","id":<int>,"result":<result>}` or `{"jsonrpc":"2.0","id":<int>,"error":{code,message}}` |

- Request ids are integers starting at 1, increasing per plugin process. The server never reuses an id within a process.
- `params` is always an object, even when empty (`{}`).
- The server sends no notifications, and plugins never send requests or notifications. The server ignores a message without an `id` from a plugin and counts it as a crash only if it is not valid JSON.
- Responses may arrive in any order. The server sends at most `max_concurrency` requests (from `describe`, default 1) to a plugin before responses arrive; further calls queue in the server in arrival order.

### 4.3 Results

Every result is `{ok: true, ...}` or `{ok: false, code, reason}`. A plugin must not let an exception cross the boundary: an uncaught failure inside a method must become `{ok:false, code:"internal", reason}`.

| Code | Returned by | Meaning |
|---|---|---|
| `unsupported` | plugin | The operation is not implemented, or the capability is absent |
| `invalid` | plugin | Params or a draft fail a rule; `field` holds a JSON Pointer |
| `not_found` | plugin | The external object or session does not exist |
| `conflict` | plugin | State on the other side forbids it now (for example, a non-fast-forward push) |
| `unauthorized` | plugin | The secret was rejected by the external system |
| `rate_limited` | plugin | Try again later; `retry_after_s` should be set |
| `unavailable` | plugin | The external system or host could not be reached |
| `refused` | plugin | The plugin will not do it because it would break a core rule (for example, releasing would stop kept children) |
| `internal` | plugin | Any other failure |
| `timeout`, `crashed`, `disabled` | server only | Synthesised by the supervisor |

JSON-RPC `error` responses are for protocol faults only (`-32700` parse error, `-32600` invalid request, `-32601` method not found, `-32602` invalid params, `-32603` internal). The server treats `-32601` as `{ok:false, code:"unsupported"}` and every other `error` as `{ok:false, code:"internal"}`.

When a command fails because of a plugin result, the command error carries the plugin code in `details.plugin_code` and the plugin's reason in `details.reason`, and maps the code to a registry error code (API spec, `README.md` section 1.3). This table is the only mapping:

| Plugin code | Registry code |
|---|---|
| `unsupported` | `unsupported` |
| `invalid` | `invalid` |
| `not_found` | `not_found` |
| `conflict`, `refused` | `conflict` |
| `internal` | `internal` |
| `unauthorized`, `rate_limited`, `unavailable`, `timeout`, `crashed`, `disabled` | `unavailable` |

### 4.4 Common methods

Every plugin must implement these.

| Method | Params | Result | Notes |
|---|---|---|---|
| `describe` | `{protocol: 1, plexus_version}` | `{ok, id, interface, protocol, version, capabilities, timeouts?, max_concurrency?}` | No side effects; may be called before `init` |
| `init` | `{config, secrets, plugin_dir, data_dir, plexus_version, log_level, test?}` | `{ok: true}` or fail | Called once per process. Plugins have no callback into the server; everything a method needs is in `init` or the call's params |
| `ping` | `{}` | `{ok: true}` | Must answer within 5 s even while other calls run |
| `shutdown` | `{}` | `{ok: true}` | After it, the plugin must accept no further requests |

Capabilities are per interface (host.md, runtime.md, integration.md). The server ignores capability keys it does not know.

### 4.5 Versioning

`protocol: 1` covers the common methods and all three interfaces. A plugin whose `describe` reports another value is disabled (3.4). New optional methods or result fields may be added within protocol 1; plugins must ignore unknown params fields, and the server ignores unknown result fields other than in `{ok:false}` results, which are strict.

### 4.6 Worked transcript

An integration plugin starts, answers a poll, then fails a send. `→` is server to plugin.

```
→ {"jsonrpc":"2.0","id":1,"method":"describe","params":{"protocol":1,"plexus_version":"1.0.0"}}
← {"jsonrpc":"2.0","id":1,"result":{"ok":true,"id":"integration-github","interface":"integration","protocol":1,"version":"1.0.0","capabilities":{"refs":true,"poll":true,"actions":true,"ref_kinds":["pr","issue"]},"timeouts":{"poll":120000,"actions.send":300000},"max_concurrency":2}}
→ {"jsonrpc":"2.0","id":2,"method":"init","params":{"config":{"repos":["example-org/app"]},"secrets":{"github_token":"ghp_…"},"plugin_dir":"/Users/u/Library/Caches/plexus/plugins/integration-github","data_dir":"/Users/u/plexus-data","plexus_version":"1.0.0","log_level":"info"}}
← {"jsonrpc":"2.0","id":2,"result":{"ok":true}}
→ {"jsonrpc":"2.0","id":3,"method":"poll","params":{"config":{"repos":["example-org/app"]},"cursor":null,"jobs":[]}}
← {"jsonrpc":"2.0","id":3,"result":{"ok":true,"items":[],"cursor":"{\"since\":\"2027-03-03T10:00:00Z\"}","sets":{"review_requested":[]}}}
→ {"jsonrpc":"2.0","id":4,"method":"actions.send","params":{"id":"01JQ9C4RXT","action":"comment","target":{"repo":"example-org/app","number":412},"content":"Rebased on main."}}
← {"jsonrpc":"2.0","id":4,"result":{"ok":false,"code":"rate_limited","reason":"secondary rate limit","retry_after_s":30}}
```

## 5. Node SDK

The package `plexus-plugin-sdk` exports `serve(impl)`. It must:

- implement framing, `describe` (from `impl.describe`, a plain object), `ping` and `shutdown`;
- call `impl.init(params)` and then route each method name to `impl[method]` (dots become nesting: `actions.send` → `impl.actions.send`);
- turn a missing method into `{ok:false, code:"unsupported"}`, a thrown error into `{ok:false, code:"internal", reason: err.message}`, and a returned value without `ok` into `{ok:true, ...value}`;
- give each method a second argument `ctx = {log, http, exec}`: `log.info|warn|error(msg, fields)` writes JSON lines to stderr; `http(url, options)` is `fetch`, and `exec(argv, {cwd, env, stdin})` runs a command without a shell and resolves `{exit, stdout, stderr}` (on Windows a bare name is also found as a `.cmd` or `.bat` on PATH, and an npm shim for an executable is run as that executable; `resolveCommand` of `plexus-plugin-sdk/command`); when `init.test.replay_dir` is set, both answer from recorded fixtures (contract-tests.md 3) and never reach the network or run a command;
- never write to stdout except protocol messages (it replaces `console.log` with a stderr writer).

```js
import { serve } from "plexus-plugin-sdk";
serve({
  describe: { id: "integration-example", interface: "integration", protocol: 1, version: "0.1.0",
              capabilities: { refs: true, poll: false, actions: false } },
  async init({ config, secrets }) { /* keep config */ return { ok: true }; },
  refs: {
    async parse({ text }) { return { refs: [] }; },
    async get({ refs }, ctx) { return { items: refs.map(ref => ({ ref, ok: false, code: "not_found" })) }; }
  }
});
```

## Spec decisions

Choices this unit makes where the design is silent. Each is the simplest option consistent with the design.

| # | Decision | Reason |
|---|---|---|
| SD1 | Plugin id is `<interface>-<name>`; the name is the key in `host:`, `runtime:`, refs, actions and `send_policy` | The design uses `host: orca` with plugin `host-orca` and `github` with `integration-github`; one rule joins them |
| SD2 | Interface value for the Agent runtime is `runtime` | Matches the plugin id prefix `runtime-` |
| SD3 | No notifications in either direction; plugins never send requests | The design says plugins have no callback into the server; a timed-out call is failed and its late response discarded, so no cancel message is needed |
| SD4 | `max_concurrency` defaults to 1 | Simplest plugin code; a plugin opts in to parallel calls |
| SD5 | Secrets go only in `init`; a secret change restarts the plugin | The design's send diagram shows secrets with the send; passing them once is equivalent and keeps one path |
| SD6 | `ping` health check after each timeout | Distinguishes a slow method from a hung process without a separate heartbeat |
| SD7 | Plugin environment is an allow-list; session-identity prefixes are refused | Applies "spawned processes never inherit identity" to plugins and to what they spawn |
| SD8 | Plugin work directory is in the OS cache, not the data folder | Keeps "only the server writes data" true |
| SD9 | First-party plugins ship inside the `plexus` npm package | One install command (design section 7) |
| SD10 | `package.add` writes `{id, source, version}` to `packages:` in `plexus.yaml` (data spec format) | A restored config folder can reinstall its packages |
| SD11 | npm installs run with `--ignore-scripts` | No package code runs before the user has seen what it declares |
| SD12 | Manifest field `overlays[]` lets packages overlay | The design says a higher layer may overlay but its manifest has no field for it |
| SD13 | Manifest field `schedules[]` declares agent-run sources, role `poll` only in v1 | The design has packages supply agent-run sources but no manifest field; digests run as ordinary scheduled worker runs later |
| SD14 | A send interrupted by a crash or timeout becomes `failed` with a reason saying the result is unknown; never auto-retried | Retry is a user-credential call in the design; an automatic retry could send twice |
| SD15 | Unknown manifest fields are invalid except `x-*` | Catches typos; leaves room for tooling |
| SD16 | `list` every 60 s; a session missing from two consecutive lists becomes `lost` | One missed list (host restart) does not mark sessions lost |
| SD17 | Host `release` takes `worktree: keep\|remove`; the core decides, the plugin removes with its host's tool | The design has the core check before "any host removes a worktree" but no operation to remove one |
| SD18 | Host capability `runtime_launch` and spawn param `folder_files` | Orca starts agents by name and cannot take runtime argv, so permissions must be written into the folder |
| SD19 | `runtime.launch` serves both host-started sessions (`interactive: true`) and unattended poll runs (`interactive: false`) | The Host interface needs runtime argv; one operation gives it for both uses |
| SD20 | Code-host CLI write rules and the write tools of an external system's MCP server come from packages (`agent_policy`), not the core list | The core names no external system or MCP tool |
| SD21 | `push` target includes `head`, set by `validate` | Binds the approval to exact commits |
| SD22 | First poll returns no history; `refs.get` at most once per 10 minutes per ref | Avoids a flood of old items; bounds API use |
| SD23 | Overlay operations skip individually when a heading is missing; protected-section violations refuse the whole overlay | Keeps customisations working after a rename; never partially weakens a protected rule |
| SD24 | Claude Code skills are installed as a generated local marketplace plugin `plexus` | The design says host skill packages are generated at install |
| SD25 | On Orca, a session the server starts needs a coordinator; with no orchestrator lease holder the spawn is refused and the action waits for the user | Orca attaches every worker to a coordinator |
| SD26 | The core permission policy denies agent writes to the config folder and to server-owned data folder paths, allows writes to the agent workspace, denies every spawned session reads of `.plexus/agent.token` and of the session token cache, and denies the client commands that touch the user token (runtime.md 4.1) | Applies the three zones and the rule that no agent path reaches the user credential |
| SD27 | Dashboard contributions only draw; `action` contributions bind only `read` and `local` commands; the core always draws the approval view | Renderer modules run in the page with the user's cookie, so the install preview is the trust point and no contribution can reach a `user` command |

## Names introduced

Names this unit defines that other units use as written here. Names owned by the API and data specs (commands, roles, events, settings, files) are used here as those specs give them.

| Name | Meaning | Used in |
|---|---|---|
| `runtime` (interface value) | The Agent runtime interface in `describe` and manifests | here, runtime.md |
| plugin name | Plugin id minus its interface prefix | here, all |
| `describe`, `init`, `ping`, `shutdown` | Common protocol methods | here |
| fail codes `unsupported`, `invalid`, `not_found`, `conflict`, `unauthorized`, `rate_limited`, `unavailable`, `refused`, `internal`; server-only `timeout`, `crashed`, `disabled` | Plugin result codes and their registry mapping (4.3) | here, API spec |
| plugin states `stopped`, `starting`, `ready`, `failed`, `disabled` | Supervisor states | here, API (`Plugin`), behaviour, UX |
| `PLEXUS_PLUGIN_ID`, `PLEXUS_PLUGIN_DIR`, `PLEXUS_PROTOCOL` | Plugin environment | here |
| `.plexus/packages/<id>/`, `.plexus/logs/plugins/<id>.log`, `.plexus/permissions/<runtime id>/<role>/` (for a `poll` run with `mcp_read`, `<role>/<first 12 hex of sha256 of the JSON of its MCP rules>/`; for a yolo run's worker, `worker-yolo/`), `.plexus/cache/skills/<name>/` | Installed packages, plugin logs, written launch permission files, resolved skills | data spec (folder layout) |
| session names `plexus`, `<job>`, `<job>-r<run>`, `review-<short action id>`, `poll-<package>-<source>` | Host display names | host.md, behaviour |
| renderer exports `tile`, `popup`, `chip(model, ui)`; `ui.h`, `ui.token`, `ui.link`; tokens `--px-<name>`; `ui/tokens.css`, `custom/ui/tokens.css` | Dashboard module contract | dashboard.md, UX |
| card kind grammar `job:`, `inbox:`, `action:`, `ref:` | Contribution matching | dashboard.md, UX |
| action params `$from`, `$ask`; `confirm` | Action contribution | dashboard.md, UX |
| `x-secret-name` schema keyword | Marks a config property that holds a secret name | layers.md |
| `test/config.yaml`, `test/secrets.yaml`, `test/scenarios.yaml`, `test/fixtures/` | Contract kit inputs in a package | contract-tests.md |
| manifest fields `overlays`, `schedules` (with `mcp_read`), `agent_policy`, `protected`, `plugins[].entry`, `config_schema` (per plugin), `secrets` (per plugin), `env_passthrough`, `whoami_env` | Manifest fields beyond the design's | here, API (`host.status` `whoami_env`) |
| `plexus-plugin-sdk`, `serve(impl)`, `ctx.log/http/exec` | Node SDK | here, author guide |
| `plexus-plugin-testkit` | Contract test kit, run with `npx plexus-plugin-testkit <dir>` | contract-tests.md |
| host capabilities `spawn`, `wake`, `completion_push`, `runtime_launch` (`argv`/`agent`), `runtimes` | Host capabilities | host.md, API (`host.status`) |
| spawn params `folder_files`, `parent`, `takeover_of`; placement `root`; release params `children`, `worktree` | Host params | host.md, behaviour |
| runtime operation `launch` with `interactive` | Argv for host-started and poll sessions | runtime.md, behaviour |
| integration capability `poll_interval` | Default interval of `poll:<plugin-id>` | integration.md, data (`config.md` section 4) |
| ref state `open`, `active`, `closed`; `state_label` | refs.get result | integration.md, UX |
| integration capability `watch`; method `refs.watch`; refInfo fields `assignee`, `blocked` | Follow the descendants of a ref or the result of a query | integration.md 2 |
| permission policy rule `{action, effect}`; actions `shell`, `mcp`, `write`, `read`, `read_secret_store`; `folder` `data` or `config`; effects `deny`, `ask`, `allow` | Core policy passed to `permissions` | runtime.md, behaviour |
| manifest field `x-oauth`; plugin_state key `core.oauth`; commands `plugin.oauthStart`, `plugin.oauthStatus`, `plugin.oauthSignOut` | Managed browser sign-in | here (2.2.1, 3.7) |
| plugin_state key `core.permissions` | Hashes of written folder permission files | runtime.md, data |
| plugin_state key `core.skills` | Hash of the skills and `mcp_command` last passed to `installSkills` | runtime.md, behaviour |
