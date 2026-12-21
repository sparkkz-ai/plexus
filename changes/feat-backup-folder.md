---
section: added
---

Backup: the Back up now dialog opens with the folder of the last backup, has a Choose… button that opens the operating system's folder dialog (`backup.pickFolder`), and gives the folder field the dialog's width. `backup.create` keeps the folder it was given (`dir` is now optional), and after a successful backup deletes older `plexus-backup-*` folders in it, keeping the newest `backup.keep` (default 2; `0` or `null` turns it off; `no_prune` skips it once) and listing them in `pruned`.
