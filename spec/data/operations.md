# Data spec: versions, migrations, git, backup and validation

## 1. Format version and migrations

### 1.1 The version

- `plexus.yaml` `format_version` is an integer that covers every document kind in both folders, every schema in `schemas/` and `state.db` (`PRAGMA user_version`). v1 ships format 1; format 2 adds `ref_cache.detail` (step `0002-ref-cache-detail`); format 3 adds the table `watch_cache` (step `0003-watch-cache`).
- The core ships one schema set per format version. Readers accept only the current version.
- A change that a reader of the current version would reject needs a new format version and a migration step. Adding an optional field that the current schema already allows under `ext` does not.
- Plugins version their own `ext.<plugin-id>` data and the state they keep in cursors and session refs; the core never migrates them.

### 1.2 Start-up check

After taking the server lock, the server compares the config folder's `format_version` F with its own C, and F with `user_version` U of `state.db`.

| Case | Action |
|---|---|
| F = C = U | Continue. |
| F > C | Refuse to start: "data is format F; this Plexus supports C; upgrade Plexus". Exit code from the API spec. |
| F < C | Run the pending steps (section 1.4), then continue. |
| F ≠ U | Refuse to start; `doctor` reports it (check `format_version`). This means `state.db` was restored from a different version. |
| No `plexus.yaml` | Refuse; the folders are not initialised. |

A refusal fails start-up with error code `invalid` (CLI exit 5) and `details: {format_version: F, server_format_version: C, user_version: U}`.

Migration runs only at server start. There is no separate migrate command.

### 1.3 Step format

A step is an ES module in the core's `migrations/` folder named `<id>.mjs`, default-exporting:

| Field | Type | Rule |
|---|---|---|
| `id` | string `NNNN-slug` | Four digits, unique, ascending with `to`. |
| `from` | integer | The format version it upgrades. |
| `to` | integer | `from + 1`. |
| `describe` | string | One line shown in the migration log and commit. |
| `apply(ctx)` | async function → `{changes}` | Idempotent. With `ctx.dryRun` true it must not write. |

`ctx` gives:

| Member | Purpose |
|---|---|
| `dryRun` | boolean |
| `docs`, `config` | File access for the data folder and the config folder. Each has the members below, with paths relative to its folder. |
| `….list(glob)` | Paths, sorted. Ignored paths are excluded. |
| `….read(path)` | `{raw, frontMatter, preamble, sections}` parsed with the current parser, no schema check. |
| `….write(path, doc)` | Atomic write of `raw`, or of the serialised parts. |
| `….move(from, to)`, `….remove(path)` | Atomic file moves and deletes inside the folder. |
| `db` | The `node:sqlite` database, inside a transaction the runner opens and commits. |
| `log(line)` | Appends to the migration log. |

Each change is `{target, op, detail}`: `target` is `file:<path>`, `config:<path>` or `table:<name>`; `op` is `create`, `update`, `delete`, `move` or `ddl`.

`0001-initial` is the step that creates format-1 folders: it writes `plexus.yaml` and both `.gitignore` files, creates the empty folders, and runs `sql/schema.sql`. `plexus init` runs it; it has `from: 0`.

### 1.4 Running pending steps

1. Snapshot the database with `VACUUM INTO '.plexus/backups/state-<format F>-<UTC yyyymmddThhmmssZ>.db'`.
2. In each repository, commit any uncommitted tracked changes: `plexus: before migrate to format <C>`. If there are none, make an empty commit with that message (`--allow-empty`), so the revert point always exists.
3. For each step in `from` order: run `apply({dryRun: true})` and write its changes to `.plexus/logs/migrate-<ts>.log`; run `apply({dryRun: false})` with the database transaction; set `format_version` to `to`, append `id` to `migrations`, and set `user_version` to `to` inside the same transaction; then commit `plexus: migrate <id> (format <from> → <to>)` in each repository the step changed, with the step's changes listed in the body.
4. If a step throws, roll back its database transaction, leave `plexus.yaml` unchanged, write the error to the log and refuse to start. Documents the step already wrote stay written; re-running the step is safe because steps are idempotent.

Rollback is `git revert` of the migration commits in each repository plus copying the snapshot from step 1 back to `.plexus/state.db` while the server is stopped.

### 1.5 Worked example

`examples/migrations/0002-report-context-pct.mjs` is a hypothetical step from format 1 to 2. It changes report front matter from `context.used: "40%"` to `context.used_pct: 40` and adds a column to `messages`. `examples/migrations/0002-dry-run.txt` shows its migration log, the commits around it, and the log of a second run that finds nothing to do.

Test for every step: copy the previous format's fixture folders; run the step; compare with the golden folders; run it again; compare again; both must match.

## 2. Git commit policy

The server commits in two repositories: the data folder and the config folder. Each command commits only in the repositories it wrote.

| When | Repository | What is staged | Subject |
|---|---|---|---|
| End of a command that wrote tracked files | each it wrote | Exactly the paths the command wrote, moved or deleted | `plexus: <job-id>: <command> <detail>`, or `plexus: <command> <detail>` without a job |
| End of a scheduler run that wrote tracked files | data | The paths it wrote | `plexus: schedule <entry-id>: <detail>` |
| Before any of the above, and at server start-up | each with outside writes | Every tracked file changed without a server write (`git add -A` minus ignored): sessions' zone 3 files and the user's hand edits | `plexus: outside changes (<n> files)`; at start-up after a crash, `plexus: recover uncommitted changes` |
| Start-up repairs (R3 `.gitignore` lines, R6 rendering and snapshot rewrites) | each it wrote | The paths the repair wrote | `plexus: startup <repair>`, with `<repair>` one of `gitignore`, `render`, `snapshots` |
| Before and after migrations | both | Section 1.4 | Section 1.4 |
| `plexus init` | both | Everything created | `plexus: init` |

The commit of outside writes comes first and separately, so a command's commit holds only the command's own changes. The server tells its own writes from outside writes by the revision (file hash) it recorded when it last wrote each path.

Message format:

- Subject at most 72 characters; `<detail>` is cut with `…` to fit.
- Body: one line per rendered event of the command (the journal text), at most 20 lines, then `… and <n> more`. An outside-changes commit lists the paths instead, at most 20, then `… and <n> more`.
- Trailers, in this order: `Plexus-Command: <command>` or `Plexus-Schedule: <entry-id>`; `Plexus-Actor: <actor>`; `Plexus-Events: <first seq>-<last seq>` when events were recorded. A start-up outside-changes or recover commit has no `Plexus-Command` or `Plexus-Schedule` trailer; its actor is `server`.
- `examples/commit-messages.txt` shows five messages; the fourth (`config.applyProposal`) is in the config repository, the others in the data repository.

Rules:

- The server runs git with `-c user.name=<git.author_name> -c user.email=<git.author_email> -c commit.gpgsign=false` and `commit --no-verify`, so the user's global hooks and signing settings cannot block it.
- The server never pushes, fetches or adds remotes.
- A failed commit does not fail the command; the data is already written. The server logs the error, records `git.commit_failed`, and the next commit includes the paths.
- With `git_commits: false`, the server makes no commits at all, including migration commits. `doctor` reports this as information.
- The server writes both `.gitignore` files at init and restores any missing line at start-up (`examples/gitignore.txt`, `examples/config-gitignore.txt`). If a repository's `.gitignore` is a symbolic link, start-up replaces it with a regular file holding only the required lines, without reading the link's target, and logs a warning naming the path.

## 3. Backup, restore and history compaction: data layout

### 3.1 Backup folder

A backup (`backup.create`, a user-effect command done from the dashboard or tray) creates `<dir>/plexus-backup-<UTC yyyymmddThhmmssZ>/` containing:

| File | Content |
|---|---|
| `data.bundle` | `git bundle create data.bundle --all` of the data repository |
| `config.bundle` | `git bundle create config.bundle --all` of the config repository |
| `state.db` | `VACUUM INTO` copy of the database |
| `attachments/` | Every ignored `runs/*/attachments/` folder at its data-folder-relative path; absent when attachments are excluded |
| `config/local.yaml` | Copied from the config folder, so a restore on the same machine keeps the port and paths |
| `manifest.json` | `schemas/server-files.schema.json#/$defs/backupManifest`; `files` maps each file's relative path to its SHA-256 |

Outside writes in both repositories are committed before the bundles are made. On success, `meta.last_backup_at` and `meta.last_backup_dir` (the `dir` argument, not the folder created in it) are set. Older `plexus-backup-*` folders in `dir` that hold a `manifest.json` are then deleted, keeping the newest `backup.keep` (default 2); other entries are never touched (behaviour `storage.md`, Backup).

### 3.2 Restore

`plexus restore <dir>` is a client command the user runs while no server is running. It requires an empty or absent target data folder and config folder. It verifies every hash in `manifest.json`, clones both bundles, copies `state.db`, attachments and `local.yaml`, and writes `location.json` in the config folder when the data folder is not the default. It does not copy `.plexus/agent.token`; the server generates a new agent token on first start when the file is missing. The user credential stays in the OS secret store; `plexus init` creates it if missing.

### 3.3 Size report

Areas and how they are measured, recorded in `meta.last_size_report` as `{at, bytes: {git, attachments, database, logs, other}, total}`:

| Area | Measured as |
|---|---|
| `git` | size of `.git/` in the data folder |
| `attachments` | sum of every `runs/*/attachments/` |
| `database` | `state.db`, `state.db-wal`, `state.db-shm`, `.plexus/backups/` |
| `logs` | `.plexus/logs/` |
| `other` | everything else in the data folder |

The config folder is small and is not measured.

### 3.4 History compaction

`compact --history` (a user-effect command, done from the dashboard) rewrites the data repository only. It requires a backup newer than 24 hours. The user chooses paths (default: none). A preview lists the paths and the size each frees, with a confirmation hash. On confirmation it rewrites history to drop those paths, expires reflogs, and runs `git gc --prune=now`. It never runs from the scheduler.

## 4. Validation rules used by doctor

`doctor` runs in the CLI, works while the server is stopped, writes nothing, and prints a fix command for each finding. Its check ids are the behaviour spec's (`behaviour/doctor.md`); the rules below are the data rules inside those checks. The server applies the `schema` rules on every write it makes. Severity: **error** (data the server cannot use or a safety rule broken), **warn** (works, but needs attention), **info**.

| Check | Severity | Rule | Fix printed |
|---|---|---|---|
| `config` | error | `plexus.yaml` exists, parses and validates. | `Edit <config>/plexus.yaml: <key>` |
| `config` | error | `send_policy` names only enabled integrations and their declared actions. | `Edit <config>/plexus.yaml: send_policy.<outlet>` |
| `review_config` | error | Every `review` mode has a reviewer, and every named reviewer is a key of `reviewers`. | `Edit <config>/plexus.yaml: send_policy.<outlet>.reviewer` |
| `agent_mcp` | error | Every `agent_mcp` read grant has a write list or an `allow` (config.md, section 2); otherwise it is not applied. | `Edit <config>/plexus.yaml: agent_mcp.<role>.<server>.deny or agent_mcp.<role>.<server>.allow` |
| `agent_mcp` | warn | With the server running: every granted server is known to the runtime plugin (for Claude Code, in `~/.claude.json` or an enabled plugin). | `Edit <config>/plexus.yaml: agent_mcp.<role>.<server>` |
| `agent_mcp` | info | Each `access: write` grant ("`<role>` may call every tool of `<server>` without approval") and each read grant without `allow` ("tools `<server>` adds after its write list is written are allowed"). | — |
| `config` | error | Effective settings validate, and each `plugins.<id>` value validates against its plugin schema. Output lists each value's layer. | `Edit <layer file>: <key>` |
| `config` | info | `git_commits` is false. | — |
| `config` | warn | Keys under `plugins.` for a plugin that is neither in an installed package nor in an enabled first-party package. | `Edit <layer file>: <key>` |
| `format_version` | error | `format_version` equals the CLI's. | `Upgrade Plexus`, or `plexus restart` to migrate |
| `format_version` | error | `migrations` lists every step up to `format_version`, in order. | none (report a bug) |
| `format_version` | error | `user_version` equals `format_version`. | `Restore the matching database snapshot from .plexus/backups/` |
| `store` | error | `state.db` opens, `PRAGMA integrity_check` is `ok`, journal mode is WAL. | `plexus restore <latest backup>` |
| `store` | error | Both folders are git repositories; each `.gitignore` holds every required line; no ignored-by-rule path is tracked. | `plexus restart` (start-up restores the lines) |
| `store` | warn | No file in either folder is a symbolic link that leaves its folder. | `Remove <path>` |
| `store` | warn | No `run.json` is `running` while its session is `ended` or absent; no lease names an ended session. | `plexus restart` (start-up repairs them) |
| `store` | warn | Every `new_worktree` placement has a `worktrees` row; every row not removed has an existing path. | `Review <path>` |
| `secrets` | error | `.plexus/agent.token` exists with owner-only permissions (0600 on POSIX; owner-only ACL on Windows). | `plexus restart` (start-up creates it) |
| `secrets` | error | The user credential exists in the secret store. | `plexus init` (safe to re-run) |
| `schema` | error | Every `job.md` front matter validates against `job.schema.json`, its `fields` against its type, and its `type` resolves to a known job type. | `Edit <path>: <pointer>`, or install the package |
| `schema` | error | Every job folder name is a valid job id, and no id exists in both `jobs/` and `archive/`. | `Rename or merge <path>` |
| `schema` | error | Every charter, report, brief, run.json and action snapshot validates against its schema and section rules. | `Edit <path>: <pointer>` |
| `schema` | error | Every action snapshot matches its `actions` and `actions_log` rows. | `plexus restart` (start-up re-renders it) |
| `schema` | error | Size limits on zone 2 documents (documents.md, section 1.5) hold. | `Edit <path>` |
| `schema` | warn | No file under `notes/` or `work/` is binary or above 256 KiB. | `Move <path> to attachments/` |
| `schema` | warn | No document has sections its kind does not define. | `Rename or remove section <name> in <path>` |
| `schema` | warn | Every `proposed` proposal's folder exists and its files still have their recorded hashes. | `Reject proposal <name>` in the dashboard |
| `overlays` | warn | Every overlay's `base.sha256` equals its target's current hash; otherwise "target changed since overlay base". A heading an overlay names that no longer exists in the target is reported. Protected-section rules are the plugin spec's (`layers.md`). | `Review <overlay path>` |
| `delivery` | warn | No message is overdue (unacknowledged and older than `delivery.overdue_after`). Counts per mailbox. | `Open the dashboard header` |
| `backup` | warn | The last backup is newer than `backup.warn_after_days`. | `Back up from the dashboard (Settings, Backup)` |
| `size` | warn | Data folder size is below `storage.warn_size_gb`. | `Lower retention, or compact history from the dashboard` |
| `size` | warn | Every `history.md` and journal day is below 1 MiB. | none required |
| `git_uncommitted` | info | Tracked changes are uncommitted while the server is stopped. | `plexus start` (start-up commits them) |

Each finding is reported as `{check, severity, message, fix}`, as the registry's `Finding` (`fix` is a string or null). The file path or key goes in `message`. The exit code of `doctor --check` belongs to the API spec.
