# Plexus operations guide

Backup, restore, update and uninstall. The data folder (default `~/plexus-data`) and the config folder are git repositories; your work is in them.

## Back up

A backup is a user command, so run it in the dashboard. In a terminal, give it a folder and open the link it prints:

```sh
plexus backup /Volumes/Backup
```

Use a folder outside both Plexus folders. The backup holds a git bundle of each folder, the database, attachments, `config/local.yaml` and a checksum manifest, in `plexus-backup-<time>/`. It never holds tokens or secret values. Add `--no-attachments` to leave out run attachments.

`plexus doctor` warns when the last backup is more than 7 days old. Back up before a large cleanup or an upgrade.

## Restore

Restore runs in your terminal with the server stopped, into folders that do not exist or are empty:

```sh
plexus restore /Volumes/Backup/plexus-backup-20261201T091500Z
plexus start
```

Add `--data <dir>` and `--config <dir>` to restore somewhere other than the default folders. Restore checks every file against the manifest and refuses if one differs. It makes a new agent token and signs out every session. The first `plexus start` marks sessions no host lists as lost. Secrets are kept in the OS secret store; if you restore on another machine, set them again in the dashboard.

## Update

```sh
npm i -g @sparkkz-ai/plexus@<version>
plexus restart
```

`plexus restart` prints a dashboard link, or use the tray's Restart. Until then the old server keeps running and each command warns that the versions differ; `plexus doctor` reports `version_mismatch`. At start the server migrates old folders by itself after saving a database snapshot and a commit in each folder.

### Roll back

If no migration ran: install the old version and run `plexus restart`.

If a migration ran, the old version refuses to start. With the server stopped, `git revert` each `plexus: migrate ...` commit in both folders, newest first, copy the snapshot over `.plexus/state.db`, install the old version and run `plexus start`. `plexus doctor` prints these steps with the ids and paths filled in.

## Uninstall

```sh
plexus uninstall
```

It asks for confirmation (`--yes` skips the question), stops the server, removes the login item, the agent skills and permission files, the tokens and the pointer file. Your data and config folders are kept; delete them yourself if you want them gone. Then remove the package:

```sh
npm uninstall -g @sparkkz-ai/plexus
```

## Reduce size

`plexus storage` shows where space goes. The server removes old attachments, logs and read events by itself and never deletes your documents. To drop large files from git history, use history compaction in the dashboard: it needs a backup from the last 24 hours, shows a preview, and rewrites the data repository only when you confirm.
