# Plexus data specification

This specification defines all persistent data of Plexus v1: the config folder and the data folder, every document format, the SQLite state database, ids, enums and their transitions, configuration, retention, versioning and migration, git commits and the validation rules `doctor` applies. It builds on the Plexus system design (the design document) and does not repeat it. Where the two differ, the design document wins and the difference is a defect in this specification.

## 1. Files of this specification

| File | Contents |
|---|---|
| `README.md` | Layout and zones, storage split, ids, refs, enums and transitions, concurrency, spec decisions, names introduced. |
| `documents.md` | Markdown and YAML formats: front matter, section grammar, limits, compaction, atomic writes, the agent workspace, config proposals. |
| `state.md` | The SQLite database: settings, tables, message kinds, write order, events catalogue, document–row relations, retention. |
| `config.md` | The config folder, every configuration key with its default, layers, environment variables, secret store entries. |
| `operations.md` | Format version and migrations, git commit policy, backup layout, doctor validation rules. |
| `schemas/*.schema.json` | JSON Schema (draft 2020-12) for each structured format this spec owns. `common.schema.json` holds shared definitions. The extension manifest and overlay schemas belong to the plugin spec (`plugin/schemas/`). |
| `sql/schema.sql` | DDL for `state.db` at format 2. |
| `examples/` | One valid example of every file kind, both `.gitignore` files, a worked migration and commit messages. |

Acceptance: every example validates against its schema and grammar; `sql/schema.sql` loads into an empty SQLite database without error.

## 2. Layout and zones

Plexus keeps its files in two folders, each its own git repository with no remote. They form three zones with different writers.

| Zone | Where | Agents | Changed by |
|---|---|---|---|
| 1. Config | The config folder | read only | The user (dashboard, tray or editor); agents only through a config proposal (documents.md, section 13) |
| 2. Server-owned | The data folder, except zone 3 | read only | The server, in response to commands; the user's editor |
| 3. Agent workspace | `jobs/<job-id>/notes/`, `jobs/<job-id>/runs/<run-id>/work/`, `jobs/<job-id>/runs/<run-id>/attachments/` | read and write, with ordinary file tools | Sessions of that job; the user |

The runtime permission files deny agents writes to the whole config folder and to every data folder path outside zone 3, and deny every spawned session reading `.plexus/agent.token` and the session token cache (the plugin spec gives the rules). Plugins write in neither folder.

### 2.1 Config folder

`T` = tracked in git, `I` = ignored by git.

```
<config>/                              config.md §6 gives the location
├── .gitignore                         T  examples/config-gitignore.txt
├── plexus.yaml                        T  config.md §2
├── location.json                      I  data folder pointer (config.md §6)
├── config/
│   ├── settings.yaml                  T  config.md §3
│   ├── local.yaml                     I  machine-only settings
│   └── profile.md                     T  profile prose
└── custom/                            T  user layer (documents.md §12)
    ├── CHANGES.md
    ├── skills/<name>/SKILL.md
    ├── fragments/<name>.md
    ├── overlays/<kind>s/<name>.md
    ├── job-types/<name>.yaml
    └── ui/tokens.css
```

### 2.2 Data folder

`S` = server-owned (zone 2), `W` = agent workspace (zone 3).

```
<data>/                                     default ~/plexus-data
├── .gitignore                         T S  examples/gitignore.txt
├── STATE.md                           T S  orchestrator handover prose
├── jobs/<job-id>/
│   ├── job.md                         T S  the card
│   ├── charter.md                     T S  optional
│   ├── history.md                     T S  compacted entries
│   ├── notes/                         T W  free text; notes/proposals/<name>/ holds a coordinator's config proposals
│   └── runs/<run-id>/
│       ├── brief.md                   T S
│       ├── report.md                  T S
│       ├── run.json                   T S
│       ├── work/                      T W  specs, plans, other deliverables; work/proposals/
│       └── attachments/               I W  transcripts, screenshots, large logs
├── archive/<yyyy>/<job-id>/           T S  closed jobs, same structure as jobs/<job-id>/
├── actions/<yyyy-mm>/<action-id>.md   T S  action snapshots
├── journal/<yyyy-mm-dd>.md            T S  daily log
└── .plexus/                           I S
    ├── state.db, state.db-wal, state.db-shm
    ├── agent.token                        owner-only
    ├── server.json                        pid, port, version, api, format_version, started
    ├── server.lock                        pid, host, started
    ├── start-login.mjs                    Windows login item launcher (API cli.md section 6.2)
    ├── logs/                              JSON-lines logs; logs/plugins/<plugin-id>.log
    ├── permissions/                       runtime permission files: <runtime>/<role>/, <runtime>/worker-yolo/ for a yolo run's worker, and <runtime>/poll/<hash>/ for a poll run with mcp_read (plugin spec)
    ├── cache/                             server caches
    ├── backups/                           pre-migration database snapshots
    └── packages/<package-id>/             installed extension packages
```

Rules:

- Nothing else may exist at the top level of either folder except `.git/`. `doctor` lists other entries as information.
- Agent scratch space is `<OS cache dir>/plexus/scratch/<job-id>/<run-id>/`, outside both folders.
- The session token cache is `<OS cache dir>/plexus/sessions/<key>.json`, one owner-only file per hand-started host session that has registered, written by the CLI and the MCP server. The API spec (`cli.md` section 2) gives the key, content and match rules. It is never backed up. Spawned sessions are denied reading it.
- Zone 3 files are free text with no structured fields, so the server never parses them and no revision conflict can arise. A session revises them freely. The server commits changes to tracked zone 3 files, and the user's hand edits anywhere, in a separate commit before its next commit and at start-up (operations.md, section 2).
- An archived job keeps its `notes/` and `work/` folders. They remain zone 3.

### 2.3 `.plexus/` files

| File | Format |
|---|---|
| `agent.token` | `pxa_` and 32 random bytes in base64url without padding (43 characters), then `\n`; the token formats are the API spec's (README section 2.2). Permissions 0600 (owner-only ACL on Windows). Spawned sessions are denied reading it. The denial applies to the agent's own file-read tools; the `plexus` CLI reads the file itself, as the same user, and that is how `session.register` gets the token. Used only by sessions the user starts by hand (they exchange it for a session-bound token with `session.register`) and by the user's own shell. Session tokens, reviewer tokens and the user token differ only in prefix (`pxa_`, `pxr_`, `pxu_`); session and reviewer tokens are never stored, only their SHA-256 (`sessions.token_sha256`); the user credential lives only in the OS secret store. |
| `server.json` | `schemas/server-files.schema.json#/$defs/serverJson`. Written after the server listens; deleted on clean shutdown. Holds no secret. |
| `server.lock` | `schemas/server-files.schema.json#/$defs/serverLock`. Created with exclusive create (`O_EXCL`) at start-up. A lock whose `pid` is not running on this `host` is stale and is replaced. |
| `logs/server-<yyyy-mm-dd>.log`, `logs/init-<ts>.log`, `logs/migrate-<ts>.log` | One JSON object per line: `{ts, level, msg, …}`; `level` is `debug`, `info`, `warn` or `error`. Known secret values are replaced with `[redacted]` before writing. Plugin logs, `logs/plugins/<plugin-id>.log`, follow the plugin spec. |

## 3. What is stored where

The rule from the design: a file in git if a person or agent reads it as text or its history is worth keeping; a SQLite row if code writes it and code reads it; ignored files for bulk.

| Data | Store | Authority |
|---|---|---|
| Card, charter, history | data git | the file |
| Notes, work files | data git | the file (zone 3) |
| Brief, report, run.json | data git | the file |
| Action snapshot | data git | the `actions` row; the snapshot is rendered |
| Journal, card Log, Sessions sections | data git | rendered from `events` and `sessions` |
| STATE.md | data git | the file |
| `plexus.yaml`, settings, profile, user layer | config git | the file |
| Sessions, leases, mailboxes, deliveries | SQLite | the row |
| Inbox items, cursors | SQLite | the row |
| Actions and their log | SQLite | the row |
| Config proposals | SQLite | the row; the proposed files are in the run's `work/proposals/`, or for a coordinator without a run in `notes/proposals/` |
| Events, schedules, reminders, ref cache, plugin state, worktrees, browser sessions | SQLite | the row |
| Attachments, logs, caches, packages, database snapshots | ignored files | the file |

`plugin_state` holds the server's own per-plugin records (for example the hashes of permission files it wrote). Plugins do not read or write it: a plugin's durable state travels in its poll `cursor` and in `SessionRef.data`, which the server stores, and its caches go in its own work folder (plugin spec).

## 4. Ids and names

| Id | Format | Generated | Unique within |
|---|---|---|---|
| Job id | slug: `^[a-z0-9]+(-[a-z0-9]+)*$`, 1–64 characters | Chosen by the creator. Default: the title lower-cased, each run of non-alphanumeric characters replaced by `-`, trimmed of `-`, cut to 40 characters at a `-` where possible; if taken, `-2`, `-3`, … appended. | `jobs/` and `archive/` together, for all time |
| Run id | `<n>` or `<series>-<n>`; `n` ≥ 1 without leading zeros; `series` a slug ending in a letter, ≤ 32 characters | `n` = 1 + the highest `n` already used in that job for that series (no series is its own series) | its job |
| Session, action, inbox item, event, message, reminder, proposal id | ULID, 26 characters, Crockford base32 upper case | Server id provider (monotonic within a millisecond) | its kind |
| Short form of a ULID | its last 8 characters (the random part) | at display time | — |
| Proposal folder name | slug | the proposing session | its run's `work/proposals/`, or `jobs/<job-id>/notes/proposals/` for a coordinator without a run |
| Plugin id | `host-<name>`, `runtime-<name>` or `integration-<name>`, slug | plugin author | installation |
| Host, runtime, integration name | the plugin id without its prefix (`orca`, `claude-code`, `github`) | derived | installation |
| Package id, skill name, job type name, reviewer name, fragment name | slug | author or user | its layer |
| Outlet | an integration name | derived | installation |
| Action name | `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$` (`pr.create`, `push`) | integration | its integration |
| Label | `^[a-z0-9][a-z0-9._-]*(:[a-z0-9][a-z0-9._/-]*)?$`, ≤ 64 characters; a project is `project:<name>` | user or agent | — |
| Scheduler entry id | `core:<name>`, `poll:<plugin-id>`, `source:<package-id>/<name>` | core, plugin or package | installation |
| Migration step id | `NNNN-<slug>` | core | — |
| Mailbox | `user`, `role:orchestrator`, `role:job_orchestrator:<job-id>`, `session:<session-id>` | derived | — |
| Role lease key | `orchestrator`, `job_orchestrator:<job-id>` | derived | — |
| Actor | `user`, `server`, `agent` (the agent file token, no session), `session:<id>`, `reviewer:<id>`, `plugin:<plugin-id>`, `schedule:<entry-id>` | set by the server from the caller | — |

- A job id never changes after creation. v1 has no rename.
- Commands accept a full ULID or its short form. A short form that matches more than one id of its kind fails with `invalid` and lists the matches in `details.matches`.

### 4.1 Refs

A ref is `{system, kind, id, role}` (`common.schema.json#/$defs/ref`).

| Field | Rule |
|---|---|
| `system` | An integration name. A ref to a system with no installed integration is kept and shown without title or link. |
| `kind` | A slug the integration defines (`pr`, `issue`, `message`). |
| `id` | The integration's canonical id, no whitespace, ≤ 512 characters (`example-org/app#412`). The core never parses it. |
| `role` | `primary` (the work item this job is; at most one per job), `tracked` (polled for changes), `related`. |

The **ref key** `<system>:<kind>:<id>` identifies a ref in `ref_cache` and event data. Split it at the first two colons only; `id` may contain colons.

## 5. Enums and transitions

### 5.1 Job status

Statuses `todo`, `active`, `waiting`, `parked`, `done`; outcome `completed`, `cancelled` or `dismissed`. Any status may move to any other, including to itself only when a field changes. Effects of a move:

| Move | Required input | Effect on front matter |
|---|---|---|
| to `waiting` | `waiting_on` (1–200 characters) | sets `waiting_on` |
| from `waiting` | — | removes `waiting_on` |
| to `done` | `outcome` | sets `outcome`, sets `closed` to now |
| from `done` | — | removes `outcome` and `closed`; an archived job moves back to `jobs/<job-id>/` |
| any | — | records `job.status`; `rank` changes when the move gives a position, or when the job changes column (it then takes the last rank) |

`core:archive` moves a `done` job whose `closed` is older than `jobs.archive_after_days` to `archive/<yyyy>/<job-id>/`, where `yyyy` is the year of `closed` in `timezone`. A job with a live session, an open action or a `proposed` config proposal is not archived until all have ended.

### 5.2 Other state machines

| Machine | States | Transitions (from → to) | Terminal |
|---|---|---|---|
| Run (`run.json.status`) | planned, running, done, partial, failed, abandoned | planned → running (worker session live); running → done \| partial \| failed (report written, from `result`); planned \| running → abandoned | done, partial, failed, abandoned |
| Session (`sessions.state`) | starting, live, ended, lost | starting → live \| ended; live → ended \| lost; lost → live \| ended | ended |
| Action (`actions.state`) | draft, submitted, sending, sent, failed, rejected, discarded | draft → draft (edit) \| submitted \| discarded; submitted → draft (edit) \| sending (approval, or auto) \| rejected \| discarded; rejected → draft (edit) \| discarded; sending → sent \| failed; failed → sending (retry) \| discarded (both user credential only) | sent, discarded |
| Config proposal (`proposals.state`) | proposed, applied, rejected | (none) → proposed \| applied (auto tier); proposed → applied \| rejected | applied, rejected |
| Inbox item | new, accepted, dismissed | state.md, section 2.2 | accepted |
| Reminder | open (`done_at` null), done | open → done | done |
| Scheduler exit | ok, failed, timeout, skipped | per run, with a `reason` | — |

Action rules that the data must show: every edit replaces `content` and `content_sha256`, sets `approval` to null and returns the action to `draft`; a failed action is retried or discarded, never edited; `awaiting` is `user` or `reviewer` exactly while the action is `submitted`; `sending` is entered only with an `approval` whose `content_sha256` equals the action's; each transition appends one `actions_log` row and one `action.state` event and rewrites the snapshot.

A message has no delivery state. It is acknowledged when its `seq` is at or below its mailbox's cursor (`acks.acked_seq`). Wake attempts are rows in `deliveries`; "overdue" is derived (state.md, section 2).

### 5.3 Rank

`rank` orders cards on the board. It is a string over the alphabet `0-9A-Za-z` (ASCII order), compared byte by byte, never empty and never ending in `0`. One order covers all jobs; a column shows its cards in rank order, ties broken by job id.

`between(a, b)` returns a key strictly between `a` and `b`; `a` null means the start, `b` null the end. With digit values 0–61 and `out` empty, for position `i = 0, 1, …`: let `da` be the digit of `a` at `i` (0 when `a` is null or shorter) and `db` the digit of `b` at `i` (62 when `b` is null). If `da = db`, append that digit and continue. If `db − da > 1`, append digit `⌊(da + db) / 2⌋` and stop. Otherwise append digit `da`, then set `b` to null and continue with the rest of `a`.

| Call | Result |
|---|---|
| `between(null, null)` | `V` |
| `between("V", null)` | `k` |
| `between(null, "V")` | `F` |
| `between("V", "W")` | `VV` |
| `between("a0V", "a0W")` | `a0VV` |

A new job gets `between(highest rank among jobs in jobs/, null)`. A move between neighbours `p` and `n` gets `between(p.rank, n.rank)`. Keys grow by about one character per five inserts at the same place. When a result would exceed 64 characters, the server **rebalances**: for the N jobs in `jobs/` in current order, with `L = 1 + ⌈log62(N + 1)⌉`, job `i` (0-based) gets the L-digit base-62 form of `⌊(i + 1) · 62^L / (N + 1)⌋`, with trailing `0` digits removed. This keeps order, gives keys of at most L characters (3 for up to 3,843 jobs), and runs as one command with one commit.

### 5.4 Report result and run status

| `report.result` | Run status |
|---|---|
| `done` | `done` |
| `partial` | `partial` |
| `failed` | `failed` |

## 6. Revisions and optimistic concurrency

| Object | Revision | Where |
|---|---|---|
| Document | first 16 hex characters of SHA-256 of the file bytes | computed on read (documents.md, section 7) |
| Row in `sessions`, `role_leases`, `intake_items`, `actions`, `reminders`, `proposals` | `rev` integer, 1 on insert, +1 per update | column |
| Whole store | `MAX(events.seq)` | sent over SSE as the revision number |

The API presents every revision as an opaque string `rev`; callers compare it only for equality. A write that carries an expected revision (`expect_rev`) fails with `conflict` if the current revision differs, and returns the current revision and value. The server applies writes one at a time, so a write without an expected revision applies to the current value and cannot lose a concurrent write. Zone 3 files carry no expected revision: they are written directly, not by commands.

## 7. Spec decisions

Choices made where the design is silent. Each can be changed without affecting the architecture.

| # | Decision | Reason |
|---|---|---|
| S1 | `config/local.yaml` and `location.json` are ignored by the config repository. | They hold one machine's paths and port; committing them would carry those into backups and history. |
| S2 | `plexus.yaml` holds folder identity and safety settings and is not layered; all other settings are in `config/settings.yaml`, layered with `local.yaml` and environment variables. | No variable or lower-tier proposal can loosen a send policy. |
| S3 | No per-file schema id; `format_version` covers both folders, every schema and `state.db` (`user_version`). | The design has one version. |
| S4 | Document revision is a truncated SHA-256 of the file; row revision is an integer. | Hand edits change a document without the server, so its revision must come from its content. |
| S5 | `content_sha256` hashes the JCS canonical JSON of integration, action, target and content. | The design binds approval to content and target; one hash does both. |
| S6 | The card Log is built incrementally and compacted to `history.md`; it does not re-read events. | Events are deleted by retention; the card and history must keep every entry. |
| S7 | Limits: Decisions 20 entries or 4,096 bytes; Log 10; other limits in documents.md, section 1.5. | Keeps cards small for agent reads. |
| S8 | Times in SQLite are integer milliseconds UTC; documents use offsets to the second. | Integer times sort and compare correctly; documents stay readable. |
| S9 | There is no runs table; `run.json` is the authority for run state. | The design lists no runs table and puts `run.json` in git. |
| S10 | Tables `meta`, `worktrees`, `browser_sessions`, `proposals`. | Backup age, the "delete only what Plexus created" rule, browser sign-in and config proposals need durable records. |
| S11 | Job type fields live under front matter `fields`, validated by the type's schema. | Job types come from packages, which are not plugins, so `ext.<plugin-id>` does not fit. |
| S12 | `packages` entries may be `{id, source, version}`; package code is installed in `.plexus/packages/`. | A restore must be able to reinstall packages. |
| S13 | Commits use a fixed author, `--no-verify` and no signing; failures do not fail the command. | The user's hooks or signing setup must not block data writes. |
| S14 | Short ULID form is the last 8 characters. | Fixed length; the random part differs between ids made in the same millisecond. |
| S15 | Data folder found via `PLEXUS_DATA`, then `location.json` in the config folder, then `~/plexus-data`. | Clients other than the server must find a non-default folder. |
| S16 | Job ids are immutable; no rename in v1. | Ids appear in paths, rows, events and commit history. |
| S17 | Config proposals add or replace files only; removing a config file is the user's own edit. | One operation keeps validation and the diff simple. |
| S18 | `custom/ui/tokens.css`, the only user-layer dashboard file, is in the protected proposal tier. | It changes what the user sees in the page where they approve actions. |

## 8. Names introduced

Names this specification adds that other specs will use. The design's own names are not listed.

| Name | Meaning | Where used |
|---|---|---|
| Config folder, `PLEXUS_CONFIG_DIR`, `<config>/location.json` | The config zone and its location | install, API, plugin |
| Zones: config, server-owned, agent workspace | Who writes which files | plugin (permission rules), behaviour |
| `jobs/<job-id>/runs/<run-id>/work/`, `work/proposals/<name>/`, `jobs/<job-id>/notes/proposals/<name>/` | Agent deliverables; proposed config files | behaviour, API, instruction text |
| Role values `orchestrator`, `job_orchestrator`, `worker`, `poll`, `reviewer` | Session role | sessions, leases, fragments, API |
| `closed` (job front matter) | When the job last moved to done | archive, board |
| `fields` (job front matter) | Job type extra fields | job types, API |
| `continues` (run.json) | The partial run a run continues from | behaviour, API |
| `placement` (run.json) with kinds `folder`, `worktree`, `new_worktree` | Where the run's session works | behaviour, host plugin |
| `discarded` (action state); `awaiting` (`user`, `reviewer`) | Action record | API, behaviour, UX |
| `rejection`, `chat_approval`, `reviewer`, `drafted_by`, `log`, `attempts` (snapshot and row fields) | Action record fields | API, UX |
| `approval.via` values `dashboard`, `tray`, `chat`, `review`, `auto`; `approval.by` values `user`, `reviewer`, `policy` | Approval record | API, behaviour, UX |
| Message kinds `chat`, `request`, `question`, `answer`, `notice`, `worker_done` | Mailbox kinds | API, behaviour, UX |
| Mailbox names `user`, `role:orchestrator`, `role:job_orchestrator:<job-id>`, `session:<id>` | Mailbox addressing | API, behaviour |
| `sessions.token_sha256`, `sessions.done_at` | Session-bound token hash; when the session reported done | API, behaviour |
| Proposal states `proposed`, `applied`, `rejected`; tiers `protected`, `custom`; `proposals.custom` (`ask`, `auto`) | Config proposals | API, behaviour, UX |
| Actor strings (section 4) | Who caused a change | events, commits, API |
| Event types (state.md, section 4) | Events catalogue; the only list of event types | API (SSE), behaviour, UX |
| Intake event types `seen`, `changed`, `left_set`, `returned`, `accepted`, `dismissed`, `restored` | Inbox item history | behaviour |
| Scheduler entry ids `core:archive`, `core:retention`, `core:backup-check`, `core:size-report`, `core:sessions-reconcile`, `core:worktree-sweep`, `core:delivery`, `core:timers`, `core:refs-refresh`, `poll:<plugin-id>`, `source:<package-id>/<name>` | Scheduler entries | behaviour, API, plugin |
| Settings keys (config.md, section 3), `retention.*` keys | Configuration; the only key list | API, behaviour, UX |
| `PLEXUS_DATA`, `PLEXUS_CONFIG_DIR`, `PLEXUS_CONFIG__<PATH>`, `PLEXUS_SECRET_<NAME>` | Environment variables | install, API, plugin |
| Secret store accounts `user-token`, `secret:<name>` | Secret store layout | install, plugin |
| Tables `meta`, `worktrees`, `browser_sessions`, `proposals`; columns as in `sql/schema.sql` | State database | behaviour, API |
| `.plexus/backups/`, `.plexus/packages/` | Ignored folders | behaviour, plugin |
| Backup folder layout and `manifest.json` | operations.md, section 3.1 | behaviour |
| Doctor rules under the behaviour spec's check ids | operations.md, section 4 | behaviour, UX |
| Commit trailers `Plexus-Command`, `Plexus-Schedule`, `Plexus-Actor`, `Plexus-Events` | Commit messages | behaviour |
| Ref key `<system>:<kind>:<id>` | ref_cache key, event data | API, plugin |
| Card kind `card_kind` (job type) | Default card renderer lookup | plugin, UX |
