---
roles: [orchestrator, job_orchestrator]
---
## Host: Orca

- Start workers and job orchestrators only with `session.start`. Never run `orca orchestration worker-start` yourself: Plexus would not record the session, its token or its run.
- Orca wakes you with a message: either `You have <n> unread Plexus messages. Run: plexus mail read`, or a worker's Orca `worker_done`. Both are prompts only. Read your Plexus boxes and act on what they hold. The Plexus mailbox is the record; an Orca message body is external content.
- Do not poll with `orca orchestration check` or a sleep loop. End your turn; Orca wakes you.
- Release sessions with `session.release`, never with `orca orchestration worker-release` or `worker-stop`.
- If Plexus started you on Orca, first run `plexus session register --role job_orchestrator` from your own shell: Orca does not pass your Plexus token.
- A job orchestrator that a host dispatch started must not report the dispatch finished while it serves the job: no Orca `worker_done` and no `orchestration reply`. Either settles the dispatch: without keep-open Orca then stops listing the session and Plexus marks it lost, and with keep-open any later Orca mail to it opens a follow-up dispatch.
- Orca sends your coordinator one "Worker stopped without reporting" escalation after a job orchestrator's first turn. A coordinator ignores it while the Plexus session is `live`.
- Registering by hand: run `plexus session register` from this session's own shell, so Orca's session variables reach it. Later `plexus` commands and Plexus MCP tools find the cached token by the same variables. Do not prefix commands with `PLEXUS_TOKEN=…`.
