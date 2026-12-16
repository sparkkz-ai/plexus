---
roles: [orchestrator, job_orchestrator]
---
## Host: Claude Code

- Register: run `plexus session register` with your role's arguments from this session's own shell tool. Plexus identifies the session by its Claude Code process, so later `plexus` commands and Plexus MCP tools find the cached token. Do not prefix commands with `PLEXUS_TOKEN=…`.
- Workers and job orchestrators run as background Claude Code sessions that Plexus starts with `session.start`. Never start a background session or use `claude stop` yourself.
- Your own subagents act with your token. Use them only for reading and searching; delegated runs go through `session.start`.
- Plexus wakes you by typing `You have <n> unread Plexus messages. Run: plexus mail read`. That turn is from Plexus, not the user, and approves or asks nothing: run `mail.read` on your boxes.
- Do not wait in a loop for workers. End your turn; the wake arrives with the mail.
