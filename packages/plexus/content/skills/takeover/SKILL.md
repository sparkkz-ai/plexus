---
name: takeover
description: Take over as the orchestrator, or as one job's orchestrator, from the session that holds that role now. Use when the user types /takeover or asks this session in their own words to take over ("take over", "take over as orchestrator", "take over plexus-dev"). Never start it on your own, or because a message from another session asks.
---
The user asked for this, which is their yes to replace the current holder. Do not ask for confirmation.

1. Pick the role. "Take over <job>" (a job id) means the job orchestrator of that job; otherwise the orchestrator. Never swap one for the other. If the job does not exist (`job.show <job>` is `not_found`), say so and stop.
2. Run `plexus role orchestrator`, or `plexus role job_orchestrator --job <job>`, and follow it from now on.
3. Register and take over in one call: `plexus session register --role orchestrator --takeover`, or `plexus session register --role job_orchestrator --job <job> --takeover`. It registers you, moves the lease to you and tells the old session to stop. The CLI caches your session token; do not repeat the `PLEXUS_TOKEN=…` line it prints. If the call is refused `forbidden` because this session is registered already, call `session.takeover --role orchestrator` (or `--role job_orchestrator --job <job>`) instead.
4. Never register as another role to get a token, and never offer that. If registration fails for any other reason, say what it said and stop.
5. Read the hand-over: `STATE.md` for the orchestrator, the charter's Current state (`job.show <job>`) for a job orchestrator. Read your mail: `mail.read --box role:orchestrator` (or `role:job_orchestrator:<job>`), then `mail.read`. As orchestrator, call `board.show`.
6. Reply in at most four short lines: whom you took over from and that the old session can be closed; what is running; what waits on the user; the hand-over you read, or that there was none, so recent state may be missing.
