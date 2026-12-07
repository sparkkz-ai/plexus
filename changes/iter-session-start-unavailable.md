---
section: fixed
---

CLI: a command that takes more than 5 seconds, such as `session.start` waiting for the host, no longer fails with "Plexus server is not running" while it succeeds. The CLI now waits up to 15 minutes, and a lost connection says the command may have run and to check `plexus session list`; "not running" is kept for a refused connection.
