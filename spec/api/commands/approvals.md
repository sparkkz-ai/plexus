# Commands: approvals

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `outbox.approve` | `plexus outbox approve <id>` | review: reviewer, user | no | `id`: IdIn<br>`content_sha256`: Sha256<br>`note`?: string | Action |
| `outbox.reject` | `plexus outbox reject <id>` | review: reviewer, user | no | `id`: IdIn<br>`note`: string | Action |
| `outbox.approveFromChat` | `plexus outbox approve-from-chat <id>` | local: agent | no | `id`: IdIn<br>`content_sha256`: Sha256<br>`words`: string | Action |
| `outbox.retry` | `plexus outbox retry <id>` | user: user | no | `id`: IdIn<br>`content_sha256`: Sha256 | Action |

## outbox.approve

Approve a submitted action with the hash of the content shown; the server sends at once.

Approval and send are one server step. Returns after the send with state sent or failed (plugin timeout applies). The effective mode is the stricter of the mode fixed at submit and the current mode (ask, then review, then auto). The user credential may approve in any mode; the reviewer credential only when the effective mode is review. The approval records by user with via from the transport, or by reviewer with the reviewer's name and via review.

Errors:

- `not_found`: The action does not exist.
- `forbidden`: Reviewer credential: the effective mode is not review, or the caller is not the action's review_session, or the caller's session drafted it.
- `conflict`: The action is not submitted (failed actions need outbox.retry).
- `conflict`: content_sha256 differs from the action's; details.current holds it.

Example:

```json
{ "input": { "id": "3W1Z6Y0D", "content_sha256": "295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944" }, "output": "(Action, state sent, result.url set)" }
```

## outbox.reject

Reject a submitted action with a note that goes back to the drafting session.

The note goes to the drafting session's box as a notice with action set (to the job's role box if that session has ended). The action may then be edited or discarded. The same effective-mode rule as outbox.approve applies to the reviewer credential.

Errors:

- `not_found`: The action does not exist.
- `forbidden`: Reviewer credential: the effective mode is not review, or the caller is not the action's review_session, or the caller's session drafted it.
- `conflict`: The action is not submitted.

Example:

```json
{ "input": { "id": "3W1Z6Y0D", "note": "Mention the Windows runner too." }, "output": "(Action, state rejected)" }
```

## outbox.approveFromChat

Record the user's chat words as the approval, where the outlet opted in, and send.

Records {by: user, via: chat, words, session}. Only the agent credential with a session token may call it, and only a session holding the orchestrator or a job orchestrator lease; the user approves with outbox.approve. The effective mode must be ask.

Errors:

- `not_found`: The action does not exist.
- `forbidden`: The action's outlet does not have chat_approval true for this action.
- `forbidden`: The caller presents no session token, or its session holds no orchestrator or job orchestrator lease.
- `conflict`: The action is not submitted, or its effective mode is not ask.
- `conflict`: content_sha256 differs from the action's; details.current holds it.

Example:

```json
{ "input": { "id": "3W1Z6Y0D", "content_sha256": "295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944", "words": "yes, send it" }, "output": "(Action, sent)" }
```

## outbox.retry

Send a failed action again. The call is the new approval.

The approval records by user with via from the transport.

Errors:

- `not_found`: The action does not exist.
- `forbidden`: The caller is not allowed to approve the action (actions.md, who may approve).
- `conflict`: The action is not failed.
- `conflict`: content_sha256 differs from the action's.
- `unavailable`: The integration plugin is not enabled or not ready (V1); the action is unchanged.

Example:

```json
{ "input": { "id": "3W1Z6Y0D", "content_sha256": "295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944" }, "output": "(Action, sent or failed)" }
```

