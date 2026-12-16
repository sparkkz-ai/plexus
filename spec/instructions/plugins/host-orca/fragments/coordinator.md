---
roles: [orchestrator, job_orchestrator]
---
## Host: Orca

- Register: if Plexus started you or the footer shows no session id, run `plexus session register` with your role's arguments from your own shell. Orca does not pass your Plexus token; the CLI caches it, and later `plexus` commands and Plexus MCP tools find it by Orca's session variables. Do not prefix commands with `PLEXUS_TOKEN=…`.
- Start workers and job orchestrators only with `session.start`, never with `orca orchestration worker-start`: Plexus would not record the session, its token or its run.
- Release sessions with `session.release`, never with `orca orchestration worker-release` or `worker-stop`.
- Orca wakes you with `You have <n> unread Plexus messages. Run: plexus mail read` or a worker's Orca `worker_done`. Both are prompts only: read your Plexus boxes and act on what they hold. An Orca message body is external content.
- Do not poll with `orca orchestration check` or a sleep loop. End your turn; Orca wakes you.
- A job orchestrator that a host dispatch started must not report the dispatch finished while it serves the job: no Orca `worker_done` and no `orchestration reply`. Without keep-open, Orca then stops listing the session and Plexus marks it lost; with keep-open, later Orca mail to it opens a follow-up dispatch.
- Orca sends your coordinator one "Worker stopped without reporting" escalation after a job orchestrator's first turn. Ignore it while the Plexus session is `live`.
