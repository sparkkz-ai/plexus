---
section: added
---

`npm run update-local` brings a source install up to date: it moves the app worktree to `origin/main` (`npm ci` when the lockfile changed), rebuilds and reinstalls the tray only when it changed, restarts the tray and the server, and prints one summary line. Flags: `--dry-run`, `--app-dir`, `--no-tray`, `--no-restart`. The tray launchd installer now defaults to `/Applications/Plexus.app`, the dmg's drag target.
