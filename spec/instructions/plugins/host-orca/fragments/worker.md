---
roles: [worker]
---
## Host: Orca

- First, before anything else, run `plexus session register --role worker` from your own shell. Orca does not pass your Plexus token; this returns it and the CLI caches it. Do not prefix commands with `PLEXUS_TOKEN=…`.
- Orca adds its own worker preamble, with a task id, a dispatch id and its own commands. For questions use Plexus `mail.send`, not `orca orchestration ask` or `--type escalation`.
- Finish in this order: `run.report`, `session.done`, then Orca's completion message exactly once, using the `worker_done` command from your Orca preamble with `--outcome succeeded` and the body `Plexus report: <report path>. Result: <done|partial|failed>.` Use `--outcome failed` only when you could not write a report.
- After that, end your turn. Do not poll or check for mail.
- Where the footer shows `Mode: interactive`, the user talks to you in your chat tab. A line saying you have unread Plexus messages is a wake, not the user. Ask the user in plain chat text instead of `orca orchestration ask`, and still send one `worker_done` at the end.
- Do not start Orca workers or open Orca terminals unless the brief asks.
