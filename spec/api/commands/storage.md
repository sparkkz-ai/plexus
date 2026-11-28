# Commands: storage

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `backup.create` | `plexus backup <dir>` | user: user | no | `dir`: string<br>`no_attachments`?: boolean | {path, bundle, database, attachments, bytes, at, config_bundle} |
| `storage.report` | `plexus storage` | read: agent, reviewer, user | yes | — | {areas, total, threshold, warn} |
| `storage.compactHistory` | `plexus compact --history` | user: user | no | `paths`: string[]<br>`plan`?: Sha256 | {applied, plan_sha256, paths, commits_rewritten, bytes_reclaimable} |

## backup.create

Write git bundles of the data and config folders and a VACUUM INTO copy of state.db into a new folder under dir.

Last backup time and the warning are in board.show and doctor.

Errors:

- `invalid`: dir is relative, or inside the data or config folder.
- `not_found`: dir does not exist.

Example:

```json
{ "input": { "dir": "/Volumes/Backup" }, "output": { "path": "/Volumes/Backup/plexus-backup-20270303T104500", "bundle": "data.bundle", "config_bundle": "config.bundle", "database": "state.db", "attachments": true, "bytes": 52428800, "at": "2027-03-03T10:45:00+00:00" } }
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

