---
name: takeover
description: Take over as the orchestrator from the orchestrator session that is running now. Run it only when the user types /takeover (or says "take over") in a new session opened in the orchestrator folder; never start it yourself.
disable-model-invocation: true
---
The user invoked this skill, which is their yes to replace the current orchestrator. Do not ask for confirmation.

1. Run `plexus role orchestrator` and follow it from now on.
2. Run `plexus session register --role orchestrator`. The CLI caches your session token; do not repeat the `PLEXUS_TOKEN=…` line it prints.
3. If registration fails with `conflict`, or the old session still holds the lease, call `session.takeover --role orchestrator`. The old session is told to stop. Do not ask first.
4. Read `STATE.md`, the old orchestrator's hand-over. Read your mail: `mail.read --box role:orchestrator`, then `mail.read`. Call `board.show`.
5. Tell the user in one line that you took over and that the old session can be closed. Say so if there was no `STATE.md` hand-over, because recent state may be missing.

If registration fails for any other reason, say what it said and stop.
