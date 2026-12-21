# Data spec: configuration reference

The config folder, every configuration key, its default and where it may be set. Schemas: `schemas/plexus-yaml.schema.json` and `schemas/settings.schema.json`. This file is the only list of configuration keys; other specs refer to it.

## 1. Files and layers

All configuration files are in the config folder (section 6), which is its own git repository. Agents read it and never write it; the runtime permission files deny agent writes to the whole folder. An agent changes configuration only through a config proposal (documents.md, section 13).

| File | In git | Holds | Changed by |
|---|---|---|---|
| `plexus.yaml` | yes | Folder identity and safety settings: format version, plugins, packages, send policy, reviewers, proposal approval, MCP access for agent roles, git commits, retention. | User-credential commands; applied protected-tier proposals; migrations; the user's editor. |
| `config/settings.yaml` | yes | The user's other settings. | User-credential commands; applied proposals; the user's editor. |
| `config/local.yaml` | no (ignored) | Settings for this machine only, such as the port and local paths. Same schema as settings.yaml. | User-credential commands; the user's editor. |
| `config/profile.md` | yes | Profile prose for role instructions. | Applied proposals; the user's editor. |
| `custom/**` | yes | The user layer (documents.md, section 12). | Applied proposals; the user's editor. |
| `location.json` | no (ignored) | The data folder path (section 6). | `plexus init`, `plexus restore`. |

The server commits every write it makes in the config folder, and commits the user's outstanding hand edits there in a separate commit before its next commit and at start-up (operations.md, section 2).

**Settings merge.** The effective settings are built from these layers, lowest first. A higher layer wins.

1. Core defaults (section 3).
2. Each installed package, in install order: the `default` values in its config schema, applied under `plugins.<plugin-id>`.
3. `config/settings.yaml`.
4. `config/local.yaml`.
5. Environment variables (section 5).

Merge rules: mappings merge by key, recursively. A scalar, a list or `null` in a higher layer replaces the lower value whole. The merged result must validate against the settings schema; otherwise the server refuses to start, naming the key and its layer. Each `plugins.<id>` value must validate against that plugin's config schema; otherwise only that plugin fails to start (state `failed`, reason `config_invalid`; plugin spec README, section 3.4) and the server starts without it. `doctor` prints each effective value with the layer it came from.

For a required key that no layer sets, the layer named is the highest layer that sets any key under the same `plugins.<id>`, else the package layer.

Layer labels, as `doctor` and start-up errors print them: `core`, `package <package-id>`, `config/settings.yaml`, `config/local.yaml`, `environment`; `plexus.yaml` values use `plexus.yaml`.

**plexus.yaml is not layered.** Its keys come only from the file plus the defaults in section 2. Neither `config/local.yaml` nor environment variables can change them.

**Unknown keys** in any of the three YAML files are invalid.

## 2. plexus.yaml keys

| Key | Type | Default | Rule |
|---|---|---|---|
| `format_version` | integer | required | Equal to the server's format version, or the server migrates or refuses (operations.md, section 1). |
| `migrations` | list of step ids | required | Ids of applied steps in order. The server appends to it. |
| `host` | name | required | Plugin `host-<host>` must be in `plugins`. |
| `runtime` | name | required | Plugin `runtime-<runtime>` must be in `plugins`. |
| `plugins` | list of plugin ids | required | Enabled plugins. Each must be bundled with the core or provided by an installed package. `plugin.disable` removes an id; `plugin.enable` adds it back. |
| `packages` | list | `[]` | Package ids in install order, as a bare id or `{id, source, version}`. Adding a package writes the object form, so a restore can reinstall. |
| `send_policy` | map outlet → policy | `{}` | Outlet key is an integration name. See below. |
| `send_policy.<outlet>.mode` | `ask` \| `review` \| `auto` | `ask` | |
| `send_policy.<outlet>.actions` | map action name → mode | `{}` | Overrides `mode` for named actions. Names must be actions the integration declares. |
| `send_policy.<outlet>.reviewer` | reviewer name | none | Required when `mode` or any `actions` value is `review`. Must be a key of `reviewers`. |
| `send_policy.<outlet>.chat_approval` | boolean | `false` | |
| `send_policy.<outlet>.auto_when` | list of rules | `[]` | Rules that send a matching action as `auto` at submit. See below. |
| `send_policy.<outlet>.auto_when[].name` | string | required | Unique within the outlet. Recorded as `approval.rule`. |
| `send_policy.<outlet>.auto_when[].action` | action name | required | An action the integration declares (`policy.set` checks; at load only non-empty). |
| `send_policy.<outlet>.auto_when[].target` | map target field → list of globs | none | Every named field must match one of its globs. |
| `send_policy.<outlet>.auto_when[].jobs` | list of globs | none | The action's job must match one. |
| `send_policy.<outlet>.auto_when[].until` | timestamp | none | The rule stops matching after this instant. |
| `send_policy.<outlet>.auto_when[].require` | list of `plexus_worktree` \| `pushed_by_job`, no repeats | `[]` | Ownership conditions that must all hold. See below. |
| `reviewers` | map name → `{skill, tier}` | `{}` | `tier` defaults to `default`. `skill` must resolve in the layer resolver. |
| `agent_mcp` | map role → server → grant | `{}` | MCP servers an agent role may use beyond Plexus. See below. |
| `agent_mcp.<role>` | `worker` \| `reviewer` \| `orchestrator` \| `job_orchestrator` | | `poll` is not a key: a poll run's MCP reads come from its schedule's `mcp_read`, which the user saw when installing the package (plugin `README.md` sections 2.4 and 2.6). |
| `agent_mcp.<role>.<server>` | server name | | As the runtime names it (plugin `runtime.md` 4.1): `<name>` for a user or project server, `plugin:<plugin>:<server>` for a plugin's server. Letters, digits, `_`, `.` and `-` in each part. Not `plexus` or `plugin:plexus:plexus`, which are always allowed. |
| `agent_mcp.<role>.<server>.access` | `read` \| `write` | required | `reviewer` takes `read` only. |
| `agent_mcp.<role>.<server>.allow` | list of tool names | none | `access: read` only: allow just these tools instead of the whole server. |
| `agent_mcp.<role>.<server>.deny` | list of tool names | `[]` | More write tools to deny, added to the package write lists. |
| `agent_mcp.<role>.<server>.ask` | list of tool names | `[]` | `orchestrator` and `job_orchestrator` only: these tools prompt. |
| `proposals.custom` | `ask` \| `auto` | `ask` | Approval mode for custom-tier config proposals (documents.md, section 13). Protected-tier proposals always need the user; no key changes that. |
| `git_commits` | boolean | `true` | `false` stops all commits by the server in both repositories (operations.md, section 2). |
| `retention.attachments_days` | integer ≥ 1 | 90 | state.md, section 6. |
| `retention.logs_days` | integer ≥ 1 | 90 | |
| `retention.cache_days` | integer ≥ 1 | 30 | |
| `retention.mail_days` | integer ≥ 1 | 90 | |
| `retention.events_days` | integer ≥ 1 | 90 | |
| `retention.inbox_days` | integer ≥ 1 | 90 | |
| `retention.sessions_days` | integer ≥ 1 | 90 | |

An outlet with no `send_policy` entry has `{mode: ask, actions: {}, chat_approval: false}`. The mode for an action is `actions[name]` if present, else `mode`.

**`auto_when`.** At `outbox.submit`, when the mode for the action is not `auto`, the server takes the first rule in list order that matches; a match makes the action `auto` whatever `mode` and `actions` say (behaviour `actions.md`, "Effective mode"). Rules only loosen. A rule matches when all of these hold:

- `action` equals the action name.
- For each field in `target`, the action's target has that field and its value matches one of the globs. A string is matched as is; an integer by its decimal text; any other value, or an absent field, never matches.
- With `jobs`, the action has a job and it matches one of the globs.
- With `until`, the server clock is at or before that instant.
- With `require`, every listed condition holds:
  - `plexus_worktree`: the action has a job, its target has `worktree` and `branch`, and a `worktrees` row (data `state.md`) has `path` equal to `worktree` resolved as the table stores it (the real path, else the absolute path), that `branch`, `created_by_job` equal to the action's job, and no `removed_at`. A worktree made by hand has no row and fails.
  - `pushed_by_job`: the action has a job, its target has `repo` and a branch (`branch` for a `push`; else `head`, or `branch` when there is no `head`; a `pr.merge` target has `head` set by the integration), and an earlier action of the same outlet, action `push`, state `sent` and the same job has a target with that `repo` and that branch as `branch`.

  A condition that cannot be evaluated for the action, for want of a job or a target field, fails, so the rule does not match and the mode applies. The conditions are read inside the submit transaction. They name the target fields `worktree`, `branch`, `head` and `repo` and the action name `push` directly; this version does not let an integration declare them.

Globs match the whole string and are case-sensitive: `**` matches any characters, `*` any characters except `/`, `?` one character except `/`; every other character matches itself. `example-org/*` matches `example-org/app` but not `example-org/app/x`; `fix/**` matches `fix/a/b`.

```yaml
send_policy:
  github:
    mode: ask
    auto_when:
      - name: push-own-branch
        action: push
        target: { repo: ["example-org/*"], branch: ["iter/*", "fix/**"] }
        jobs: [example-job]
        until: 2027-12-31T00:00:00Z
        require: [plexus_worktree]
      - name: pr-own-branch
        action: pr.create
        target: { base: [main] }
        require: [pushed_by_job]
```

**`agent_mcp`.** A grant lets one role call one MCP server's tools without a prompt. Tool names are literal (letters, digits, `_` and `-`); there are no wildcards. The **write list** of a granted server is the union of every active package's `agent_policy` deny `{action: {mcp: <server>, tool: <tool>}}` that applies to the role (plugin `runtime.md` 4.1) and the grant's `deny`.

- `access: read`: the server is allowed whole, except its write list, which is denied. With `allow`, only the listed tools are allowed, and the write list is still denied. A tool that no list names is allowed under a read grant without `allow`; under a grant with `allow` it follows the user's own harness settings.
- `access: write`: the server is allowed whole, except `deny` and the package write lists, which still hold (packages only tighten).
- A read grant whose write list is empty and that has no `allow` is not applied: the server stays denied, and doctor check `agent_mcp` reports an error. This fails closed for a server no package covers.
- `ask` needs a person to answer, so it is valid for the coordinator roles only.
- A role without grants keeps the plugin `runtime.md` 4.1 rules: denied for `worker` and `reviewer`, asked for the coordinators.

Rules checked at load and at `config.propose`, with the error printed after the key:

| Condition | Error |
|---|---|
| `ask` under `worker` or `reviewer` | `agent_mcp.<role>.<server>.ask needs a person; <role> runs unattended` |
| `access: write` under `reviewer` | `agent_mcp.reviewer.<server>.access must be read; reviewers only read` |
| `allow` with `access: write` | `agent_mcp.<role>.<server>.allow applies only to access read` |
| a tool in both `allow` and `deny` | `agent_mcp.<role>.<server> <tool> is both allowed and denied` |

The server applies a changed `agent_mcp` to the permission files when a proposal that changes it is applied; a hand edit takes effect at the next start, and until then doctor check `permissions` reports the files out of date. The server reads `plexus.yaml` leniently, so a grant that breaks the schema or these rules is never applied.

Example:

```yaml
agent_mcp:
  worker:
    github: {access: read}                 # write list from integration-github
    plugin:slack:slack: {access: read}     # write list from integration-slack
    glean: {access: read, allow: [chat, company_search]}
    stash: {access: write}
```

## 3. Settings keys (settings.yaml, local.yaml)

| Key | Type | Default | Meaning |
|---|---|---|---|
| `timezone` | IANA name or `system` | `system` | Zone for rendered dates, journal days and working hours. |
| `working_hours` | `null` or `{days, start, end}` | `null` | `null` means always. `end` earlier than `start` spans midnight; `end` equal to `start` is 24 hours from `start` on each listed day. |
| `server.port` | integer 1024–65535 | 7420 | Loopback port. Usually set in local.yaml. |
| `jobs.archive_after_days` | integer ≥ 0 | 14 | Days after `closed` before a done job moves to `archive/`. 0 archives at the next `core:archive` run. |
| `jobs.default_type` | job type name | `task` | Type of a job created without one. |
| `board.columns` | list of `{id, title, match}` | `[]` | Work columns. A card matches when every given criterion matches: `status`, `type`, `ref_system`, `ref_kind` (card has a ref with one of the values) and `labels_any` are "one of"; `labels_all` needs every label. `match` has no other criteria, and the board config has no saved filters: the dashboard keeps filters in the page address. The UX spec owns how columns are drawn. `board.show` returns them as `columns`, which the dashboard no longer draws; they have no effect on `board.rows`. |
| `board.rows` | list of `{id, title, collapsed?, sections: [{id, title, match}]}` | `[]` (the default rows below) | The rows of the board, each with sections that hold job cards (at most 12 rows of 8 sections). `match` is as for `board.columns`. A job goes in the first section, in row order and then section order, whose `match` holds; a section id used twice keeps its first. A job no section matches goes in a section `unplaced` (title "Other") of the last row. The Inbox and Outbox are not rows: the page adds them. Absent or empty, the rows are Incoming (sections FYI, Alerts and Reviews: status `todo` with type `fyi`, `alert` and `review`), In progress (Tickets: status `active` and type `ticket`; Tasks: status `active`), To do (To do: status `todo`, the jobs Incoming did not claim; Pending: status `waiting`) and Done / Parked (collapsed; Done: status `done`; Parked: status `parked`). `board.show` returns `rows: [{id, title, collapsed, sections: [{id, title, match, cards}]}]`. The UX spec owns how they are drawn. |
| `backup.warn_after_days` | integer ≥ 1 | 7 | The header and `doctor` warn when the last backup is older, or none exists. |
| `backup.keep` | integer ≥ 0 or `null` | 2 | How many backups `backup.create` keeps in its folder; older `plexus-backup-*` folders are deleted after a successful backup. `0` or `null` turns pruning off. |
| `storage.warn_size_gb` | number > 0 | 2 | Size report warning threshold for the data folder. |
| `review.decision_timeout_minutes` | integer ≥ 1 | 30 | An action awaiting a reviewer with no decision by then waits for the user instead. |
| `outbox.draft_ttl_hours` | integer ≥ 1 | 24 | `core:retention` discards a draft older than this (measured from `updated_at`) whose drafting session is not `starting`, `live` or `lost` (behaviour `actions.md`, "Draft clean-up"). |
| `sessions.start_timeout` | duration | `10m` | A session still `starting` after this is ended. |
| `sessions.lost_after` | duration | `24h` | A session `lost` for this long is ended; its running run becomes `abandoned`. Measured from `sessions.last_seen_at`, falling back to `started_at`. |
| `delivery.overdue_after` | duration | `15m` | An unacknowledged message older than this is overdue and shown to the user. |
| `delivery.renotice_after` | duration ≥ `1m`, `0` or `null` | `15m` | From 15 minutes after a message, `core:delivery` nudges a live recipient with one coalesced re-notice per box this often while mail stays unacknowledged (mailbox.md, Wake-ups). `0` or `null` turns re-notices off and restores the wake every 30 minutes. |
| `delivery.renotice_max` | integer ≥ 1 | 8 | The most re-notices that count toward any one message. |
| `git.author_name` | string | `Plexus` | Author and committer name of server commits. |
| `git.author_email` | string | `plexus@localhost` | Author and committer email. |
| `logs.max_file_mb` | integer ≥ 1 | 20 | A server log file is closed and a new one started at this size. |
| `schedules.<entry-id>` | `{enabled?, interval?, cron?, working_hours?}` | per entry (section 4) | Overrides one scheduler entry. `interval` and `cron` are exclusive; giving one replaces the entry's default of either kind. |
| `plugins.<plugin-id>` | object | from the plugin's schema | Plugin settings, validated by the plugin's config schema. Never secrets: a secret is named here and its value lives in the secret store. `config.set` writes one setting at a time with the key `plugins.<plugin-id>.<key>` (two or more segments after `plugins`) into the user or local layer, and validates the result against the plugin's schema; `plugins` alone is the enabled list in `plexus.yaml`, which `config.set` refuses. `plugins.integration-github.allow_default_branch_push` is a protected setting: an agent's config proposal that turns it on is protected-tier (documents.md, section 13). A failure is `invalid` with `details.errors: [{key, message}]` for the key being set or below it, so a `required` key that is still missing elsewhere does not stop an unrelated change. |
| `plugins.<integration-id>.backfill_hours` | number ≥ 0 | 0 | An integration that declares it in its config schema. Read by an integration's first poll, when it has no cursor: how many hours of history the poll fetches. The core resets it to 0 once a poll that ran with a value above 0 has finished, and when the plugin is disabled (the write is a `config.set` in the user layer: `config.changed` with actor `schedule:poll:<id>` or the disabling caller), so a later enable starts fresh. |

## 4. Scheduler entries

Entry ids: `core:<name>` for the core, `poll:<plugin-id>` for an integration's poll, `source:<package-id>/<name>` for an agent-run source. Packages and plugins declare their entries' default timing; the user overrides with `schedules.<entry-id>`.

| Entry | Default | Working hours | Does |
|---|---|---|---|
| `core:archive` | cron `10 3 * * *` | no | Moves done jobs past `jobs.archive_after_days` to `archive/<yyyy>/`. |
| `core:retention` | cron `30 3 * * *` | no | state.md, section 6. |
| `core:backup-check` | interval `6h` | no | Shows the backup warning when the last backup is older than `backup.warn_after_days`. |
| `core:size-report` | interval `6h` | no | Measures folder size by area; stores it in `meta.last_size_report`. |
| `core:sessions-reconcile` | interval `1m` | no | Calls each host plugin's `list`; a session missing from two consecutive results becomes `lost`; applies `sessions.lost_after`. |
| `core:worktree-sweep` | interval `15m` | no | Removes the worktrees of ended sessions whose branch is merged (behaviour `runs-sessions.md`, Worktree sweep). |
| `core:delivery` | interval `1m` | no | Wakes recipients of unacknowledged messages: 1, 5 and 15 minutes after the message, then one coalesced re-notice per box every `delivery.renotice_after` (every 30 minutes when that is `0` or `null`). |
| `core:timers` | interval `1m` | no | Applies `review.decision_timeout_minutes` and `sessions.start_timeout`. |
| `core:refs-refresh` | interval `30m` | yes | Refreshes `ref_cache` for refs of jobs not done. |
| `poll:<plugin-id>` | interval `15m` unless the plugin declares one | yes | Calls the integration's `poll`. Also run at once by `plugin.enable` and when a browser sign-in finishes, and cleared by `plugin.disable` (behaviour intake.md). |

Cron expressions have five fields (minute, hour, day of month, month, day of week) in `timezone`. Each field takes `*`, numbers, ranges `a-b`, steps `/n` and comma lists; months and days of week also take three-letter English names; day of week 0 and 7 are Sunday; when both day fields are restricted a day matching either fires. `@` macros are not accepted. The minimum interval is `1m`.

## 5. Environment variables

| Variable | Meaning |
|---|---|
| `PLEXUS_CONFIG_DIR` | Absolute path of the config folder. Overrides the platform default (section 6). |
| `PLEXUS_DATA` | Absolute path of the data folder. Overrides `location.json` (section 6). |
| `PLEXUS_TOKEN` | The session-bound credential a session passes to the CLI or MCP server; the session comes from the token. The host plugin sets it from the token `session.start` mints. For a hand-started session, the CLI and MCP server read the token from the session token cache (`<OS cache dir>/plexus/sessions/`, API `cli.md` section 2); setting `PLEXUS_TOKEN` there is an optional override. |
| `PLEXUS_CONFIG__<PATH>` | Overrides a settings key. `<PATH>` is the key's segments upper-cased and joined by `__`, for example `PLEXUS_CONFIG__SERVER__PORT=7421`. Only keys whose segments match `[a-z0-9_]+` can be overridden, so `plugins.<id>` keys (ids contain hyphens) cannot. A key whose value is a map keyed by ids (`plugins`, `schedules`) cannot be overridden as a whole either. The value is parsed as a YAML 1.2 scalar or flow collection. |
| `PLEXUS_SECRET_<NAME>` | A secret's value, with the environment-variable secret backend (section 7). |

No other `PLEXUS_` name is read as a setting. An override for a key that does not exist makes start-up fail.

## 6. Folder locations

**Config folder.** `PLEXUS_CONFIG_DIR` if set; otherwise `~/Library/Application Support/plexus` on macOS, `%APPDATA%\plexus` on Windows, and `$XDG_CONFIG_HOME/plexus` or `~/.config/plexus` on Linux.

**Data folder.** `PLEXUS_DATA` if set; otherwise the `data` value of `<config>/location.json` (`{"data": "/abs/path"}`), written by `plexus init` and `plexus restore` when the data folder is not the default; otherwise `~/plexus-data`.

The CLI, MCP server, tray app and server all resolve both folders this way. v1 supports one config folder and one data folder per OS user.

## 7. Secret store entries

| Entry | Service | Account |
|---|---|---|
| User credential | `plexus` | `user-token` |
| Integration secret `<name>` | `plexus` | `secret:<name>` |

Secret names match `^[a-z][a-z0-9_]{0,63}$`. An integration secret is read from the OS secret store; when the store has no value for it, or there is no OS store or it refuses, it is read from `PLEXUS_SECRET_<NAME upper-cased>` (the environment-variable backend). `secret.set` and `secret.delete` act on the OS store only. The user credential never uses the environment-variable backend. Secret values are never in either folder, so no config proposal can carry one.

**Browser sign-in.** A plugin whose manifest declares `x-oauth` can be signed in from the dashboard (`plugin.oauthStart`). The tokens are stored as the two secrets the declaration names. What is kept about the sign-in besides them (the user id, when the access token expires, the last refresh error) is in `plugin_state` under the key `core.oauth` for the plugin id (state.md). Setting or deleting the access-token secret by hand (`secret.set`, `secret.delete`) is a static token: it wins, the managed sign-in ends and the refresh token is deleted. A plugin setting that the declaration lists in `config_from_token` is filled from the sign-in's user id when no layer sets it.
