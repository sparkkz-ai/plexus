# Write zones and commits

Plexus keeps its files in two folders, each its own git repository. They form three zones (data specification, README section 2). This file states who may write each zone, how the server notices writes it did not make, and how it commits them.

## Zones

| Zone | Paths | Agents | Server | User |
|---|---|---|---|---|
| 1. Config | The config folder: `plexus.yaml`, `config/` (`local.yaml` ignored), `custom/`, `location.json` (ignored) | Read only. Changes only through `config.propose` (proposals.md). | Writes for user-credential commands, applied proposals, migrations | Edits freely |
| 2. Server-owned | The data folder except zone 3: cards, charters, `history.md`, briefs, reports, `run.json`, `STATE.md`, `actions/`, `journal/`, `.plexus/` | Read only. Changes only through commands (`run.report` for `report.md`, `job.setSection` for card sections, and so on). | Writes for commands | Edits freely |
| 3. Agent workspace | `jobs/<job-id>/notes/`, `jobs/<job-id>/runs/<run-id>/work/`, `jobs/<job-id>/runs/<run-id>/attachments/` (ignored) | Read and write with ordinary file tools | Reads only to return or commit a file | Edits freely |

Rules:

1. The runtime permission files must deny agent writes to the whole config folder and to every data folder path outside zone 3. The plugin specification gives the rules (`runtime.md` section 4).
2. Zone 3 files are free text. The server never parses them, so they carry no revision and no write to them can conflict.
3. The server never writes zone 3, except that it creates the `notes/` folder with the job.
4. An archived job keeps its zone 3 folders; they remain zone 3.

## Outside writes

An **outside write** is a change to a tracked file that the server did not make: a session's zone 3 file, or the user's hand edit anywhere. The server records the revision (first 16 hex characters of the SHA-256) of every tracked file it writes. A tracked file whose current revision differs from the recorded one has an outside write.

| When | Action |
|---|---|
| Before each server commit, in each repository | Commit every tracked file with an outside write, as its own commit `plexus: outside changes (<n> files)`, listing the paths. Then make the command's own commit. |
| At start-up, in each repository | The same, as part of recovery (server.md, R2). After a crash the message is `plexus: recover uncommitted changes`. |
| A zone 2 or config file the server reads | If its revision changed, record `doc.external_edit {path, rev}` once for that revision. |

A command's commit therefore holds only that command's paths. With `git_commits: false` the server makes no commits; outside writes stay uncommitted.

A hand edit that makes a zone 2 or config file fail its schema does not stop the server. Reads return the raw text; commands that must write the file are refused `invalid`, naming the file and rule; doctor reports `schema` or `config`.

## Server writes

Every command writes in this order (data `state.md` section 3):

1. Validate the input and every document it will write.
2. Write documents atomically: temporary file `.<basename>.plexus-tmp-<8 hex>` in the same folder, fsync, rename, fsync the folder.
3. One SQLite transaction: rows and events.
4. Render (card Log and Sessions, charter Sessions, journal, action snapshots) and set `rendered = 1`.
5. Commit: outside writes first, then the command's own paths, in each repository the command wrote.

If step 3 fails, the server restores every file written in step 2 to its previous content and returns the error. Steps 4 and 5 never fail the command; a failed commit records `git.commit_failed` and the next commit includes the paths.

## Acceptance scenarios

ZN-01. Given a worker that writes `runs/3/work/plan.md`, when the next command commits, then the data repository has one `plexus: outside changes (1 files)` commit holding `plan.md`, followed by the command's own commit without it.
ZN-02. Given the user edits `jobs/node22/job.md` in an editor, then `job.show` returns a new `rev`, a `doc.external_edit` event is recorded once, and the next commit commits the edit separately.
ZN-03. Given a hand edit to `plexus.yaml` while the server is stopped, when the server starts, then the config repository has an outside-changes commit holding it.
ZN-04. Given a hand edit that makes `job.md` invalid, when `job.setSection` runs on that job, then it is refused `invalid` naming the file, and `job.show` returns the raw text.
ZN-05. Given a SQLite failure in step 3 of a command that wrote a card, then the card has its previous content.
ZN-06. Given `git_commits: false`, when a worker writes a work file and a command runs, then no commit is made.
ZN-07. Given the runtime permission files the core requests for role `worker`, then they deny writes to the config folder, to `jobs/*/job.md`, to `actions/` and to `.plexus/`, and allow writes to `notes/`, `work/` and `attachments/`.
