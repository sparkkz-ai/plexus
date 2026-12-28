# Plexus operations guide

Layout, start at login, the tray, backup, restore, update, uninstall and troubleshooting. The data folder (default `~/plexus/data`) and the config folder are git repositories; your work is in them.

## Layout

An install has four kinds of place. None of them needs an environment variable once `plexus init` has run (the config folder's `location.json` points at the data folder).

| Place | Holds |
|---|---|
| The program | A checkout of the repository (see below), or the npm package once it is published. `plexus --version` shows its version. |
| The data folder | Jobs, cards, runs, outbox, journal, `STATE.md`, `.plexus/` (database, logs, tokens, attachments). Default `~/plexus/data`; an install already in `~/plexus-data` stays there, and that is also the default when `~/plexus` is a git checkout. |
| The config folder | `plexus.yaml`, `config/`, `custom/`, `location.json`. macOS `~/Library/Application Support/plexus`, Windows `%APPDATA%\plexus`, Linux `~/.config/plexus`. |
| Session folders | Beside the data folder, created by Plexus: `Plexus` (the orchestrator; `orchestrator` when the data folder is not in a `plexus` folder), `workers` (workers that change no code), `workers-yolo` (yolo sessions given no placement), `job-orchestrators`, `quick` (questions about a job). Workers that change code use git worktrees instead. |

One tidy arrangement keeps everything under a single parent folder, with the program as a checkout of this repository that the login item runs:

```text
~/plexus/
  app/                 a checkout of this repository (detached at a release or main), with node_modules
  data/                the data folder        (the default)
  Plexus/              the orchestrator's, created by Plexus beside data/
  workers/
  job-orchestrators/
  quick/
```

The `plexus` command is linked to that checkout, so the login item, the tray and your terminal all use the same code. The [quickstart](quickstart.md) sets it up with:

```sh
npm install --global ./packages/plexus
```

The login item runs the `plexus.js` of whichever install ran `plexus init`; after moving or replacing the program, check it (below).

## Start at login (macOS)

`plexus init` installs a launchd agent `plexus.server` (`~/Library/LaunchAgents/plexus.server.plist`) that runs `node <program>/packages/plexus/bin/plexus.js start --foreground` with `PLEXUS_DATA` set, at login, and restarts it after any exit that is not a clean stop (at most every 30 seconds). Useful commands:

```sh
launchctl print gui/$(id -u)/plexus.server        # state and last exit
launchctl kickstart -k gui/$(id -u)/plexus.server # restart it now
```

The plist names the Node binary by absolute path. If Node is upgraded and that path disappears (a versioned Homebrew path, for example), the agent cannot start: edit `ProgramArguments` in the plist, then `launchctl bootout gui/$(id -u)/plexus.server` and `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/plexus.server.plist`. `plexus stop` stops the server and, while the agent is loaded, launchd leaves it stopped after a clean exit; `plexus start` or `plexus restart` brings it back. Windows uses a Startup-folder shortcut and Linux a systemd user unit `plexus.service`.

## The tray app

The tray is an optional app for the macOS menu bar or the Windows notification area. It shows Plexus's status and what needs you, and opens the dashboard. Build it in a checkout with `npm run build -w packages/tray`; the installer is then in `packages/tray/dist` (`.dmg` for macOS, `.exe` for Windows). [`packages/tray/README.md`](../packages/tray/README.md) has the macOS steps. Its menu: the status line, Needs you, Open dashboard, Open in app window, Copy sign-in link, Start / Stop / Restart Plexus, Open log and Quit tray app. It reads the user token from the OS secret store to make dashboard links.

- **Approval and proposal windows.** A Needs you entry or a notification's Review opens a small window on the display the pointer is on. While Open in app window's window is open, a config proposal opens in it instead. A small window's Open in dashboard shows the item in that app window (opening it if needed) and closes the small window; the tray cannot steer a dashboard open in a browser.

- **Exit codes.** The tray exits `0` only for the menu's Quit or a system shutdown. Any other request to quit (macOS has been seen to terminate menu bar apps with no crash report) ends it with exit code `75`.
- **`exit.log`.** Every start and every way it ended is appended to `exit.log` in the tray's folder (macOS `~/Library/Caches/plexus/tray`, Windows `%LOCALAPPDATA%\plexus\tray`, Linux `~/.cache/plexus/tray`). Read it first when the icon disappears.
- **launchd agent `plexus.tray`.** Restarts the tray after any non-zero exit (at most every 30 seconds) and leaves it quit after the menu Quit. Install and remove steps are in [`packages/tray/README.md`](../packages/tray/README.md).
- **Icon.** The letters PX with a dot on each side. The left dot is the server (green running, dark amber starting, grey stopped, red failed); the right dot is Needs you (dim when nothing waits, orange when something does). On macOS the letters are always light, for the dark menu bar.

## Troubleshooting

Run `plexus doctor` first; each finding names a fix command. Then:

- **Which server is answering?** The server runs from the program that started it, so after changing branches or checkouts it keeps running the old code until `plexus restart`; `plexus --version` and the version-mismatch warning tell you. Never point two servers at one data folder (`.plexus/server.lock` refuses it; `plexus start --break-lock` is only for a crashed server).
- **Workers have no token or cannot report.** The host plugin's fragment must reach the worker's instructions. `plexus role worker` should contain a "Host:" section (for Orca: run `plexus session register --role worker` first). If it does not, the plugin is not loaded: `plexus plugin list`, then `plexus restart`.
- **Stray prototype or old folders.** A placement under an older Plexus's data folder (a folder holding `.plexus/` and `jobs/`) or under an orchestrator's folder is refused. If an agent's editor settings list an old data folder as an extra working directory, agents will wander into it and may read its `STATE.md`; remove it from those settings when the old install is retired.
- **A poll failed or never ran.** `plexus schedule list` shows each entry's last run, exit and `last_error`; `plexus schedule run poll:<plugin-id>` runs one now (the dashboard's Refresh runs them all). Enabling a plugin polls at once.
- **Server will not start after an update.** `plexus doctor` prints the migration roll-back steps; see Update below. With the login item, `launchctl print gui/$(id -u)/plexus.server` shows the last exit status.
- **Reading the log.** `.plexus/logs/server-<date>.log` in the data folder, and `.plexus/logs/plugins/` for each plugin's own log (the Plugins tab names the file).
- **Slow start.** The server log has one line per start-up phase, `start-up: <phase> took <n> ms`, one per plugin, `plugin <id> <state> after <n> ms`, and a last line `start-up: finished in <n> ms`. The phase with the large number is the slow one. A restart also logs `shutdown: <step> took <n> ms` for each shutdown step that waits. The tray shows Starting until the server answers `/health`, which is after the `listening` phase.

## Back up

A backup is a user command, so run it in the dashboard. In a terminal, give it a folder and open the link it prints:

```sh
plexus backup /Volumes/Backup
```

Use a folder outside both Plexus folders. The backup holds a git bundle of each folder, the database, attachments, `config/local.yaml` and a checksum manifest, in `plexus-backup-<time>/`. It never holds tokens or secret values. Add `--no-attachments` to leave out run attachments.

In the dashboard (Settings, Backup), the Back up now dialog opens with the folder of the last backup. **Choose…** opens the operating system's folder dialog on the machine running the server (macOS, Windows, and Linux with `zenity` installed); the path can also be typed. `plexus backup` without a folder reuses the last one.

After a backup succeeds, Plexus deletes older `plexus-backup-<time>/` folders in the same folder and keeps the newest two. It deletes only folders with that name that hold a `manifest.json`. Set `backup.keep` in `settings.yaml` to keep more; `0` or `null` turns pruning off. `--no-prune` skips pruning for one backup.

`plexus doctor` warns when the last backup is more than 7 days old. Back up before a large cleanup or an upgrade.

## Restore

Restore runs in your terminal with the server stopped, into folders that do not exist or are empty:

```sh
plexus restore /Volumes/Backup/plexus-backup-20261201T091500Z
plexus start
```

Add `--data <dir>` and `--config <dir>` to restore somewhere other than the default folders. Restore checks every file against the manifest and refuses if one differs. It makes a new agent token and signs out every session. The first `plexus start` marks sessions no host lists as lost. Secrets are kept in the OS secret store; if you restore on another machine, set them again in the dashboard.

## Update

In the checkout (`~/plexus/app`):

```sh
npm run update-local
```

It moves the checkout to the newest `main`, installs dependencies when they changed, and restarts Plexus. On macOS it also rebuilds and reinstalls the tray app when that changed; on other systems, rebuild the tray by hand. At the end it prints one line saying what it did.

It refuses to run when the checkout has local changes or is on a branch. In a clone that is still on `main`, run `git switch --detach` once.

| Flag | Does |
|---|---|
| `--dry-run` | Prints the steps and changes nothing |
| `--no-restart` | Leaves the restart to you |
| `--no-tray` | Leaves the tray app alone |
| `--app-dir <path>` | Updates another checkout |

By hand:

```sh
git -C $HOME/plexus/app fetch
git -C $HOME/plexus/app checkout --detach origin/main
npm ci --prefix $HOME/plexus/app
plexus restart
```

`plexus restart` prints a dashboard link, or use the tray's Restart. Until then the old server keeps running and each command warns that the versions differ; `plexus doctor` reports `version_mismatch`. When it starts, the server brings older folders up to date by itself, after saving a snapshot of the database and a commit in each folder.

Once Plexus is on npm, an install from there updates with `npm i -g @sparkkz-ai/plexus@<version>` and `plexus restart`.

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
