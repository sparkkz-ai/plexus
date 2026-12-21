# Retention, size report, backup, restore and history compaction

Retention deletes only ignored files and expired SQLite rows; it never deletes a tracked document. Backup bundles both repositories and copies the database. History compaction rewrites git only on the user's confirmation, after a recent backup.

## Retention

`core:retention`, daily. What it deletes, the limits (`retention.*_days` in `plexus.yaml`) and what it never deletes are in the data specification (`state.md` section 6). Behaviour the server must show:

1. An event is deleted only when `rendered = 1`, so the card Log, `history.md` and the journal keep every entry.
2. A message is deleted only when acknowledged and, for a `request`, resolved.
3. A run's `attachments/` file is deleted by its modification time; empty folders are removed.
4. The run records `retention.run {deleted: {kind: count}}`.

## Size report

`core:size-report`, every 6 h, and on each doctor run. Areas `git`, `attachments`, `database`, `logs`, `other` (data `operations.md` section 3.3), stored in `meta.last_size_report`. A total above `storage.warn_size_gb` (2) produces the `storage` needs-you item and a doctor `size` warning.

## Backup

`backup.create {dir?, no_attachments?, no_prune?}`, effect user, run from the dashboard or tray. Without `dir` it uses `meta.last_backup_dir`; with neither, it refuses `invalid`.

| # | Step | Failure |
|---|---|---|
| 1 | `dir` is absolute, outside both folders, exists and is writable; free space at least 1.2 × the estimated size. | Missing: `not_found`; otherwise `invalid`; nothing written |
| 2 | Commit outside writes in both repositories (zones.md). | — |
| 3 | Create `<dir>/plexus-backup-<UTC yyyymmddThhmmssZ>.partial/`. | `invalid` |
| 4 | `git bundle create data.bundle --all` in the data repository; `config.bundle` likewise in the config repository. | Delete the `.partial` folder; `invalid` with git's message |
| 5 | `VACUUM INTO` the database as `state.db`. | Same |
| 6 | Unless `no_attachments`: copy every `runs/*/attachments/` folder at its relative path. | Same |
| 7 | Copy `config/local.yaml`. Write `manifest.json` with the SHA-256 of every file. | Same |
| 8 | Rename to drop `.partial`. Set `meta.last_backup_at` and `meta.last_backup_dir` (the `dir` argument, not the stamped folder). Record `backup.created`. | — |
| 9 | Prune (below). The result lists the deleted folders in `pruned`. | A failure is a string in `warnings`; the backup still succeeded |

**Pruning.** Unless `no_prune` is true or `backup.keep` is 0 or null, step 9 deletes backups in `dir` older than the newest `backup.keep` (default 2, so the one just written and the one before). A folder is a backup only when its name is `plexus-backup-<UTC yyyymmddThhmmssZ>` and it holds a `manifest.json`; they are ordered by that name. Nothing else in `dir` is touched: other names, files, `.partial` folders and folders without a manifest stay. The backup just written is never deleted.

**Folder dialog.** `backup.pickFolder {start?}` (effect user, so an agent cannot open a dialog on the user's screen; HTTP only) opens the operating system's folder dialog on the server's machine, starting at `start` or `meta.last_backup_dir` when that folder exists, and returns `{dir}` (`null` when the user cancels). macOS runs `osascript` (`choose folder`), Windows runs `powershell.exe -STA` with a `FolderBrowserDialog`, other systems run `zenity --file-selection --directory`. Arguments are an array, never a shell string. When the program is missing or fails (no display), the command fails `unavailable`.

A backup never holds `.plexus/agent.token`, `server.json`, `server.lock`, logs, caches or any secret value.

`core:backup-check` (every 6 h) needs no state of its own: the `backup` needs-you item and doctor `backup` are derived from `meta.last_backup_at` and `backup.warn_after_days` (7).

## Restore

`plexus restore <dir> [--data <target>] [--config <target>]` is a client command the user runs with no server running (API `cli.md` section 6.3).

| # | Step | Failure |
|---|---|---|
| 1 | Each target is absent or empty, and no server holds the data target's lock. | Refuse; nothing written |
| 2 | Every file in `manifest.json` exists and its SHA-256 matches. | Refuse, naming the file |
| 3 | `manifest.format_version` is at most this Plexus's format version. | Refuse: "upgrade Plexus first" |
| 4 | Clone `data.bundle` into the data target and `config.bundle` into the config target. | Delete what step 4 wrote; refuse |
| 5 | Copy `state.db`, `attachments/` and `config/local.yaml` into place. Write `location.json` when the data target is not the default. | Same |
| 6 | Revoke every session token in the restored database. Write a new agent file token. Keep the user token, or create it if missing. | Same |

On the first start of a restored folder, sessions are reconciled as after any start; sessions that no host lists become `lost`. An older `format_version` migrates as usual (migrations.md).

## History compaction

`storage.compactHistory {paths, plan?}`, effect user, from the dashboard. It rewrites the data repository only.

```
 call without plan --checks ok--> preview {plan_sha256} --call with plan within 10 min--> rewriting --> done
        |                            |                                                       |
        +--check fails--> refused    +--10 min pass, or HEAD moves--> plan expired           +--failure--> restored
```

| Check | Rule | Refusal |
|---|---|---|
| C1 | `meta.last_backup_at` is less than 24 h old. | `conflict` |
| C2 | No path matching a `paths` glob exists in the working tree, and no glob matches `jobs/*/job.md`, `runs/*/report.md` or `actions/**`. | `invalid` |
| C3 | No action is `sending` and no scheduler entry is running. | `conflict` |

The preview lists the matching paths, the commits touching them and the bytes each frees, with `plan_sha256`. The call with `plan` reruns C1–C3, then:

1. Enter maintenance: pause the scheduler; refuse write commands with `conflict`, "maintenance in progress".
2. Save HEAD as `refs/plexus/pre-compact`.
3. Rewrite every branch to drop the paths.
4. Delete `refs/original/*` and `refs/plexus/pre-compact`; expire reflogs; `git gc --prune=now`.
5. Leave maintenance. Record `history.compacted`.

A failure in step 3 resets every branch to `refs/plexus/pre-compact` and leaves maintenance. The scheduler never runs compaction.

## Acceptance scenarios

ST-01. Given an attachment 91 days old and one 89 days old, when retention runs, then only the first is deleted.
ST-02. Given an unacknowledged message 200 days old, when retention runs, then it remains.
ST-03. Given an event 100 days old with `rendered = 0`, when retention runs, then it remains.
ST-04. Given a committed report 400 days old, when retention runs, then it remains.
ST-05. Given a data folder of 2.1 GB, when the size report runs, then `board.show` has a `storage` item and doctor `size` lists each area.
ST-06. Given `backup.create`, then the folder holds `data.bundle`, `config.bundle`, `state.db`, `attachments/`, `config/local.yaml` and a manifest whose hashes match, no `agent.token`, and `meta.last_backup_at` is set.
ST-07. Given `no_attachments: true`, then the backup has no `attachments/` and the manifest says so.
ST-08. Given a failure while copying attachments, then no `.partial` folder remains and `meta.last_backup_at` is unchanged.
ST-16. Given `backup.create {dir}` after a successful backup, then `meta.last_backup_dir` is `dir` (not the stamped folder), the `dir` in `board.show` `backup` equals it, and `backup.create {}` writes into it.
ST-17. Given `dir` holds four `plexus-backup-<stamp>` folders with a manifest, when `backup.create` succeeds, then the new one and the previous newest remain and the older three are deleted and listed in `pruned`.
ST-18. Given `dir` also holds other folders, a `.partial` backup and a `plexus-backup-` folder without a manifest, then pruning leaves them all.
ST-19. Given `backup.keep` of 5, `0` or `null`, or `no_prune: true`, then pruning keeps five, or deletes nothing.
ST-20. Given a prune that fails, then the backup is written, `meta.last_backup_at` is set and `warnings` says what failed.
ST-21. Given `backup.pickFolder`, then on macOS, Windows and other systems the matching program runs with an argument array, a chosen folder is returned without a trailing separator, a cancelled dialog returns `{dir: null}`, and a missing program or display fails `unavailable`.
ST-09. Given a non-empty restore target, then restore refuses and writes nothing.
ST-10. Given a backup with one altered file, then restore refuses and names it.
ST-11. Given a successful restore, then both git logs equal the bundles', `state.db` opens, a new agent file token exists, and every session token from the backup is refused.
ST-12. Given a last backup 2 days old, then `storage.compactHistory` is refused (C1).
ST-13. Given a path that exists in the working tree, then it is refused (C2).
ST-14. Given a preview and a call with its plan after 11 minutes, then the call is refused as expired.
ST-15. Given a confirmed compaction, then the paths are absent from every commit, write commands are refused during it, and `.git/` is smaller afterwards.
