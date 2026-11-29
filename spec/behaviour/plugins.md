# Plugin state as the server sees it

The plugin specification owns plugin supervision: launch, environment, the states `stopped`, `starting`, `ready`, `failed` and `disabled`, timeouts, crash restarts with backoff, secrets and logging (plugin `README.md` section 3). Its contract kit tests them. This file states what the rest of the server does when a plugin is not `ready`.

## Commands

| Command | Effect | Rule |
|---|---|---|
| `plugin.enable {id}` | user | Validates the plugin config and runs the start sequence. Re-enables a `disabled` plugin. Adds the id back to `plugins:` in `plexus.yaml` when `plugin.disable` removed it, and commits it. |
| `plugin.disable {id}` | user | Stops the plugin and removes its id from `plugins:` in `plexus.yaml`, and commits it, so it stays disabled after a server restart; refused `conflict` for the selected host or runtime plugin. A plugin disabled after crashes is not removed from `plugins:`. |
| `plugin.restart {id}` | user | Clears the crash count and runs the start sequence for a plugin that is not `disabled`; a disabled plugin is refused `conflict`. |
| `plugin.list` | read | Each plugin with its state and reason. |

## Effects of a plugin that is not ready

A call to a plugin that is not `ready` returns `{ok: false, code: "disabled"}` at once. Commands map that to `unavailable` (plugin `README.md` section 4.3).

| Interface | Effect |
|---|---|
| Host | `session.start` and `session.release` for its sessions are refused `unavailable`. Reconciliation leaves its sessions unchanged. Wakes are not attempted; messages stay readable. |
| Runtime | `session.start` is refused `unavailable`; agent-run sources are skipped. |
| Integration | `outbox.draft`, `outbox.edit` and approvals are refused `unavailable` (actions.md, V1); its poll entry is skipped; ref chips show cached values. |

A plugin that is failed, or disabled after crashes, produces a `plugin` needs-you item (needs-you.md) and a doctor finding. The server keeps running.

## Events

`plugin.state {plugin, state, reason?}` with state `enabled`, `disabled`, `crashed` or `restarted`.

## Acceptance scenarios

PL-01. Given a disabled integration, when an agent drafts an action for it, then it is refused `unavailable` and no action exists.
PL-02. Given a disabled host plugin, when `session.start` runs, then it is refused `unavailable` and no session row exists.
PL-03. Given a plugin that reaches `disabled`, then `board.show` has a `plugin` item; after `plugin.enable` brings it to `ready`, the item is gone.
PL-04. Given a disabled integration, when its poll entry is due, then it is recorded `skipped` and the cursor is unchanged.
