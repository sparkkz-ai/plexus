# Commands: jobs

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `board.show` | `plexus board` | read: agent, reviewer, user | yes | `label`?: Label<br>`project`?: JobId<br>`type`?: string<br>`text`?: string<br>`include_done`?: boolean | {rev, columns, rows, done_count, needs_you, backup, storage, contributions} |
| `job.list` | `plexus job list` | read: agent, reviewer, user | yes | `status`?: Status[]<br>`label`?: Label<br>`type`?: string<br>`ref`?: string<br>`archived`?: boolean<br>`limit`?: Limit<br>`cursor`?: Cursor<br>`project`?: JobId | page of JobSummary |
| `job.show` | `plexus job show <id>` | read: agent, reviewer, user | yes | `id`: JobId<br>`note`?: string | Job |
| `job.create` | `plexus job create` | local: agent, user | keyed | `id`: JobId<br>`title`: string<br>`type`?: string<br>`status`?: Status<br>`waiting_on`?: string<br>`labels`?: Label[]<br>`refs`?: Ref[]<br>`project`?: JobId<br>`fields`?: object<br>`card`?: string<br>`summary`?: Markdown | Job |
| `job.setFields` | `plexus job set-fields <id>` | local: agent, user | yes | `id`: JobId<br>`title`?: string<br>`type`?: string<br>`labels`?: Label[]<br>`add_labels`?: Label[]<br>`remove_labels`?: Label[]<br>`refs`?: Ref[]<br>`add_refs`?: Ref[]<br>`remove_refs`?: string[]<br>`project`?: JobId or null<br>`fields`?: object<br>`expect_rev`?: Rev or null | JobSummary |
| `job.move` | `plexus job move <id> <status>` | local: agent, user | yes | `id`: JobId<br>`status`?: Status<br>`outcome`?: Outcome<br>`waiting_on`?: string<br>`before`?: JobId<br>`after`?: JobId<br>`add_labels`?: Label[]<br>`remove_labels`?: Label[]<br>`expect_rev`?: Rev or null<br>`type`?: string | JobSummary |
| `job.setSection` | `plexus job set-section <id> <section>` | local: agent, user | no | `id`: JobId<br>`section`: string<br>`text`: Markdown<br>`mode`?: replace \| append<br>`expect_rev`?: Rev or null | {id, section, rev} |
| `job.log` | `plexus job log <id>` | local: agent, user | no | `id`: JobId<br>`text`: string | Event |
| `job.decide` | `plexus job decide <id>` | local: agent, user | no | `id`: JobId<br>`text`: string | Event |
| `job.addFile` | `plexus job add-file <id> <path>` | local: agent, user | yes | `id`: JobId<br>`path`: string<br>`label`?: string | {id, files} |
| `job.removeFile` | `plexus job remove-file <id> <path>` | local: agent, user | no | `id`: JobId<br>`path`: string | {id, files} |
| `job.setCharter` | `plexus job set-charter <id>` | local: agent, user | yes | `id`: JobId<br>`text`: Markdown<br>`expect_rev`?: Rev or null | {id, rev} |
| `ref.parse` | `plexus ref parse` | read: agent, reviewer, user | yes | `text`: string | {refs} |
| `ref.get` | `plexus ref get` | read: agent, reviewer, user | yes | `refs`: Ref[]<br>`refresh`?: boolean | {items} |
| `reminder.add` | `plexus reminder add` | local: agent, user | no | `at`: Timestamp<br>`text`: string<br>`job`?: JobId | Reminder |
| `reminder.list` | `plexus reminder list` | read: agent, reviewer, user | yes | `job`?: JobId<br>`include_done`?: boolean<br>`limit`?: Limit<br>`cursor`?: Cursor | page of Reminder |
| `reminder.done` | `plexus reminder done <id>` | local: agent, user | yes | `id`: IdIn | Reminder |
| `jobType.list` | `plexus job-type list` | read: agent, reviewer, user | yes | — | {types} |
| `file.open` | — | user: user | no | `path`: string<br>`folder`?: data \| config | {path} |
| `project.refresh` | `plexus project refresh <job>` | local: agent, user | yes | `job`: JobId<br>`ask`?: boolean | {job, refreshed, watch, refs, request} |

## board.show

The board and what needs the user: columns and rows (sections of the board settings) with card models in order, needs-you items, backup and storage status, and dashboard contributions. Agent and reviewer credentials get no done cards and no rows unless include_done is true.

Status columns are todo, active, waiting, parked, done, in that order. Work columns come from config and list cards whose fields match their rules. Cards in a column are in rank order. Archived jobs are not shown. Needs-you items are derived from state on each call: approval (submitted actions with awaiting user), question (messages in the user box after its acknowledged position), failed_delivery, failed_send (failed actions), backup (no backup, or older than backup.warn_after_days), storage (above storage.warn_size_gb), plugin (failed or disabled after crashes), schedule (a scheduler entry whose last 3 runs failed or timed out), proposal (config proposals in state proposed). An item clears when the state that produced it changes. The filter args apply to columns only. For the agent and reviewer credentials the done column lists no cards and `rows` is omitted, unless `include_done` is true (then the done column lists its cards; `rows` is still omitted); `done_count` always gives the number of done jobs. The user credential (dashboard, tray, CLI as the user) always gets done cards and `rows`. The board has no inbox or reminder column: the dashboard builds those cards from inbox.list and reminder.list. Accepting an inbox item into a status other than todo is inbox.accept followed by job.move.

Example:

```json
{ "input": { "label": "project:build" }, "output": { "rev": 812, "columns": [ { "id": "waiting", "title": "Waiting", "kind": "status", "cards": [ { "kind": "job:task", "id": "job:node22", "title": "Upgrade the build to Node 22", "tile": "Waiting on the CI runner image", "status": "waiting", "labels": [ "project:build" ], "refs": [], "pending": false, "attention": null, "rank": "a0V", "rev": "3f9a1c0b7d2e4a61", "ext": {}, "outcome": null, "waiting_on": "CI runner image", "updated": "2027-03-03T10:40:00+00:00" } ] } ], "done_count": 0, "needs_you": [ { "kind": "approval", "id": "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D", "text": "github pr.create: Open the PR for the Node 22 upgrade", "command": "outbox.approve" } ], "backup": { "last": null, "warn": true, "dir": null }, "storage": { "total": 442000000, "warn": false }, "contributions": [] } }
```

## job.list

List jobs.

Order: status column order, then rank.

Example:

```json
{ "input": { "status": [ "active" ] }, "output": { "items": [ { "id": "node22", "type": "task", "status": "active", "title": "Upgrade the build to Node 22", "labels": [ "project:build" ], "refs": [], "rank": "a0V", "created": "2027-03-02T09:14:00+00:00", "updated": "2027-03-03T10:41:05+00:00", "pending": 0, "archived": false, "rev": "c2b7e91f04a6d538" } ], "next_cursor": null } }
```

## job.show

One job: front matter, sections, charter, note names, runs and sessions; optionally one note's text.

For a job of type project, `in_flight` holds its open jobs, the watched tickets of its last refresh and the text of its In flight section (behaviour `jobs.md`, In flight).

Errors:

- `not_found`: The job, live or archived, does not exist, or note names no file in notes/.

Example:

```json
{ "input": { "id": "node22" }, "output": { "id": "node22", "type": "task", "status": "waiting", "title": "Upgrade the build to Node 22", "labels": [ "project:build" ], "refs": [], "waiting_on": "CI runner image from example-team", "rank": "a0V", "created": "2027-03-02T09:14:00+00:00", "updated": "2027-03-03T10:41:05+00:00", "pending": 0, "archived": false, "rev": "3f9a1c0e5b7d2a64", "fields": {}, "ext": {}, "sections": { "Card": "Waiting on the CI runner image", "Summary": "…", "Where I am": "…", "Next steps": "…", "Decisions": "…", "Sessions": "…", "Log": "…" }, "charter": null, "notes": [ "ci-images.md" ], "runs": [], "sessions": [], "note": null } }
```

## job.create

Create a job and its card from the job type template.

Default status todo. A job created waiting needs waiting_on, as in job.move. The rank places the job last in its column. Keyed on id: a repeat call with the same id fails with conflict and changes nothing.

Errors:

- `conflict`: A live or archived job has this id.
- `invalid`: The type is not in the job type registry, or fields fail its schema.
- `invalid`: status is done (create cannot finish a job).
- `invalid`: status is waiting and waiting_on is missing, or waiting_on is given and status is not waiting.
- `invalid`: project is not an open job of type project, or the job's type is project or review.

Example:

```json
{ "input": { "id": "node22", "title": "Upgrade the build to Node 22", "labels": [ "project:build" ] }, "output": "(Job, rev 1)" }
```

## job.setFields

Change a job's title, type, labels, refs, project or type fields.

Labels change here or with job.move. Status and order change only with job.move.

Errors:

- `not_found`: The job does not exist.
- `conflict`: expect_rev is given and differs from the current rev; details.current_rev holds it.
- `usage`: labels is given together with add_labels or remove_labels, or refs together with add_refs or remove_refs.
- `invalid`: fields fail the job type schema, or type is not a known job type.
- `invalid`: More than one ref has role primary.
- `invalid`: project is not an open job of type project, or the job's type is (or becomes) project or review.

Example:

```json
{ "input": { "id": "node22", "add_refs": [ { "system": "github", "kind": "pr", "id": "example-org/app#412", "role": "primary" } ] }, "output": "(JobSummary, rev 15)" }
```

## job.move

Move a job: change its status, its place in a column, or both, and optionally its labels, in one change.

Any status may move to any other. Leaving waiting clears waiting_on; leaving done clears outcome and closed. Without before or after, a job that changes column takes the last rank in it. The server computes a rank string that sorts between the neighbours; callers never send rank strings. Moving an archived job out of done restores it to jobs/ (event job.restored).

Errors:

- `not_found`: The job, or the before or after job, does not exist.
- `conflict`: expect_rev is given and differs from the current rev; details.current_rev holds it.
- `usage`: Both before and after are given, or no change is given.
- `invalid`: status is done and outcome is missing, or outcome is given and the resulting status is not done.
- `invalid`: The resulting status is waiting, the job was not waiting, and waiting_on is missing, or waiting_on is given and the resulting status is not waiting.
- `invalid`: The before or after job is not in the resulting status column.

Example:

```json
{ "input": { "id": "node22", "status": "waiting", "waiting_on": "CI runner image from example-team", "before": "docs-move" }, "output": { "id": "node22", "type": "task", "status": "waiting", "title": "Upgrade the build to Node 22", "labels": [ "project:build" ], "refs": [], "waiting_on": "CI runner image from example-team", "rank": "a0G", "created": "2027-03-02T09:14:00+00:00", "updated": "2027-03-03T10:41:05+00:00", "pending": 0, "archived": false, "rev": "8c41d27a90e3b5f1" } }
```

## job.setSection

Replace or append to one editable card section.

replace is idempotent; append is not. The dashboard must send expect_rev. Status and Next change one line of the Summary and keep the rest; the tile shows them.

Errors:

- `not_found`: The job does not exist.
- `conflict`: expect_rev is given and differs from the current rev; details.current_rev holds it.
- `invalid`: The section is Decisions, Sessions, Log or Files (generated or command-only), or not a section of the job type.
- `invalid`: The text breaks the section limit the data spec sets (e.g. Card is one line).
- `invalid`: The text contains a line starting with "## ".
- `invalid`: The section is Status or Next and the text has a newline.

Example:

```json
{ "input": { "id": "node22", "section": "Where I am", "text": "Waiting for the runner image; the build passes locally." }, "output": { "id": "node22", "section": "Where I am", "rev": "a7e20c4b19f3d856" } }
```

## job.log

Append an entry to the job's Log. The server adds the time.

The entry is an event of type job.log; the Log section shows the last 10, and older ones move to history.md.

Errors:

- `not_found`: The job does not exist.
- `invalid`: text contains a newline.

Example:

```json
{ "input": { "id": "node22", "text": "Opened PR 413" }, "output": "(Event type job.log)" }
```

## job.decide

Append a decision to the job's Decisions. The server adds the date.

Errors:

- `not_found`: The job does not exist.
- `invalid`: text starts with a date (YYYY-MM-DD); the server adds it.

Example:

```json
{ "input": { "id": "node22", "text": "Pin the runner image by digest, not tag." }, "output": "(Event type job.decision)" }
```

## job.addFile

Register a file as belonging to the job, so the dashboard lists it under Files with View and Edit.

Stored as a line `- <label>: <path>` of the card's Files section; the path is relative to the job folder when the file is inside it, else starts with /. Registering the same file again changes its label. The job's job.md, its runs' reports and briefs and its notes are listed without being registered.

Errors:

- `not_found`: The job does not exist, or the file does not exist.
- `invalid`: The path leaves the data folder, is under .plexus/, .git/ or a run's attachments/, is not a regular file, or the job already has 50 registered files.

Example:

```json
{ "input": { "id": "node22", "path": "runs/1/work/plan.md", "label": "Migration plan" }, "output": { "id": "node22", "files": [ { "label": "Migration plan", "path": "runs/1/work/plan.md" } ] } }
```

## job.removeFile

Stop listing a registered file under the job's Files. The file itself is not touched.

Only registered files can be removed; the listed job.md, reports, briefs and notes are found, not stored.

Errors:

- `not_found`: The job does not exist, or the path is not a registered file of the job.

Example:

```json
{ "input": { "id": "node22", "path": "runs/1/work/plan.md" }, "output": { "id": "node22", "files": [] } }
```

## job.setCharter

Replace the job orchestrator charter (charter.md).

expect_rev here is the charter's own rev; the first write needs none.

Errors:

- `not_found`: The job does not exist.
- `conflict`: expect_rev is given and differs from the current rev; details.current_rev holds it.

Example:

```json
{ "input": { "id": "node22", "text": "## Standing instructions\n…" }, "output": { "id": "node22", "rev": "5d0b8e3f2a6c4917" } }
```

## ref.parse

Find refs in text, using every enabled integration's refs.parse.

Returned refs have role related. A plugin that fails or times out is skipped and named in the server log.

Example:

```json
{ "input": { "text": "See https://github.com/example-org/app/pull/412" }, "output": { "refs": [ { "system": "github", "kind": "pr", "id": "example-org/app#412", "role": "related" } ] } }
```

## ref.get

Title, state, url and integration extras of refs, from ref_cache or the integration.

One item per input ref, in input order. A ref whose integration fails has error set and the cached values, if any. A row seeded by inbox.accept (fetched_at 0) is fetched again, and keeps the seeded url when the integration gives none. `detail` is the integration's own object, or null: for a GitHub pull request that is open or draft it holds `checks`, `head_sha` and `mergeable` (plugin spec `integration.md` section 5, refs); rows cached before an upgrade have null until the next refresh.

Example:

```json
{ "input": { "refs": [ { "system": "github", "kind": "pr", "id": "example-org/app#412", "role": "primary" } ] }, "output": { "items": [ { "ref": { "system": "github", "kind": "pr", "id": "example-org/app#412", "role": "primary" }, "title": "Node 22", "state": "open", "url": "https://github.com/example-org/app/pull/412", "parent": null, "attention": null, "detail": { "checks": "passing", "head_sha": "3f9c2a1e5b7d", "mergeable": "clean" }, "fetched": "2027-03-03T10:40:00+00:00", "error": null } ] } }
```

## reminder.add

Add a dated reminder, optionally linked to a job.

Errors:

- `not_found`: The job does not exist.

Example:

```json
{ "input": { "at": "2027-03-10T09:00:00+00:00", "text": "Check the runner image", "job": "node22" }, "output": { "id": "01JQB2G7M3N4P5Q6R7S8T9V0W1", "at": "2027-03-10T09:00:00+00:00", "text": "Check the runner image", "job": "node22", "done_at": null } }
```

## reminder.list

List reminders, earliest first.

Example:

```json
{ "input": {}, "output": { "items": [], "next_cursor": null } }
```

## reminder.done

Mark a reminder done.

Errors:

- `not_found`: The reminder does not exist.

Example:

```json
{ "input": { "id": "S8T9V0W1" }, "output": "(Reminder with done_at set)" }
```

## jobType.list

Job types from the layer resolver, with their field schemas and sections.

Example:

```json
{ "input": {}, "output": { "types": [ { "name": "task", "layer": "core", "fields_schema": {}, "sections": [ "Card", "Summary", "Where I am", "Next steps", "Decisions", "Sessions", "Log" ] } ] } }
```

## file.open

Open a tracked file of the data or config folder with the operating system's default program.

Used by the dashboard popup's file link. The server runs the OS opener (open on macOS, rundll32 url.dll,FileProtocolHandler on Windows, xdg-open elsewhere) with the absolute path as one argument, never through a shell. Files under .plexus/ (for example plugin logs) and the ignored attachments/ folders are not opened; the dashboard shows their path to copy.

Errors:

- `not_found`: The file does not exist.
- `invalid`: The path leaves the folder, is under .plexus/, .git/ or a run's attachments/, or is not a regular file.

Example:

```json
{ "input": { "path": "jobs/node22/job.md" }, "output": { "path": "/home/dev/plexus-data/jobs/node22/job.md" } }
```

## project.refresh

Refresh a project: run its tracker watch, refresh its refs, and ask its live orchestrator to refresh the In flight items.

Runs the project's `fields.watch` through the integration's `refs.watch` (plugin spec `integration.md`) and replaces the project's `watch_cache` rows with the result; a failed call leaves them. Fetches the project job's own refs again (`ref.get {refresh: true}`). Then, when the caller is the user, `ask` is not false and a live session holds the lease `job_orchestrator:<project>`, sends that role box a `request` with subject `job:<project>`, as the card's Ask orchestrator… does (ux `board.md` 3.2.1). With no live orchestrator only the first two steps run. A failure of one step does not stop the others. It polls nothing and writes no inbox items.

Errors:

- `not_found`: The job does not exist.
- `invalid`: The job is not of type project.

Example:

```json
{ "input": { "job": "build" }, "output": { "job": "build", "refreshed": "2027-03-02T09:00:00+13:00", "watch": { "status": "ok", "count": 14, "complete": true, "error": null }, "refs": 1, "request": "01JQ8X2K7M3N4P5Q6R7S8T9V0W" } }
```

