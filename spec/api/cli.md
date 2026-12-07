# CLI

The `plexus` CLI is a thin client generated from `registry.json`. It parses arguments, checks them against the command's `args` schema, sends one HTTP request to the server, and prints the result. It never writes the data folder or the config folder. When the server is down it reports that and exits 8. The CLI never presents the user credential to the server: the CLI form of a `user` command prints a dashboard link (section 3). The only commands that run without the server are the client-only commands (section 6) and the offline part of `plexus doctor`.

## 1. Syntax

```text
plexus [global flags] <command words> [positional args] [--flag value]...
```

| Element | Rule |
|---|---|
| Command words | The entry's `cli`, e.g. `job move`. Default: the command name split at the dot, camelCase turned into kebab-case (`job.setFields` → `job set-fields`). |
| Fixed flags | A `cli` value may contain one fixed flag (`compact --history`). The parser matches the longest `cli` value first, fixed flags included. |
| Positional args | The entry's `positional`, in order. A positional arg may instead be given as its flag. |
| Flags | `--<arg>` with the arg name in kebab-case (`waiting_on` → `--waiting-on`). |
| Strings | Taken as they are. |
| Integers, numbers | Parsed; a bad number is `usage`. |
| Booleans | `--flag` sets true, `--no-flag` sets false. |
| Arrays | Repeat the flag: `--status active --status waiting`. An array of objects takes one JSON object per flag. A value that is JSON text of an array (`--auto-when '[{...},{...}]'`) gives all its elements at once, and may be mixed with repeated flags. A string item that itself looks like a JSON array must therefore be given inside a one-element array. |
| Objects and free JSON values | JSON text: `--target '{"repo":"example-org/app","number":412}'`. An arg whose schema also allows a string (such as the `config set` value) is parsed as JSON and taken as a string if that fails. |
| Text args | Each arg in `text_args` also accepts `--<arg>-file <path>`; `-` reads stdin. Giving both forms is `usage`. |
| `--` | Ends flags; later words are positional. |

Global flags, accepted anywhere on the line: `--json`, `--quiet`, `--data <dir>`, `--all` (section 4), `--help`, `--version`. No other registry command arg may use these names: the client-only `init` and `restore` declare `data`, the data folder they act on, and `auth.signOut` declares `all`; for those commands the flag sets the arg.

The CLI validates the input against the bundled `args` schema before it contacts the server. Unknown flags, missing required args and schema failures exit 2 without a request. Section 3 relaxes this for `user` commands.

Examples:

```sh
plexus job move node22 waiting --waiting-on "CI runner image from example-team"
plexus job set-section node22 "Where I am" --text-file notes.md
plexus outbox draft --integration github --action comment \
  --target '{"repo":"example-org/app","number":412}' \
  --content "Rebased on main; CI is green." --summary "Tell reviewers the PR is rebased"
plexus mail read --box role:orchestrator --json
plexus config propose release-notes-skill --reason "Add a release-notes skill"
plexus role worker
```

## 2. Folders and credential

The config folder is `PLEXUS_CONFIG_DIR` when set, else the platform default: `~/Library/Application Support/plexus` on macOS, `%APPDATA%\plexus` on Windows, and `$XDG_CONFIG_HOME/plexus` or `~/.config/plexus` on Linux. It holds `plexus.yaml`, `config/` and `custom/` (data specification, `config.md`).

The data folder is the first of:

1. `--data <dir>`.
2. The environment variable `PLEXUS_DATA`.
3. The `data` value of the pointer file `location.json`, written by `plexus init` (data specification, `config.md`).
4. `~/plexus-data`.

The credential is the first of:

| Source | Used when |
|---|---|
| `PLEXUS_TOKEN` | It is set. Host plugins set it to the session token in every session they start; the server sets it for poll and reviewer runs. For a hand-started session it is an optional override of the cache. |
| The session token cache | A cache entry matches the caller (below). This is how a session the user started by hand acts as itself after `session register`. |
| `.plexus/agent.token` in the data folder | Otherwise. This is the agent file token, used by sessions the user starts by hand until they register, and by the user's own shell. Spawned sessions are denied reading it. |

A `pxu_` token in `PLEXUS_TOKEN` is refused: the CLI writes "the user credential must not be given to the CLI" to stderr and exits 6. The CLI always sends `X-Plexus-Client: cli`.

For `session register`, the CLI calls `host.status`, then fills `env` with only the variables named in `capabilities.whoami_env` and `pids` with its ancestor process ids, nearest first. It prints the returned `environment` lines (`PLEXUS_TOKEN=<token>`) after the result; exporting them is optional.

**Session token cache.** After a successful `session register`, the CLI writes one entry per host session:

| Item | Rule |
|---|---|
| Folder | `<OS cache dir>/plexus/sessions/`, created owner-only (mode 0700; owner-only ACL on Windows) |
| File | `<key>.json`, owner-only (mode 0600; owner-only ACL on Windows). `<key>` is the first 16 hex characters of the SHA-256 of `<data folder absolute path>\n<host plugin id>\n<host session id>`, the host session id being `session.host_ref.id` from `whoami` |
| Content | JSON `{data, host, host_ref_id, env, pid, token}`: the data folder path, the host plugin id, the host session id, the `env` the CLI sent, the result's `pid`, and the token. Written atomically (temporary file, then rename) |
| Match | An entry matches a call when `data` is the call's data folder, the caller's value of every variable in `env` equals the stored value, and, when `pid` is not null, `pid` is one of the caller's ancestor process ids. If several match, the newest file wins |
| Refused token | When the server answers `unauthorized` to a cached token, the CLI deletes the entry, writes the error and `Run: plexus session register` to stderr, and exits with the error's code. It does not fall back to the file token |
| Removal | The CLI deletes the entry after a successful `session done` for that session. `plexus uninstall` deletes the folder |

The MCP server reads the same cache, with the same rules, at each tool call (`mcp.md`). Runtime permission files deny every spawned session reading the cache folder, as for `.plexus/agent.token`.

## 3. User commands print a dashboard link

A command with effect `user` is run by the user in the dashboard, not by the CLI. Its CLI form makes no request. It prints one line:

```text
Run this in the dashboard: http://127.0.0.1:7420/#/cmd/backup.create?dir=%2FVolumes%2FBackup
```

| Rule | |
|---|---|
| U1 | The link is `http://127.0.0.1:<port>/#/cmd/<name>?<args>`. The port comes from `.plexus/server.json`; if the server is not running, the CLI exits 8 as for any command. |
| U2 | `<args>` are the args given on the command line, encoded as HTTP query-string args (`http.md` section 1.1). Required args may be missing; the dashboard asks for them. Text args given as files are left out. |
| U3 | The link carries no credential, token or pairing code. `secret set` takes the secret's name only; the value is typed in the dashboard. |
| U4 | Opening the link shows the command's confirm view: its summary, its args and a Run button. For `package.add`, `storage.compactHistory` and `config.applyProposal` the view first shows the plan or diff that the confirm hash covers. The dashboard never runs a command from a link without the user's click. |
| U5 | The CLI exits 0 after printing the link. With `--json` it prints `{"ok":true,"link":"<url>"}`. |

## 4. Output

| Mode | stdout | stderr |
|---|---|---|
| Default | The result for a person: one `key: value` line per top-level field for an entity; an aligned table with short ids for a page; Markdown fields printed as they are. `role` prints only the text. | Errors as `plexus: <code>: <message>`, then one line per `details.errors` entry. Warnings (version mismatch). |
| `--json` | The whole envelope, `{"ok":true,…}` or `{"ok":false,…}`, as one line of JSON. | Warnings only. |
| `--quiet` | Nothing on success. | Errors. |

A paginated command prints one page. The default output ends with `more: --cursor <next_cursor>` when there is a next page. `--all` follows `next_cursor` until the end and prints every item.

External-content fields arrive already wrapped by the server (`README.md` 4.4); the CLI prints them as they are.

## 5. Exit codes

| Exit | Meaning |
|---|---|
| 0 | Success, including a printed dashboard link |
| 1 | `internal` |
| 2 | `usage` |
| 3 | `not_found` |
| 4 | `conflict`, or a client command's question answered no |
| 5 | `invalid` |
| 6 | `forbidden` |
| 7 | `unsupported` |
| 8 | `unavailable`, including "server not running" |
| 9 | `plexus doctor` reported a failing finding (`error`, or also `warn` with `--check`) |

## 6. Client-only commands

These have effect `client`. They run in the user's shell, need no server, and are not HTTP routes or MCP tools. Runtime permission files deny agent sessions `plexus open`, `plexus init`, `plexus restore` and `plexus uninstall`, and deny every spawned session reading `.plexus/agent.token` and the session token cache folder (`README.md` SD-11).

| Command | Behaviour | Exit |
|---|---|---|
| `plexus init [--data <dir>] [--config <dir>] [--host <h>] [--runtime <r>] [--no-login-item] [--yes] [--answers <file>]` | Section 6.1. | 0, or 1 with the failed step named (steps 1 to 7; step 8 never causes exit 1) |
| `plexus start [--foreground] [--break-lock]` | Without `--foreground`: starts the server as a detached process, then polls `/health` for up to 15 seconds and prints the URL. If a server is already running for the folder, prints "already running at <url>". With `--foreground`: runs the server in this process until it stops; login items use this. On macOS and Linux the server's `PATH` is that of the user's login shell (`$SHELL -ilc`, 5 seconds at most) followed by any entry of the current `PATH` the shell lacks, because a login item or the tray starts with a minimal `PATH` that finds none of the user's tools; if the shell gives no `PATH`, the current one is kept. Windows is unchanged. | 0 running, or after a clean foreground stop; 8 failed to start, with the step named and the last 20 lines of the day's `.plexus/logs/server-<yyyy-mm-dd>.log` |
| `plexus stop`, `plexus restart` | The registry commands `server.stop` and `server.restart`. As `user` commands, they print a dashboard link (section 3); the tray app's Stop and Restart call them directly. | 0 |
| `plexus mcp` | Runs the MCP server on stdin and stdout (`mcp.md`). | 0 when stdin closes |
| `plexus open` | Reads the user token from the OS secret store, calls `auth.pairingLink`, and opens the link in the default browser. It never prints the link. | 0; 6 no user token; 8 server down |
| `plexus restore <dir> [--data <target>] [--config <target>]` | Section 6.3. | 0; 4 a target not empty; 3 backup files missing |
| `plexus uninstall [--yes]` | Section 6.4. | 0; 4 not confirmed; 1 a step failed (every step still runs) |

`plexus doctor` is a registry command (`doctor.run`). When the server is down, the CLI runs the checks that need no server, reading the data and config folders only, and adds an `error` finding "server not running" with fix `plexus start`. `plexus doctor --check` sets `strict`. Doctor writes nothing.

### 6.1 `plexus init`

`init` asks for the host and runtime when they are not given, and for nothing else. `--yes` takes the defaults for every question (the first installed host and runtime plugins). `--answers <file>` reads a YAML file with any of the keys `data`, `config`, `host`, `runtime` and `login_item`; a flag on the command line wins over the file. Without a terminal and without `--yes` or `--answers`, a missing answer fails the step.

The steps run in this order. Each first checks whether its result is already in place and skips if so, so `init` is safe to re-run and repairs a partial install. No step overwrites an existing config file, token or login item. Each step is logged to `.plexus/logs/init-<ts>.log` once the data folder exists.

| # | Step | In place when |
|---|---|---|
| 1 | Check Node 22 or later and `git` on `PATH`. | Always checked; failure stops `init`. |
| 2 | Create the config folder, `git init` it, write `.gitignore` (ignoring `config/local.yaml`), `plexus.yaml` with the chosen host and runtime and the default send policy `ask`, and an empty `config/settings.yaml`; commit. | `plexus.yaml` exists. |
| 3 | Create the data folder, `git init` it, write its `.gitignore`; commit. Write `location.json` when the data folder is not `~/plexus-data`. | The data folder is a git repository with the Plexus `.gitignore`. |
| 4 | Write `.plexus/agent.token` (the agent file token), owner-only. | The file exists with owner-only permissions. |
| 5 | Create the user token in the OS secret store (service `plexus`, account `user-token`). | The entry exists. |
| 6 | Start the server (`plexus start`). At start-up the server migrates the database, asks the runtime plugin for permission files and writes them, and calls `installSkills` (plugin specification, `runtime.md` sections 4 and 5). | `/health` answers. |
| 7 | Unless `--no-login-item`: install the login item (section 6.2). | The login item exists. |
| 8 | When a desktop session is present: open the dashboard as `plexus open` does. If the dashboard cannot be opened, `init` prints a warning naming the dashboard URL and `plexus open`, and still exits 0. | — |

### 6.2 Start at login

The login item runs the server when the user logs in. It is optional; `init` installs it unless `--no-login-item` is given, and `uninstall` removes it.

| Platform | Login item | Runs |
|---|---|---|
| macOS | launchd agent `~/Library/LaunchAgents/plexus.server.plist`, loaded with `launchctl bootstrap gui/<uid>`; `RunAtLoad` true, `KeepAlive` false | `plexus start --foreground` |
| Windows | Shortcut `Plexus.lnk` in the user's Startup folder (`shell:startup`). A shortcut has no environment block, so it runs `node.exe` on the launcher script `<data>/.plexus/start-login.mjs`, which sets `PLEXUS_DATA` and `PLEXUS_CONFIG_DIR` and then runs `plexus start --foreground`. The launcher is ignored by git, and is written and removed together with the shortcut | `plexus start --foreground`, through the launcher |
| Linux | systemd user unit `~/.config/systemd/user/plexus.service`, enabled with `systemctl --user enable` | `plexus start --foreground` |

Each item passes `PLEXUS_DATA` and, when set at `init`, `PLEXUS_CONFIG_DIR`.

### 6.3 `plexus restore`

Each target must be absent or empty, and no server may hold `<data target>/.plexus/server.lock`. The default targets are the folders of section 2. `restore` clones the data bundle into the data target and the config bundle into the config target, copies `state.db` to `<data target>/.plexus/`, copies `attachments/` if the backup has them, writes `location.json` when the data target is not the default, and writes a new agent file token. Session tokens in the restored database are revoked. The user token in the OS secret store is kept, or created if missing.

### 6.4 `plexus uninstall`

Asks `Uninstall Plexus? The data and config folders are kept. [y/N]` unless `--yes`. Then, in order: reads the user token and calls `server.stop` if the server runs; removes the login item (on Windows, with `.plexus/start-login.mjs`); calls the runtime plugin's `installSkills` with an empty list, then clears that plugin's `core.skills` hash so a later `init` installs the skills again; deletes `.plexus/permissions/`; deletes `location.json`, `.plexus/agent.token`, the session token cache folder (section 2) and the user token from the OS secret store. It prints that the data and config folders were kept, with their paths.

## 7. Help

`plexus help` lists groups and their commands with summaries. `plexus <words> --help` prints the command's summary, syntax, args with types and defaults, effect and callers, and notes, all from `registry.json`. `plexus --version` prints the package version and `api`.
