# Plexus tray

## Run the tray on your own Mac

1. Build: `npm run build -w packages/tray`. `packages/tray/dist/` gets `Plexus-<version>-<arch>.dmg` and `.zip`; open the dmg, or unzip, to get `Plexus.app`.
2. Open the app, then allow notifications once in System Settings > Notifications > Plexus.
3. Approve and Reject are under the notification's Options dropdown. Clicking the notification also works.
4. A downloaded copy (not built on your Mac) is quarantined by Gatekeeper: run `xattr -cr <app>` first.
5. Quit any other Plexus menu bar app first.
6. Run the app from your home folder (for example `~/Applications`), not from `/tmp`: macOS refuses to validate an app there and shows no notifications.

The build re-signs the app ad hoc with the bundle id as identifier (`build/adhoc-sign.cjs`); macOS refuses notifications otherwise. No Apple Developer account is needed.

The tray reads the token from the macOS Keychain, so it may ask for access after each rebuild (untested).

## Keep the tray running (launchd)

The tray exits 0 only for the menu Quit or a system shutdown. Any other quit request (macOS has been seen to terminate it about every two hours) is logged in `exit.log` and ends the process with exit code 75. The launchd agent `plexus.tray` restarts the tray after any non-zero exit, at most every 30 seconds, and leaves it quit after the menu Quit.

Install it after placing the app at `~/Applications/PlexusV1.app`: `node packages/tray/launchd/install.mjs [path to the .app]`. This writes `~/Library/LaunchAgents/plexus.tray.plist` from `launchd/plexus.tray.plist.template` (it runs the app's own `Contents/MacOS/Plexus`) and loads it with `launchctl bootstrap gui/<uid>`. Remove it with `launchctl bootout gui/$(id -u)/plexus.tray` and delete the plist. A second launch (`open`) still hands over to the running tray, which opens the dashboard.
