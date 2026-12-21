# Data spec: document formats

Every Markdown and YAML document kind: its front matter, its section grammar, its limits and how it is compacted; the agent workspace; config proposals. Schemas are in `schemas/`; examples are in `examples/`. Folder placement and zones are in README.md, section 2.

## 1. Common rules

### 1.1 Encoding

| Rule | Value |
|---|---|
| Encoding | UTF-8. A leading byte-order mark is removed on read and never written. |
| Line endings | The server writes LF. On read, CRLF and CR are converted to LF before parsing. |
| Final newline | The server writes exactly one `\n` at the end of a file. |
| Tabs | Kept as they are. |
| Times in documents | ISO 8601 with offset, to the second (`2027-03-03T10:41:05+00:00`). The server writes the offset of `timezone` (config.md). |
| Dates in rendered lines | `YYYY-MM-DD` and `HH:MM` in the `timezone` setting. |

### 1.2 Front matter

- A document has front matter when its first line is exactly `---`. The block ends at the next line that is exactly `---`. Text between is YAML 1.2, parsed with the `yaml` package in its default (core) schema.
- The YAML must be a mapping. Duplicate keys are invalid.
- A document kind that requires front matter is invalid without it. A kind with optional front matter (brief) treats a missing block as `{}`.
- The server serialises front matter with these settings: block style for the top-level mapping; flow style (`{a: 1}`, `[a, b]`) for a mapping or list whose serialised form fits in 100 characters, block style otherwise; keys in the order the schema lists them, then `ext` last; strings unquoted unless YAML requires quotes. Round-tripping an unchanged document through parse and serialise must yield identical bytes when it was last written by the server.
- No document carries an `id` field. The file or folder name is the id.
- Unknown keys under `ext.<plugin-id>` are kept byte-for-byte in meaning (re-serialised, values unchanged) when the plugin is not installed. Unknown keys elsewhere make the document invalid.

### 1.3 Section grammar

The body after front matter is parsed into a preamble and sections. One line-based parser is used for every document kind and for overlays.

1. A line is a **heading line** when it matches `^## +(\S.*?)\s*$` and is outside a fenced code block. The captured text is the section **name**. A trailing sequence of `#` characters preceded by a space is removed from the name (CommonMark closing sequence).
2. A **fence** opens on a line matching `^ {0,3}(`{3,}|~{3,})` and closes on a later line of at least as many of the same character with nothing else but spaces. An unclosed fence runs to the end of the file. Heading lines inside fences are body text.
3. `#` (H1) lines and `###` or deeper headings are never section boundaries.
4. The **preamble** is all text before the first heading line. The **body** of a section is the text after its heading line up to the next heading line or the end of the file.
5. Names are compared exactly (case and spacing). Two sections with the same name make the document invalid.
6. A body is normalised by removing leading and trailing blank lines. An empty section has an empty body.
7. The server writes a section as `## <name>\n\n<body>\n\n`, or `## <name>\n\n` when empty. The last section's trailing blank line is dropped so the file ends with one `\n`.
8. When the server changes one section, it rewrites only that section's bytes. The preamble, other sections and their order stay as they are. A missing known section is inserted at its canonical position: after the nearest preceding known section that exists, or first if none precedes it.
9. Sections with names the document kind does not define are kept in place. `doctor` reports them as a warning (check `schema`).

### 1.4 Entry-list sections

Some sections hold a list of entries. An **entry** starts with a line beginning `- ` at column 0. Following lines that start with two spaces, or are blank and followed by an indented line, belong to the same entry. Any other line ends the list; text after the list is invalid in an entry-list section.

| Entry kind | First-line pattern | Written by |
|---|---|---|
| Decision | `- YYYY-MM-DD <text>` | the server, from `job.decide`; the date is added by code |
| Log | `- YYYY-MM-DD HH:MM <text>` | the server, from events (state.md, section 4) |
| Session | `- <role> <short id> <state> …` | the server, from the session registry |
| Journal | `- HH:MM <subject>: <text>` | the server, from events |
| Change | `- YYYY-MM-DD <kind>:<name> — <reason>` | the server, when it writes a file under `custom/` (section 12) |

Entries are in chronological order, oldest first, except the Sessions section (section 3.4).

### 1.5 Size limits

A write that would exceed a limit fails with error `invalid` and changes nothing, except where the table says the section is compacted.

| Item | Limit | On excess |
|---|---|---|
| `job.md` whole file | 64 KiB | invalid |
| Card section | one line, 160 characters | invalid |
| Summary | 2,000 characters | invalid |
| Where I am, Next steps | 4,000 characters each | invalid |
| Job type replace section | its `limit`, default 4,000 | invalid |
| Decisions | 20 entries or 4,096 bytes | compacted (section 4) |
| Log | 10 entries | compacted |
| Job type append section | its `keep`, default 20 entries | compacted |
| One decision text (`job.decide`), excluding the date prefix the server adds | 1,000 characters, one line | invalid |
| One log text (`job.log`) | 300 characters, one line | invalid |
| `title` | 120 characters | invalid |
| charter Instructions / Current state | 8,000 / 4,000 characters | invalid |
| `brief.md` | 64 KiB | invalid |
| `report.md` | 128 KiB | invalid |
| A file under `notes/` or `work/` (zone 3) | 256 KiB; text only (valid UTF-8, no NUL) | not enforced, since sessions write these directly; `doctor` warns, and the file belongs in `attachments/` |
| `STATE.md` | 32 KiB | invalid |
| `config/profile.md` | 16 KiB | invalid |
| `history.md`, journal day | no limit; `doctor` warns above 1 MiB | — |

Characters are Unicode code points after normalisation (section 1.3, rule 6).

## 2. Kinds at a glance

| Kind | Path | Front matter | Schema | Sections | Writer |
|---|---|---|---|---|---|
| Job card | `jobs/<job-id>/job.md` | required | job | fixed + type | server |
| Charter | `jobs/<job-id>/charter.md` | required | charter | fixed | server |
| History | `jobs/<job-id>/history.md` | none | — | Decisions, Log, type append sections | server |
| Note | `jobs/<job-id>/notes/<name>` | none | — | free | sessions of the job, the user |
| Work file | `…/runs/<run-id>/work/<path>` | none | — | free | sessions of the job, the user |
| Proposal folder | `…/runs/<run-id>/work/proposals/<name>/`, or `jobs/<job-id>/notes/proposals/<name>/` for a coordinator without a run | — | — | mirrors the config folder (section 13) | the proposing session |
| Brief | `…/runs/<run-id>/brief.md` | optional | brief | Goal + free | server |
| Report | `…/runs/<run-id>/report.md` | required | report | fixed six | server |
| Run record | `…/runs/<run-id>/run.json` | JSON file | run | — | server |
| Action snapshot | `actions/<yyyy-mm>/<action-id>.md` | required | action-snapshot | none; body is content | server |
| Journal day | `journal/<yyyy-mm-dd>.md` | none | — | entry list | server |
| Handover | `STATE.md` | none | — | free | server |
| Folder config | `<config>/plexus.yaml` | YAML file | plexus-yaml | — | server (user credential, applied proposal) or the user |
| Settings | `<config>/config/settings.yaml`, `config/local.yaml` | YAML file | settings | — | server (user credential, applied proposal) or the user |
| Profile | `<config>/config/profile.md` | none | — | free | server (applied proposal) or the user |
| Overlay | `<config>/custom/overlays/<kind>s/<name>.md` | required | plugin spec `overlay` | sections | server (applied proposal) or the user |
| Fragment | `<config>/custom/fragments/<name>.md` | required | fragment | free | server (applied proposal) or the user |
| Skill | `<config>/custom/skills/<name>/SKILL.md` | harness format | — | free | server (applied proposal) or the user |
| Job type | `<config>/custom/job-types/<name>.yaml` | YAML file | job-type | — | server (applied proposal) or the user |
| Change list | `<config>/custom/CHANGES.md` | none | — | entry list | server |

"Writer: server" means agents change the document only through commands. The user may edit any file in an editor; section 7 says how the server treats that. The extension manifest (`plexus-extension.yaml` in a package) and its schema belong to the plugin spec.

### 2.1 Job types the core ships

The core layer provides the job type `task` built in, with no extra sections, and the types `ticket`, `fyi`, `alert`, `review` and `project` as job type files (`job-types/<name>.yaml`) listed in the core manifest's `job_types` (instructions `README.md`). `ticket` and `fyi` add no sections; `alert` adds the append section `Investigation`; `review` adds the replace section `Report`; `project` adds the replace sections `Plan` and `In flight` and the field `watch`. A job type of the same name in a package or in the user layer shadows the core's. `jobs.default_type` stays `task`.

## 3. Job card (`job.md`)

### 3.1 Front matter

Schema `schemas/job.schema.json`. Field rules beyond the schema:

| Field | Rule |
|---|---|
| `type` | Must name a job type the layer resolver knows. An unknown type is a `doctor` error (check `schema`); the card still loads with core sections only. |
| `status`, `outcome`, `closed`, `waiting_on` | Section 5 of README.md gives the transitions. |
| `refs` | At most one `role: primary`. No two refs with the same `system`, `kind` and `id`. |
| `labels` | Kept sorted by byte order, without duplicates. |
| `project` | Optional: the id of a job of type `project` that exists, is live and is not done when the key is set. Not allowed on a job of type `project` or `review`. Set by `job.create` and `job.setFields`; `job.setFields {project: null}` removes it. When the project is later done or archived, its tasks keep the key. The key replaces the `project:<name>` label convention; existing `project:` labels are plain labels. |
| `rank` | See README.md, section 5.3. |
| `fields` | Present only when the job type declares `fields`; validated by that schema. |

### 3.2 Sections

Canonical order and modes:

| # | Name | Mode | Content |
|---|---|---|---|
| 1 | Card | replace | Optional one line shown on the tile only when the Summary has no `Status:` line; Summary `Status` and `Next` are the current-state record. |
| 2 | Summary | replace | What the job is and its scope. It may hold the lines `Status: <text>` and `Next: <text>` (the first line of each, one line each); the tile shows them (3.5). |
| 3 | Where I am | replace | Current state in prose. |
| 4 | Next steps | replace | Free Markdown, usually a list. |
| 4a | Files | command-only, optional | Files the job registers (3.6). Present only once a file is registered; written only by `job.addFile` and `job.removeFile`. |
| 5… | job type sections | replace or append | In the type's order. |
| n-2 | Decisions | append | Decision entries. |
| n-1 | Sessions | generated | Rendered from the session registry. |
| n | Log | generated (append) | Rendered from events. |

- **replace:** the command supplies the whole body.
- **append:** the command supplies one entry; the server adds the date prefix and appends it, then compacts.
- **generated:** no command writes it. The server re-renders it when its source changes. A hand edit to a generated section is overwritten at the next render.

### 3.3 Log rendering

When an event with `card_log: yes` (state.md, section 4) is recorded for a job, the server appends one line to that job's Log: `- <date> <HH:MM> <text>`, where text comes from the event type's template. Then it compacts the Log. The Log is therefore built up incrementally and does not depend on events surviving retention.

### 3.4 Sessions rendering

The Sessions section lists sessions whose `job` is this job: every session in state `starting`, `live` or `lost`, newest first, then the five most recently ended, newest first. One line each:

```
- <role> <short id> <state>[ run <run-id>], <host> "<name>", <since or range>
```

`<since or range>` is `since YYYY-MM-DD HH:MM` for open sessions and `YYYY-MM-DD HH:MM–HH:MM` (or with both dates when they differ) for ended ones. The charter's Sessions section uses the same format, restricted to role `job_orchestrator`.

### 3.5 Status and Next lines

The Summary may hold the lines `Status: ...` and `Next: ...`: the first line that starts with each, one line. The card model (API `CardModel`) then has the optional `status_line` and `next_line`, each at most 200 characters and present only when the Summary has the line. `job.setSection` accepts the section names `Status` and `Next`: the text replaces that one line of the Summary (with empty text, removes it) and the rest of the Summary is kept; the text must be one line.

### 3.6 Files

The optional section `Files` follows Next steps. Each line is `- <label>: <path>`; the path is relative to the job folder, or, with a leading `/`, relative to the data folder. Only the commands `job.addFile {id, path, label?}` and `job.removeFile {id, path}` change it (both `local`, agent and user); `job.setSection` refuses `Files`. The path must name a regular file inside the data folder, not under `.plexus/`, `.git/` or a run's `attachments/`; a job has at most 50 registered files. Registering the same file again changes its label. The job's `job.md`, its runs' briefs and reports and its notes are listed by the dashboard without being registered.

## 4. Compaction

Compaction moves the oldest entries of an append or Log section from the card to `history.md`. It runs inside the command that appended, before the write, so the card never exceeds its limit on disk through a server write. A card that a hand edit took over a limit is compacted at its next append.

Algorithm for one section S of job J:

1. Parse S's entries, oldest first.
2. While the count exceeds the keep limit, or (Decisions only) the section body exceeds 4,096 bytes and more than one entry remains: remove the oldest entry and add it to the list M.
3. If M is empty, stop.
4. Append M, in order, to section S of `jobs/J/history.md`, creating the file with preamble `# History: J` and the section if absent. In history.md, sections are ordered Decisions, Log, then type sections in type order.
5. Write history.md, then job.md (both atomic, section 6), in one command; the commit includes both.

history.md is append-only. Nothing is removed from it except by history compaction (operations.md, section 3.4).

Worked example. The Log of `node22` holds 10 entries; event `job.status` is recorded. The server appends line 11, finds 11 > 10, moves the oldest line (`- 2027-02-19 16:02 created: Upgrade the build to Node 22`) to the end of `## Log` in history.md, and writes both files. The card again holds 10 entries.

## 5. Charter (`charter.md`)

Front matter: `schemas/charter.schema.json`. Sections, in order:

| Name | Mode | Limit |
|---|---|---|
| Instructions | replace | 8,000 characters |
| Current state | replace | 4,000 characters |
| Sessions | generated | — |

A charter exists only while the job has, or has had, a job orchestrator. Creating a job orchestrator role lease for a job creates the charter if absent.

## 6. Runs: brief, report, run.json

A run folder is `jobs/<job-id>/runs/<run-id>/`. It holds the server-owned `brief.md`, `run.json` and `report.md` (once reported), and the agent workspace folders `work/` and the ignored `attachments/` (section 8). The report is written with `run.report`, never directly.

### 6.1 Brief

- Front matter optional (`schemas/brief.schema.json`). The preamble may hold one `# ` title line.
- Required section: `Goal`. Other sections are free; the instruction-text spec recommends Context, Constraints, Output, Definition of done.
- The brief is written when the run is created and is immutable once the run's status leaves `planned`. A change after that fails with `conflict`.

### 6.2 Report

- Front matter required (`schemas/report.schema.json`).
- Required sections, in this order: Result, What was done, Evidence, Open questions, Proposed outward actions, Context. Each must be non-empty; "None." is valid content. Extra sections may follow Context; an interactive run's report may add `For the card` there (the job orchestrator applies it to the card).
- The first word of the Result body, lower-cased and stripped of a trailing `:` or `.`, must equal front matter `result`. A mismatch is invalid.
- Writing the report sets the run's status to the value of `result` (README.md, section 5.4).
- A report may be replaced while the run is `running`. After the run is terminal, a replacement fails with `conflict`.

### 6.3 run.json

- Schema `schemas/run.schema.json`. Written only by the server, as JSON with two-space indentation and keys in schema order.
- `run.json` is the only record of a run's state. There is no runs table.
- `mode` is `standard`, `interactive` or `yolo`. `run.create` writes it, `standard` when no mode is given. A `run.json` without `mode` is read as `standard`.
- `placement` is the placement object, or `null`. It is `null` only while the status is `planned`; `session.start` sets it.
- `placement.kind`: `folder` (an existing folder, not a worktree), `worktree` (an existing worktree), `new_worktree` (created by Plexus for this run; also recorded in the `worktrees` table).

## 7. Writes, revisions and hand edits

- **Atomic write.** Write to `.<basename>.plexus-tmp-<8 random hex>` in the same folder, `fsync` the file, `rename` over the target, then `fsync` the folder (skipped on Windows). Temporary files older than one hour are deleted at start-up.
- **Document revision.** A document's revision is the first 16 hex characters of the SHA-256 of its bytes on disk. Read commands return it as `rev`.
- **Conflict.** A command that carries an expected revision (`expect_rev`) fails with `conflict` and `details.current_rev` (api/README.md section 4.2) when the file's current revision differs. The client reloads the document to get its current content. Section commands may omit it; they apply to the current file, because the server serialises all writes.
- **Hand edits.** The server reads a document from disk at the start of every command that uses it, and keeps an in-memory cache keyed by path, size and modification time. A file changed by an editor is therefore picked up at its next use, and its revision changes with its bytes. If the edited file fails its schema or grammar, commands that need to write it fail with `invalid` naming the file and the rule, and the board shows the card as invalid; reads still return the raw text. The server records event `doc.external_edit` the first time it sees a changed revision of a zone 2 or config file it did not write.
- **Commits of outside writes.** Before its next commit, and at start-up, the server commits every tracked file in either repository that changed without a server write: the user's hand edits and the sessions' zone 3 files. This is a separate commit from the command's own (operations.md, section 2).

## 8. History, agent workspace, STATE.md

- **history.md:** no front matter; preamble `# History: <job-id>`; sections Decisions, Log and the job type's append sections, each an entry list.
- **STATE.md:** free Markdown, no front matter, 32 KiB. Written with `state.set`. The server never derives board state from it.

The agent workspace (zone 3) has three folders per job. Sessions of the job write them directly with ordinary file tools and may revise them at any time. The server never parses their content: it reads a file only to return it (`job.show {note}`) and to commit it.

| Folder | Tracked | Holds | Names |
|---|---|---|---|
| `jobs/<job-id>/notes/` | yes | Notes about the job that outlive one run; on a `project` job, `background.md` is the background every worker on the project reads (behaviour `roles.md`); `proposals/` holds a coordinator's config proposals (section 13). | Files matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`; no subfolders, except `proposals/`. |
| `jobs/<job-id>/runs/<run-id>/work/` | yes | The run's deliverables: specs, plans, drafts, proposed config files (`proposals/`, section 13). | Relative paths of segments matching the same pattern; subfolders allowed. |
| `jobs/<job-id>/runs/<run-id>/attachments/` | no | Transcripts, screenshots, large or binary files. | Any. |

Notes and work files must be text (valid UTF-8, no NUL) and at most 256 KiB each; `doctor` warns about any that are not. A session creates `work/` and `attachments/` when it first writes there.

## 9. Action snapshot

Path `actions/<yyyy-mm>/<action-id>.md`, where `yyyy-mm` is the action's creation month in UTC and `action-id` is the full ULID. The snapshot never moves.

- Front matter: `schemas/action-snapshot.schema.json`. It mirrors the `actions` row and its `actions_log` rows at the moment of writing.
- Body: if `content` is a JSON string, the body is that string verbatim. Otherwise the body is a fenced block: a line ```` ```json ````, the content as JSON with two-space indentation and keys sorted, and a closing ```` ``` ````.
- The server rewrites the snapshot after every state change of the action and commits it with the command. `actions/` is zone 2: agents never write it.
- `content_sha256` is the lowercase hex SHA-256 of the UTF-8 bytes of the RFC 8785 (JCS) canonical JSON of `{"integration", "action", "target", "content"}`. It binds the content and the target together. `examples/actions/2027-03/01JQ9C4RXT5N7Q2M8W0B3D6F9H.md` shows a value computed by this rule.

## 10. Journal

Path `journal/<yyyy-mm-dd>.md`, the date in `timezone`. Preamble `# <yyyy-mm-dd>`; then one entry list, no sections. For each event with `journal: yes`, the renderer appends `- <HH:MM> <subject>: <text>`, where subject is the event's job id or `plexus` when it has none. The journal is append-only. Rendering after a crash: section 3 of state.md.

## 11. Configuration and profile files

`plexus.yaml`, `config/settings.yaml` and `config/local.yaml` are plain YAML files (no front matter delimiters) in the config folder. Their keys are in config.md. `config/profile.md` is free Markdown included in role instructions. The user's lasting preferences about how they work go in `config/profile.md`, changed by the user or by a config proposal; decisions about one job go in that card's Decisions section.

## 12. User layer files (`custom/` in the config folder)

| Path | Format |
|---|---|
| `custom/skills/<name>/SKILL.md` | The harness's skill format; `<name>` is a slug. |
| `custom/fragments/<name>.md` | Front matter `schemas/fragment.schema.json`; body free. |
| `custom/overlays/<kind>s/<name>.md` | The plugin spec's overlay format (`plugin/schemas/overlay.schema.json`, `plugin/layers.md`), which also owns resolution, drift and protected sections. |
| `custom/job-types/<name>.yaml` | `schemas/job-type.schema.json`; `name` equals the file name. |
| `custom/ui/tokens.css` | Colour token overrides for the dashboard (plugin `dashboard.md`, section 2). The user layer has no other `ui/` file: it has no manifest, so it cannot declare a `cardRenderer`. |
| `custom/CHANGES.md` | Preamble `# Changes`; one Change entry per change (section 1.4). |

Every file the server adds or changes under `custom/` adds one Change entry with the reason it was given: the proposal's reason for an applied proposal (section 13), or the command's reason for a user-credential command. A command without a reason fails with `usage`.

## 13. Config proposals

An agent changes the config folder only by proposing a change. The user approves it, or for the custom tier the policy may.

**Folder.** A session with a run writes the proposed files into `jobs/<job-id>/runs/<run-id>/work/proposals/<name>/`. A coordinator without a run (a job orchestrator) writes them into `jobs/<job-id>/notes/proposals/<name>/`, and the `proposals` row has no run. The orchestrator has no job, so it proposes through one: it uses that job's `notes/proposals/` and names the job in `config.propose`. `<name>` is a slug unique in that run, or in that job's notes. Inside, each file sits at the path it would have in the config folder, for example `work/proposals/review-tone/custom/fragments/review-tone.md`. Each file adds a config file or replaces it whole. A proposal cannot remove a file (README.md, S17).

**Allowed paths** inside a proposal folder: `plexus.yaml`, `config/settings.yaml`, `config/profile.md`, and files under `custom/skills/`, `custom/fragments/`, `custom/overlays/` and `custom/job-types/`, and `custom/ui/tokens.css`. Any other path, a symbolic link, or an empty folder makes the proposal invalid.

**Proposing.** The session calls `config.propose` with the folder name and a one-line reason (1–300 characters). The server validates the whole proposal and refuses it with `invalid`, naming the file and rule, unless:

1. every file is at an allowed path and is text of at most 256 KiB;
2. each YAML file validates against its schema, and the effective settings it would produce validate (config.md, section 1); a `plexus.yaml` also passes the `agent_mcp` rules (config.md, section 2);
3. each overlay, fragment, skill and job type passes the layer resolver's checks, and no protected section is added, changed or removed (plugin `layers.md`, rules L1–L6);
4. no file is identical to the current config file at that path.

On success the server inserts a `proposals` row with state `proposed`, the tier, and for each file its path, the SHA-256 of the proposed content and the SHA-256 of the current config file (null for a new file).

**Tiers.**

| Tier | A proposal is in it when it contains | Approval |
|---|---|---|
| `protected` | `plexus.yaml` (send policy and approval modes, reviewers, plugins, packages, proposal approval, MCP access for agent roles (`agent_mcp`), retention), `custom/ui/tokens.css`, or a `config/settings.yaml` that turns on a protected setting (below) | Always the user, with the user credential (`config.applyProposal`). No setting changes this. |
| `custom` | only `config/settings.yaml`, `config/profile.md`, and skills, fragments, overlays and job types | `proposals.custom`: `ask` (default) as for protected; `auto` applies at once. |

**Protected settings.** One `config/settings.yaml` key is protected: `plugins.integration-github.allow_default_branch_push`. A proposal whose `config/settings.yaml` sets it to `true`, where the current file does not, is tier `protected`, so `proposals.custom: auto` does not apply it. Setting it to `false`, or leaving it as it is, does not change the tier. The user sets it with `config.set` or by editing the file.

Agent permission rules come only from enabled packages, the core and `agent_mcp`, so they change only with `plugins`, `packages` or `agent_mcp`, which are in `plexus.yaml`. Secret values are never in a file, so a proposal cannot carry one.

**Applying.** `config.applyProposal` (user credential), or the server itself in `auto`, checks that each proposed file still has its recorded hash and each target config file still has its recorded base hash; a difference fails with `conflict` and the agent proposes again. Then the server copies the files into the config folder, adds one `custom/CHANGES.md` entry per file under `custom/`, commits the config repository (operations.md, section 2), and sets the row to `applied` with its `decision` and the commit id. In `auto` the row goes straight to `applied` with `decision.by: policy`; the user reviews the commit afterwards.

**Rejecting.** `config.rejectProposal` (user credential) sets the row to `rejected` with an optional note. The server sends a `notice` to the proposing session's mailbox with `data: {proposal, state, note}`; it also sends one on `applied`.

The proposal folder stays in the run's workspace after the decision, as the record of what was proposed. The dashboard and tray show a proposal as the diff between each proposed file and its current config file.
