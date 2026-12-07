# Needs-you items

A needs-you item tells the user that something waits for them. Items are derived from state each time `board.show` runs. There is no notification record, no dismiss and no acknowledgement: an item exists exactly while the state that produces it holds, and clears when that state changes.

## Kinds

The kinds are those of `board.show` `needs_you` in the API registry.

| Kind | One item per | Present while | Cleared by | `command` |
|---|---|---|---|---|
| `approval` | action | The action is `submitted` with `awaiting: user` (actions.md) | Approve, reject, edit or discard | `outbox.approve` |
| `question` | message | A `question` in the `user` box is after the box's cursor | `mail.ack` on the `user` box | `mail.send` (an `answer`) |
| `failed_delivery` | mailbox | The mailbox has an overdue message (mailbox.md); the box of an ended session never does | The recipient's `mail.ack`, or the session ending | — |
| `failed_send` | action | The action is `failed` | `outbox.retry` or `outbox.discard` | `outbox.retry` |
| `backup` | — | No backup, or the last is older than `backup.warn_after_days` | `backup.create` | `backup.create` |
| `storage` | — | The last size report is above `storage.warn_size_gb` | A size report below it | `storage.compactHistory` |
| `plugin` | plugin | The plugin is enabled in the configuration (a host or runtime the user selected, or an id in `plugins:`) and is `failed` or `disabled` (plugins.md). A plugin the user has not enabled is not an item | The plugin reaching `ready` | `plugin.restart` (failed) or `plugin.enable` (disabled) |
| `proposal` | proposal | The config proposal is `proposed` (proposals.md) | Apply or reject | `config.applyProposal` |

`text` is one plain sentence naming the entity, for example "Approve comment on example-org/app#412". Items are ordered by kind as listed, then oldest first.

Other messages in the `user` box (`notice`, `answer`) are shown in the header's message list, not as needs-you items. The user acknowledges them by cursor.

## Surfaces

| Surface | Behaviour |
|---|---|
| Dashboard header | Shows the number of items as the Needs-you tab's count and the `⚑` flag, from `board.show`, and refetches on every SSE `change` frame. |
| Dashboard Needs-you page | `#/needs-you` lists every item, grouped by kind, with a link to its target and the kind's inline action (UX `README.md` §3.1). |
| Tray app | Subscribes to the SSE feed and refetches `board.show`. Shows one OS alert when an item id first appears. For `approval` it offers approve and reject: it first fetches `outbox.show` and displays the target and exact content, then calls `outbox.approve` with the `content_sha256` of what it displayed. |
| `/health` | `problems` lists the same conditions in plain words (API `http.md` section 7). |

An OS alert is shown again only for a new item id. An item that clears and returns (for example a plugin that fails again) has the same id and is alerted again because it was absent in between.

## Acceptance scenarios

NY-01. Given an ask-mode submit, then `board.show` has one `approval` item for the action; after the user approves, it is gone.
NY-02. Given a submitted ask action, when it is edited, then its `approval` item is gone; after it is submitted again, the item is back.
NY-03. Given a failed send, then a `failed_send` item exists; after `outbox.retry` succeeds, it is gone.
NY-04. Given a session that sends a `question` to `user`, then a `question` item exists until `mail.ack` on the `user` box covers it.
NY-05. Given a plugin that is enabled in the configuration and `disabled`, then a `plugin` item exists; after `plugin.enable` brings it to `ready`, it is gone.
NY-06. Given no backup, then a `backup` item exists; after `backup.create`, it is gone.
NY-07. Given a `proposed` config proposal, then a `proposal` item exists; after `config.rejectProposal`, it is gone.
NY-08. Given a tray approval, when the content changed after the tray fetched it, then `outbox.approve` is refused `conflict` with `details.current` and the tray shows the new content.
NY-09. Given two items, when the state behind the first changes, then the second is still present.
