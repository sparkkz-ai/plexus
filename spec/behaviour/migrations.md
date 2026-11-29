# Migrations and upgrade

The server migrates an older folder pair at start-up, one step at a time, after a database snapshot and a revert-point commit in each repository. A newer folder stops the server. Upgrade and rollback of code are npm installs followed by `plexus restart`. The step format and runner are in the data specification (`operations.md` section 1); this file gives the order and the failure behaviour.

## Migration sequence

Runs in start-up step `migrating`, after the lock is taken and before the store opens for commands. F is the config folder's `format_version`, C the server's, U the database's `user_version`.

| # | Action | Failure |
|---|---|---|
| 1 | F > C: refuse ("data is format F; this Plexus supports C; upgrade Plexus"). F ≠ U: refuse (doctor `format_version`). F = C: skip to `opening_store`. | Start fails, nothing written |
| 2 | Pending steps from F to C, chained by `from` and `to`. A gap: refuse. | Start fails, nothing written |
| 3 | `VACUUM INTO '.plexus/backups/state-<F>-<UTC yyyymmddThhmmssZ>.db'`. | Start fails, nothing changed |
| 4 | In each repository, commit `plexus: before migrate to format <C>` (empty if nothing is outstanding), so the revert point always exists. | Start fails |
| 5 | For each step in order: `apply({dryRun: true})`, written to `.plexus/logs/migrate-<ts>.log`; then `apply({dryRun: false})` inside one database transaction that also sets `format_version`, `migrations` and `user_version` to the step's `to`; then commit `plexus: migrate <id> (format <from> → <to>)` in each repository the step changed. | Roll back the step's transaction; leave `plexus.yaml` unchanged; log the error; start fails. Documents the step wrote stay written. |
| 6 | Continue start-up at `opening_store`. | — |

Steps are idempotent, so rerunning a step after a failure or a crash is safe. An id already in `migrations` is never applied again. There is no separate migrate command.

## Upgrade

| Step | Who | What happens |
|---|---|---|
| 1 | User | `npm i -g @<scope>/plexus@<version>`. The running server keeps running the old code. |
| 2 | CLI | Each CLI call compares its own version with `/health` `version`. If they differ it prints one warning to stderr: `Plexus <cli> is installed but the server runs <server>. Run: plexus restart`. A different `api` makes every call `unavailable` (API README section 5). Doctor reports `version_mismatch`. |
| 3 | User | `plexus restart` (a dashboard link) or the tray's Restart. |
| 4 | Server | Start-up migrates if needed. At start-up the server asks the runtime plugin for permission files for every role and writes them, and calls `installSkills`, whenever the result would differ from what it last wrote (hashes in `plugin_state` keys core.permissions and core.skills, plugin spec `runtime.md` section 4.2). |

## Rollback

| Case | Steps |
|---|---|
| No migration ran | `npm i -g @<scope>/plexus@<old>`; `plexus restart`. |
| A migration ran | The old version refuses to start (F > C). With the server stopped: `git revert` each `plexus: migrate …` commit, newest first, in each repository; copy the snapshot from step 3 over `.plexus/state.db`; `npm i -g @<scope>/plexus@<old>`; `plexus start`. Doctor's `format_version` finding prints these commands with the ids and snapshot path filled in. |

## Events

`migration.applied {step, from, to}` per step; the normal start-up events follow.

## Acceptance scenarios

MG-01. Given folders at format 1 and a server at 2 with step `0002`, when the server starts, then the dry run is logged, a snapshot exists, each repository has a `before migrate` commit, the step applies, `format_version` and `user_version` are 2, `migrations` ends with `0002`, and a `migrate 0002` commit exists.
MG-02. Given a step whose real apply throws, then start fails, `plexus.yaml` and the database are unchanged, and the error is in the log.
MG-03. Given a crash after a step's documents were written and before its transaction committed, when the server starts again, then the step runs again and the result equals MG-01's golden folders.
MG-04. Given each step, when applied twice to a fixture of its `from` version, then both results equal the golden folders.
MG-05. Given a folder at format 3 and a server at 2, then start fails and nothing is written.
MG-06. Given `user_version` 1 and `format_version` 2, then start fails and doctor `format_version` reports it.
MG-07. Given a CLI at 1.3.0 and a server at 1.2.0 with the same `api`, when any CLI command runs, then it succeeds, stderr has the restart notice, and doctor reports `version_mismatch`.
MG-08. Given steps 0002 and 0003 pending, when 0003's apply throws, then the folders are at format 2 with 0002 committed, and start fails.
