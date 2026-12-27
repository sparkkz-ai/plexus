---
roles: [worker]
---
## Host: Orca

- First, before anything else, run `plexus session register --role worker` from your own shell. Orca does not pass your Plexus token; the CLI caches it. Do not prefix commands with `PLEXUS_TOKEN=…`.
- If an orchestrator started you, Orca adds a worker preamble with a task id, a dispatch id and its own commands. Ask questions with Plexus `mail.send`, not `orca orchestration ask` or `--type escalation`.
- Finish in this order: `run.report`, `session.done`, then, if you have an Orca preamble, Orca's completion message exactly once, also in an interactive run: the `worker_done` command from your Orca preamble with `--outcome succeeded` and the body `Plexus report: <report path>. Result: <done|partial|failed>.` Use `--outcome failed` only when you could not write a report. Then end your turn; do not poll or check for mail.
- Do not start Orca workers or open Orca terminals unless the brief asks.
