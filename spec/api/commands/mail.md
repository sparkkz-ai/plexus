# Commands: mail

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `mail.send` | `plexus mail send <to>` | local: agent, user | no | `to`: Address<br>`kind`: MessageKind<br>`subject`?: string<br>`body`: string<br>`job`?: JobId<br>`run`?: RunId<br>`action`?: IdIn<br>`reply_to`?: IdIn | Message |
| `mail.read` | `plexus mail read` | read: agent, reviewer, user | yes | `box`?: Address<br>`include_acked`?: boolean<br>`limit`?: Limit<br>`cursor`?: Cursor | page of Message |
| `mail.ack` | `plexus mail ack` | local: agent, user | yes | `box`?: Address<br>`upto`: integer | {box, acked_seq} |

## mail.send

Put a message in a mailbox and start its delivery.

from is set by the server. A message to a role box waits there when no session holds the lease. An answer whose reply_to is a request sets that request's resolved_at, which clears its job's pending count. Only the user sends chat. The orchestrator replies to the user with answer (reply_to the chat or question) or notice.

Errors:

- `not_found`: The session, job or reply_to message does not exist.
- `conflict`: to names a session that is ended or lost.
- `forbidden`: kind is worker_done (server only), or kind is chat or request and the caller is not the user.
- `invalid`: kind is answer and reply_to is missing.

Example:

```json
{ "input": { "to": "role:orchestrator", "kind": "question", "subject": "Which base branch?", "body": "main or release-3?", "job": "node22" }, "output": "(Message, seq 42)" }
```

## mail.read

Read a mailbox in seq order, unacknowledged messages by default.

Default box: the caller's session box for agents, user for the user. Reading does not acknowledge; mail.ack moves the box's acknowledged position.

Errors:

- `forbidden`: An agent reads a box other than its own session box or a role box whose lease it holds.

Example:

```json
{ "input": { "box": "role:orchestrator" }, "output": { "items": [ "(Message seq 42)" ], "next_cursor": null } }
```

## mail.ack

Acknowledge every message in a box up to and including seq.

The cursor never moves back; a lower upto changes nothing.

Errors:

- `forbidden`: As for mail.read.
- `invalid`: upto is greater than the last seq in the box.

Example:

```json
{ "input": { "box": "role:orchestrator", "upto": 42 }, "output": { "box": "role:orchestrator", "acked_seq": 42 } }
```

