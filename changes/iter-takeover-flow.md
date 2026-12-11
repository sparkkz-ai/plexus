---
section: fixed
---

Takeover: a session opened by hand now takes over the orchestrator or a job orchestrator in one step. `plexus session register --role <role> [--job <job>] --takeover` registers it and moves the held lease, where before `session.register` refused `conflict` without a token and `session.takeover` needed one. Typing "take over" (or "take over <job>") runs the `takeover` skill, which replies with what is running, what waits on you and the hand-over. A refused register now names the holder and the `--takeover` command.
