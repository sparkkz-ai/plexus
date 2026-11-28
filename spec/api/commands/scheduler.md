# Commands: scheduler

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `schedule.list` | `plexus schedule list` | read: agent, reviewer, user | yes | — | {schedules} |
| `schedule.run` | `plexus schedule run <id>` | local: agent, user | no | `id`: string | {id, started} |

## schedule.list

Scheduler entries with last run, exit, duration and next run.

Example:

```json
{ "input": {}, "output": { "schedules": [ { "id": "poll:integration-github", "every": "5m", "cron": null, "working_hours": true, "running": false, "last_run": "2027-03-03T10:40:00+00:00", "last_exit": "ok", "last_reason": null, "last_duration_ms": 1840, "next_run": "2027-03-03T10:45:00+00:00" } ] } }
```

## schedule.run

Start a scheduler entry now, outside working hours if need be.

Returns when the run starts, not when it ends. Runs an integration poll (poll:<plugin-id>), retention (core:retention) or any other entry on demand.

Errors:

- `not_found`: The entry does not exist.
- `conflict`: The entry is running.

Example:

```json
{ "input": { "id": "poll:integration-github" }, "output": { "id": "poll:integration-github", "started": "2027-03-03T10:42:00+00:00" } }
```

