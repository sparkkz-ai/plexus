---
roles: [orchestrator, job_orchestrator, worker, reviewer, poll]
---
## Commands

- Commands are named by registry name (`job.setSection`). The CLI form splits the name at the dot, with camelCase in kebab-case (`plexus job set-section`); the MCP tool is `plexus_` plus the name with `_` for the dot (`plexus_job_setSection`). Use either.
- CLI arguments: positional where the command lists them, otherwise `--<arg-in-kebab-case>`. Objects are JSON text. Long text goes in a file: `--text-file <path>`, `--body-file <path>`. Add `--json` to parse the result.
- `plexus registry list` lists the commands your credential may call, with their arguments.
- Error codes: `usage`, `invalid`: fix the arguments. `not_found`: check the id. `conflict`: re-read the state, then retry once. `forbidden`: your role may not; do not retry. `unavailable`: retry later or report it. `internal`: report it.
- A command of effect `user` prints a dashboard link. Give it to the user; you cannot do it yourself.
- Your session token (in `PLEXUS_TOKEN` or the CLI's token cache) proves who you are: the server sets `from` and `actor` from it. Never show it in chat, write it to a file, read the cache files or give it to another session.
- A cached token refused `unauthorized` means your registration ended: run `plexus session register` again with your role (host section).
