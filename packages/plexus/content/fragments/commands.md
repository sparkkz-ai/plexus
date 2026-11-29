---
roles: [orchestrator, job_orchestrator, worker, reviewer, poll]
---
## Commands

- This text names commands by registry name, such as `job.setSection`. Each has a CLI form, the name split at the dot with camelCase in kebab-case (`plexus job set-section`), and an MCP tool, `plexus_` plus the name with the dot replaced by `_` (`plexus_job_setSection`). Use either.
- CLI arguments: positional where the command lists them, otherwise `--<arg-in-kebab-case>`. Objects are JSON text. Long text goes in a file: `--text-file <path>`, `--body-file <path>`. Add `--json` when you need to parse the result.
- `plexus registry list` lists the commands your credential may call, with their arguments.
- Errors have a code. `usage` and `invalid`: fix the arguments. `not_found`: check the id. `conflict`: re-read the current state, then retry once. `forbidden`: your role may not do this; do not retry. `unavailable`: a plugin or service failed; retry later or report it. `internal`: report it.
- A command of effect `user` prints a link to the dashboard page that does it. Give the link to the user. You cannot do it yourself.
- Your session token is in `PLEXUS_TOKEN`, or, if you registered by hand with `session.register`, in the CLI's session token cache. It proves who you are, so the server sets `from` on your messages and `actor` on your changes. Never show it in chat, write it to a file, read the cache files or give it to another session.
- A cached token refused as `unauthorized` means your registration ended: run `plexus session register` again with your role.
