# Needs-you items

A needs-you item tells the user that something waits for them. Items are derived from state each time `board.show` runs. There is no notification record and no acknowledgement, and no dismiss except a question's (`mail.dismiss`, which writes a message): an item exists exactly while the state that produces it holds, and clears when that state changes.

## Kinds

The kinds are those of `board.show` `needs_you` in the API registry.

| Kind | One item per | Present while | Cleared by | `command` |
|---|---|---|---|---|
| `approval` | action | The action is `submitted` with `awaiting: user` (actions.md) | Approve, reject, edit or discard | `outbox.approve` |
| `question` | message | A `question` in the `user` box without `about` is open: no message replies to it and it is after the box's cursor (mailbox.md, "Questions to the user") | An answer, `mail.dismiss`, `mail.withdraw`, or `mail.ack` on the `user` box covering it | `mail.send` (an `answer`) |
| `permission` | message | A `question` in the `user` box with `about.kind: permission` is open, as for `question` | As for `question`; also the end of the session named in `about` | `mail.dismiss` |
| `failed_delivery` | mailbox | The mailbox has an overdue message (mailbox.md); the box of an ended session never does | The recipient's `mail.ack`, or the session ending | — |
| `failed_send` | action | The action is `failed` | `outbox.retry` or `outbox.discard` | `outbox.retry` |
| `backup` | — | No backup, or the last is older than `backup.warn_after_days` | `backup.create` | `backup.create` |
| `storage` | — | The last size report is above `storage.warn_size_gb` | A size report below it | `storage.compactHistory` |
| `plugin` | plugin | The plugin is enabled in the configuration (a host or runtime the user selected, or an id in `plugins:`) and is `failed` or `disabled` (plugins.md). A plugin the user has not enabled is not an item | The plugin reaching `ready` | `plugin.restart` (failed) or `plugin.enable` (disabled) |
| `schedule` | scheduler entry | The entry is enabled, its latest run failed or timed out, and its run of consecutive failures has reached 3 (scheduler.md, "Failure streaks"). `text`: `Schedule <entry> has failed <n> times in a row since <time>; last error: <message>`, the message cut at 200 characters | The entry's next `ok` run | `schedule.run` |
| `proposal` | proposal | The config proposal is `proposed` (proposals.md) | Apply or reject | `config.applyProposal` |

`text` is one plain sentence naming the entity, for example "Approve comment on example-org/app#412". A `permission` item's text is `Permission needed: <session name>: <about.command>`, on one line. Items are ordered by kind as listed, then oldest first.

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
NY-10. Given two questions to the user, when the user answers the second with `reply_to`, then only the first is still a `question` item.
NY-11. Given a question, when the user calls `mail.dismiss` with a note, then an `answer` with `reply_to`, `data.resolution: dismissed` and the dismissal body is in the asker's box and the item is gone; a second `mail.dismiss` is refused `conflict`, and an agent calling it is refused `forbidden`.
NY-12. Given a question with `about` naming a worker, then `board.show` has a `permission` item, not a `question` item, with text `Permission needed: <worker name>: <command>`; when the user denies it, then the answer has `decision: deny` and the `about`, and the item is gone; `decision: deny` on a question without `about` is refused `invalid`.
NY-13. Given a job orchestrator's question, then another session's `mail.withdraw` is refused `forbidden`; the asker's withdraws it with a `notice` to `user` carrying `data.resolution: withdrawn` and the reason; after the lease moves, the new holder may withdraw the asker's other question; withdrawing a closed question is refused `conflict`.
NY-14. Given an open permission item about a worker and a plain question, when the worker's session is released, then the server writes the withdrawal `notice` "The worker session ended." for the permission, the `permission` item is gone, and the question is still an item.
NY-16. Given a scheduler entry whose last 3 runs failed, then `board.show` has one `schedule` item naming the entry, 3, the first failure's time and the last error; a 4th failure changes the count in its text and adds no item; after an `ok` run it is gone.
NY-15. Given a question acknowledged by the `user` box cursor and never answered, then it is not an item, `mail.dismiss` is refused `conflict`, and its `resolution` is null.
