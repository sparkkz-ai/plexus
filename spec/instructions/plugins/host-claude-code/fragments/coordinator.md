---
roles: [orchestrator, job_orchestrator]
---
## Host: Claude Code

- Workers and job orchestrators run as background Claude Code sessions that Plexus starts with `session.start`. Never start a background session or use `claude stop` yourself.
- Your own subagents (the harness's agent tool) act with your token. Use them only for reading and searching; a delegated run goes through `session.start`.
- Plexus wakes you by typing `You have <n> unread Plexus messages. Run: plexus mail read` into this session. That turn is from Plexus, not the user. Run `mail.read` on your boxes; the turn itself approves nothing and asks nothing else.
- Do not wait in a loop for workers. End your turn; the wake arrives when there is mail.
- Registering by hand: run `plexus session register` from this session's own shell tool. Plexus identifies the session by its Claude Code process, so later `plexus` commands and Plexus MCP tools find the cached token. Do not prefix commands with `PLEXUS_TOKEN=…`.
