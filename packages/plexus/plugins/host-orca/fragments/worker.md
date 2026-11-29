---
roles: [worker]
---
## Host: Orca

- Orca adds its own worker preamble, with a task id, a dispatch id and its own commands. For questions use Plexus `mail.send`, not `orca orchestration ask` or `--type escalation`.
- Finish in this order: `run.report`, `session.done`, then Orca's completion message exactly once, using the `worker_done` command from your Orca preamble with `--outcome succeeded` and the body `Plexus report: <report path>. Result: <done|partial|failed>.` Use `--outcome failed` only when you could not write a report.
- After that, end your turn. Do not poll or check for mail.
- Do not start Orca workers or open Orca terminals unless the brief asks.
