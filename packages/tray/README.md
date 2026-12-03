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
