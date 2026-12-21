# Commands: storage

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `backup.create` | `plexus backup <dir>` | user: user | no | `dir`?: string<br>`no_attachments`?: boolean<br>`no_prune`?: boolean | {path, bundle, database, attachments, bytes, at, config_bundle, pruned, warnings} |
| `backup.pickFolder` | — | user: user | no | `start`?: string | {dir} |
| `storage.report` | `plexus storage` | read: agent, reviewer, user | yes | — | {areas, total, threshold, warn} |
| `storage.compactHistory` | `plexus compact --history` | user: user | no | `paths`: string[]<br>`plan`?: Sha256 | {applied, plan_sha256, paths, commits_rewritten, bytes_reclaimable} |

## backup.create

Write git bundles of the data and config folders and a VACUUM INTO copy of state.db into a new folder under dir.

Last backup time, warning and folder are in board.show and doctor. After a successful backup the server deletes older backups in dir, keeping the newest backup.keep (default 2), unless no_prune is true or backup.keep is 0 or null (behaviour storage.md, Backup).

Errors:

- `invalid`: dir is relative, or inside the data or config folder, or is missing and no backup has been made before.
- `not_found`: dir does not exist.

Example:

```json
{ "input": { "dir": "/Volumes/Backup" }, "output": { "path": "/Volumes/Backup/plexus-backup-20270303T104500", "bundle": "data.bundle", "config_bundle": "config.bundle", "database": "state.db", "attachments": true, "bytes": 52428800, "at": "2027-03-03T10:45:00+00:00", "pruned": [ "/Volumes/Backup/plexus-backup-20270224T093000Z" ], "warnings": [] } }
```

## backup.pickFolder

Open the operating system's folder dialog on the machine running the server and return the chosen folder.

Used by the Back up now dialog's Choose button, because a browser cannot give a page a real folder path. The server runs osascript on macOS, powershell.exe with a FolderBrowserDialog on Windows and zenity elsewhere, with an argument array and never through a shell. The call returns when the user closes the dialog.

Errors:

- `unavailable`: No folder dialog can be shown: the program is missing or the machine has no display.

Example:

```json
{ "input": {}, "output": { "dir": "/Volumes/Backup" } }
```

## storage.report

Data folder size by area and the size warning.

Bytes. Computed at most once per 10 minutes; the cached figure is returned in between.

Example:

```json
{ "input": {}, "output": { "areas": { "git": 41000000, "attachments": 380000000, "database": 9000000, "logs": 12000000 }, "total": 442000000, "threshold": 2147483648, "warn": false } }
```

## storage.compactHistory

Drop committed paths from git history and run git gc. Without plan: a dry run.

The CLI form prints the dashboard link (README section 2.1). The dashboard runs the dry run, shows it, and on the user's confirmation repeats the call with plan.

Errors:

- `conflict`: No backup in the last 24 hours.
- `conflict`: plan differs from the current dry-run plan_sha256.
- `invalid`: A path matches jobs/*/job.md, runs/*/report.md or actions/** (never deleted).

Example:

```json
{ "input": { "paths": [ "jobs/node22/runs/1/big.log" ] }, "output": { "applied": false, "plan_sha256": "(64 hex)", "paths": [ "jobs/node22/runs/1/big.log" ], "commits_rewritten": 31, "bytes_reclaimable": 20000000 } }
```

