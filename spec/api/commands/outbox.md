# Commands: outbox

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `outbox.catalog` | `plexus outbox catalog` | read: agent, reviewer, user | yes | `integration`?: string | {actions} |
| `outbox.draft` | `plexus outbox draft` | local: agent, user | no | `job`?: JobId<br>`integration`: string<br>`action`: string<br>`target`: object<br>`content`: any<br>`summary`: string | Action |
| `outbox.edit` | `plexus outbox edit <id>` | local: agent, user | yes | `id`: IdIn<br>`target`?: object<br>`content`?: any<br>`summary`?: string<br>`expect_rev`?: Rev or null | Action |
| `outbox.submit` | `plexus outbox submit <id>` | local: agent, user | no | `id`: IdIn | Action |
| `outbox.discard` | `plexus outbox discard <id>` | local: agent, user | yes | `id`: IdIn<br>`reason`?: string | Action |
| `outbox.list` | `plexus outbox list` | read: agent, reviewer, user | yes | `state`?: ActionState[]<br>`job`?: JobId<br>`integration`?: string<br>`limit`?: Limit<br>`cursor`?: Cursor | page of Action |
| `outbox.show` | `plexus outbox show <id>` | read: agent, reviewer, user | yes | `id`: IdIn | Action |

## outbox.catalog

Actions each integration offers, with schemas and effective policy mode.

Errors:

- `not_found`: The integration does not exist.
- `unavailable`: The integration plugin is not enabled or not ready.

Example:

```json
{ "input": { "integration": "github" }, "output": { "actions": [ { "integration": "github", "action": "comment", "target_schema": { "required": [ "repo", "number" ] }, "content_schema": { "type": "string" }, "mode": "auto", "chat_approval": false } ] } }
```

## outbox.draft

Create a draft action after the integration validates it and returns a preview.

content_sha256 is computed as README.md "Content hash" states. Drafting writes the action snapshot.

Errors:

- `not_found`: The integration, action or job does not exist.
- `invalid`: target or content fails the action's schema, or the plugin's validate returns ok: false; details.reason holds its reason.
- `conflict`: The plugin's validate returns conflict (the external state does not allow the action); details.reason holds its reason.
- `unavailable`: The integration plugin is not enabled or timed out.

Example:

```json
{ "input": { "job": "node22", "integration": "github", "action": "comment", "target": { "repo": "example-org/app", "number": 412 }, "content": "Rebased on main; CI is green.", "summary": "Tell reviewers the PR is rebased" }, "output": "(Action, state draft, content_sha256 295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944)" }
```

## outbox.edit

Change an action's target, content or summary; revalidates, rehashes and returns it to draft.

Allowed in draft, submitted and rejected. Every edit returns the action to draft, clears approval, awaiting and the reviewer session (revoking its token), and recomputes content_sha256. A failed action is retried or discarded, never edited.

Errors:

- `not_found`: The action does not exist.
- `conflict`: expect_rev is given and differs from the current rev; details.current_rev holds it.
- `conflict`: The action is sending, sent, failed or discarded.
- `invalid`: As for outbox.draft.
- `unavailable`: As for outbox.draft.

Example:

```json
{ "input": { "id": "3W1Z6Y0D", "content": "Rebased on main; CI green on all three OSes." }, "output": "(Action, draft, new content_sha256)" }
```

## outbox.submit

Submit a draft. The send policy then decides: ask notifies the user and waits, review starts the reviewer, auto sends.

The mode is fixed on the action at submit. Under ask the action has awaiting user, and the tray and dashboard show it. Under review, if the reviewer session cannot start, or does not decide within review.decision_timeout_minutes, awaiting becomes user. Under auto the server records the approval {by: policy, via: auto, content_sha256} and sends; the result is sent or failed.

Errors:

- `not_found`: The action does not exist.
- `conflict`: The action is not in draft.
- `invalid`: The plugin's validate returns ok: false, or a normalised target that differs from the stored one; the action stays in draft and details.reason holds its reason.
- `conflict`: The plugin's validate returns conflict (actions.md V3); the action stays in draft.
- `unavailable`: Under auto, the integration is unavailable; the action is left submitted and shown to the user.
- `unavailable`: The integration plugin is not enabled or not ready; the action stays in draft.

Example:

```json
{ "input": { "id": "3W1Z6Y0D" }, "output": "(Action, state submitted, policy ask)" }
```

## outbox.discard

Close an action without sending: a draft, submitted or rejected action, or (user only) a failed one.

Discarding a submitted action under review ends the reviewer session.

Errors:

- `not_found`: The action does not exist.
- `conflict`: The action is sending, sent or discarded.
- `forbidden`: The action is failed and the caller is not the user.

Example:

```json
{ "input": { "id": "3W1Z6Y0D", "reason": "Replaced by a new draft" }, "output": "(Action, state discarded)" }
```

## outbox.list

List actions, newest first.

Default state: draft, submitted, sending, failed (the outbox). content is included.

Example:

```json
{ "input": { "state": [ "submitted" ] }, "output": { "items": [], "next_cursor": null } }
```

## outbox.show

One action with target, exact content, hash and preview.

For agents and reviewers the CLI and MCP text output wraps content in <external source="action" id="…">…</external>.

Errors:

- `not_found`: The action does not exist.

Example:

```json
{ "input": { "id": "3W1Z6Y0D" }, "output": "(Action)" }
```

