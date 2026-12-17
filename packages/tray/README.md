# Plexus tray

An optional Electron menu bar app for Plexus. The icon is the letters PX with two status dots: the left one is the server (green running, amber starting, grey stopped, red failed), the right one is Needs you (dim when nothing waits, orange when something does). On macOS the letters are always light, for the dark menu bar. The menu shows the status line, the Needs you items, Open dashboard, Open in app window, Copy sign-in link, Start, Stop and Restart Plexus, Open log and Quit tray app. Approvals and proposals arrive as notifications.

The tray bundles its own copy of the Plexus core, and its Start item runs that copy (`plexus start` for the data folder). It reads the user token from the OS secret store. It is not published to npm; builds are made with `npm run build -w packages/tray`.

## Run the tray on your own Mac

1. Build: `npm run build -w packages/tray`. `packages/tray/dist/` gets `Plexus-<version>-<arch>.dmg` and `.zip`. Open the dmg and drag `Plexus.app` to `/Applications`.
2. Open the app, then allow notifications once in System Settings > Notifications > Plexus.
3. Approve and Reject are under the notification's Options dropdown. Clicking the notification also works.
4. A downloaded copy (not built on your Mac) is quarantined by Gatekeeper: run `xattr -cr <app>` first.
5. Quit any other Plexus menu bar app first.
6. Run the app from `/Applications` (or your home folder), not from `/tmp`: macOS refuses to validate an app there and shows no notifications.

The build re-signs the app ad hoc with the bundle id as identifier (`build/adhoc-sign.cjs`); macOS refuses notifications otherwise. No Apple Developer account is needed.

The tray reads the token from the macOS Keychain, so it may ask for access after each rebuild (untested).

Electron's own state, and `exit.log`, are kept in `~/Library/Caches/plexus/tray` (Windows `%LOCALAPPDATA%\plexus\tray`, Linux `~/.cache/plexus/tray`). `exit.log` records every start and why the tray ended; read it first when the icon disappears.

## Keep the tray running (launchd)

The tray exits 0 only for the menu Quit or a system shutdown. Any other quit request (macOS has been seen to terminate it about every two hours) is logged in `exit.log` and ends the process with exit code 75. The launchd agent `plexus.tray` restarts the tray after any non-zero exit, at most every 30 seconds, and leaves it quit after the menu Quit.

Install it after dragging `Plexus.app` from the dmg to `/Applications` (that path is the default; pass another path to use it): `node packages/tray/launchd/install.mjs [path to the .app]`. This writes `~/Library/LaunchAgents/plexus.tray.plist` from `launchd/plexus.tray.plist.template` (it runs the app's own `Contents/MacOS/Plexus`) and loads it with `launchctl bootstrap gui/<uid>`. Remove it with `launchctl bootout gui/$(id -u)/plexus.tray` and delete the plist. A second launch (`open`) still hands over to the running tray, which opens the dashboard.

## Update a source install

`npm run update-local` (`scripts/update-local.mjs`) brings an install that runs from a checkout up to date: it moves the checkout to `origin/main` (`npm ci` when the lockfile changed), rebuilds the tray and reinstalls `Plexus.app` over the installed one only when `packages/tray` or the core it bundles changed since the installed build, restarts the tray agent and runs `plexus restart`. The installed build's commit is recorded in `tray-installed.json` in the Plexus cache folder (`~/Library/Caches/plexus`). Flags: `--dry-run`, `--app-dir <path>`, `--no-tray`, `--no-restart`. See `docs/operations-guide.md`.
