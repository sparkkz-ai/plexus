# Commands: events

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `event.list` | `plexus events` | read: agent, reviewer, user | yes | `after_rev`?: GlobalRev<br>`job`?: JobId<br>`run`?: RunId<br>`session`?: IdIn<br>`type`?: string<br>`limit`?: Limit<br>`cursor`?: Cursor | page of Event |

## event.list

Events in rev order, oldest first.

Events older than the retention limit may be gone.

Example:

```json
{ "input": { "job": "node22", "after_rev": 800 }, "output": { "items": [ { "id": "01JQ9D0000000000000000000A", "rev": 801, "ts": "2027-03-03T10:45:12+00:00", "type": "outbox.approve", "actor": { "credential": "user", "client": "tray" }, "job": "node22", "run": null, "session": null, "data": { "action": "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D" } } ], "next_cursor": null } }
```

