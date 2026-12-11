# Mailbox delivery

Every message is a row in one mailbox. A host wake-up only prompts the recipient to read; it never carries the message. A message is acknowledged when its `seq` is at or below its mailbox's cursor. Nothing else about delivery is stored as state.

## Mailboxes

| Address | Read by |
|---|---|
| `user` | The user, in the dashboard header and the tray. |
| `role:orchestrator` | The session holding the `orchestrator` lease. |
| `role:job_orchestrator:<job-id>` | The session holding the `job_orchestrator:<job-id>` lease. |
| `session:<id>` | That session. |

A role mailbox keeps its messages and its cursor when the lease moves. A new holder reads from the cursor (runs-sessions.md, "Role leases").

## Messages

The data specification (`state.md` section 2.1) defines the fields and the six kinds: `chat`, `request`, `question`, `answer`, `notice`, `worker_done`. `seq` is strictly increasing per mailbox. The server sets `from` from the caller's credential (auth.md).

| Kind | Who may send it |
|---|---|
| `chat`, `request` | The user only. |
| `question`, `answer`, `notice` | Any caller with effect `local`, and the server. |
| `worker_done` | The server only, at `session.done` (runs-sessions.md). |

Any other sender is refused `forbidden`. An `answer` must carry `reply_to`. An `answer` whose `reply_to` names a `request` sets that request's `resolved_at` in the same transaction; until then the request's job shows it as pending. A request has no other resolution.

News the server sends about an entity is a `notice` with the entity field set: `action` for action news (actions.md), `session` for session news (runs-sessions.md), `data.items` for new inbox items (intake.md), `data.proposal` for a proposal decision (proposals.md).

## Questions to the user

A `question` in the `user` box is **open** while both hold:

1. no message has `reply_to` equal to its id, and
2. its `seq` is above the `user` box's cursor.

Rule 2 keeps a question acknowledged by cursor closed. Rule 1 is how each question closes on its own; acknowledging the box is no longer needed to close it.

A question to `user` may carry `about: {kind: "permission", session, host?, dispatch?, prompt?, command}`, stored as the message's `data.about`. It is then a host permission prompt of `session` (for example an Orca Allow/Deny prompt relayed by the orchestrator), and needs-you shows it as kind `permission` (needs-you.md). `about` on any other kind, or on a question to another box, is refused `invalid`; an `about` whose `session` does not exist is refused `not_found`.

| Who | How | Message written |
|---|---|---|
| The user replies | `mail.send {to: <asker box>, kind: answer, reply_to: id, body}` | That answer |
| The user dismisses | `mail.dismiss {id, note?}` | `answer` to the asker box, from `user`, `reply_to: id`, `data: {resolution: "dismissed"}`, body `The user dismissed your question "<subject>" without answering.`, followed by ` Note: <note>` when a note is given. The subject is the question's `subject`, else the first line of its body |
| The user denies a permission | `mail.dismiss {id, decision: deny, note?}` | As dismissed, with `data: {resolution: "dismissed", decision: "deny", about}` and body `The user denied the permission prompt. Relay it with orca orchestration deny.`, followed by ` Note: <note>` when given |
| The asking session | `mail.withdraw {id, reason}` | `notice` to `user`, from the caller, `reply_to: id`, `data: {resolution: "withdrawn"}`, body `reason` |
| The server | The session named in `about` ends (`session.release`, or reconciliation ending it; not `lost`) | For each open question whose `about` names that session: a `notice` to `user` from `server`, `reply_to: id`, `data: {resolution: "withdrawn"}`, body `The worker session ended.`, in the transaction that ends the session |

The **asker box** is the rule of actions.md "Messages to the drafter", applied to the question's `from` and `job`: `session:<id>` while that session is `starting`, `live` or `lost`; else `role:job_orchestrator:<job>` when that lease is held; else `role:orchestrator`. A dismissal therefore reaches someone after the asker ended.

`mail.withdraw` is allowed to the session that sent the question, and to the session that now holds the role lease the sender's role names (`orchestrator`, or `job_orchestrator:<job>` for a job orchestrator). Any other caller is refused `forbidden`. `mail.dismiss` and `mail.withdraw` on a message that is not a question in the `user` box are refused `invalid`, and on a question that is no longer open, `conflict`.

`mail.read` returns on a question `resolution` (`answered`, `dismissed`, `withdrawn`, or null while no message replies to it) and `resolved_by` (the `from` of the first message that replies to it). Both are null on other kinds. A reply that is not a dismissal or withdrawal counts as `answered`.

When `mail.read` returns a message to the agent or reviewer credential and its `from` is not `user` or `server`, its `body` is wrapped as the API specification states (README section 4.4).

## Commands

| Command | Effect | Rule |
|---|---|---|
| `mail.send {to, kind, subject?, body, job?, run?, action?, reply_to?, about?}` | local | `to` must be a valid address. A `session:<id>` address must name a session that is `starting` or `live`; otherwise `conflict`. A role address is valid with or without a holder. `about` only on a question to `user` ("Questions to the user"). |
| `mail.read {box?, include_acked?}` | read | Default box: the caller's session box for an agent, `user` for the user. Returns messages after the cursor unless `include_acked`. An agent reading a box other than its own session box or a role box whose lease it holds is refused `forbidden`. Reading never acknowledges. |
| `mail.ack {box?, upto}` | local | Cursor becomes `max(cursor, upto)`. `upto` above the box's highest `seq`: `invalid`. Same box rule as `mail.read`. |
| `mail.dismiss {id, note?, decision?}` | user | Closes an open question to the user without an answer and tells the asker ("Questions to the user"). |
| `mail.withdraw {id, reason}` | local | Closes an open question the caller's session asked, or one asked by the session whose role lease the caller now holds, and tells the user why. The user is refused `forbidden`. |

The user acknowledges the `user` box the same way, by cursor. Needs-you items are not messages and are never acknowledged (needs-you.md).

## Wake-ups

`core:delivery` runs every minute. For each mailbox with unacknowledged messages it decides whether to wake the recipient.

| Recipient | Wake |
|---|---|
| `session:<id>`, session `live`, host `wake: live` | The host plugin's `send` to that session. |
| Role box with a `live` holder on a `wake: live` host | The host plugin's `send` to the holder. |
| Host `wake: none`; role box without a holder; session `starting` or `lost` | No wake. The recipient reads on its next turn. |
| `user` | No host call. The dashboard and tray read it through the SSE feed. |

Rules:

1. Wakes are due 1, 5 and 15 minutes after the oldest unacknowledged message, until the cursor covers it. From 15 minutes on, with re-notices on (`delivery.renotice_after`, default `15m`), `core:delivery` sends one coalesced re-notice per box (the session's own box and each role box it holds) every `delivery.renotice_after` after the box's last wake, while the recipient is `live` on a `wake: live` host. A message counts toward at most `delivery.renotice_max` re-notices (default 8), and they stop when the cursor covers the box. With `delivery.renotice_after` `0` or `null`, re-notices are off and a wake is due every 30 minutes after the 15-minute one.
2. One wake covers every unacknowledged message of the recipient. Its text is fixed: `You have <n> unread Plexus messages. Run: plexus mail read`. It must not contain any subject or body. A re-notice has its own fixed text, again without subject or body: `You have <n> unacknowledged message(s) in <box> (<k> <kind>, ...). Read your mail now and acknowledge each one you handle.`
3. A wake is also attempted at once after the transaction that inserts a message, unless the host's `completion_push` covers it (runs-sessions.md, `session.done`).
4. Each attempt appends one `deliveries` row `{message_id, attempt, channel, at, outcome, error?, next_at}`; a re-notice appends one row for each message it covers, with `at` later than 15 minutes after that message. A failed attempt records event `delivery.failed`. An attempt never changes the message.

## Overdue

A message is **overdue** when it is unacknowledged and older than `delivery.overdue_after` (15 minutes). This is computed on read, never stored.

An overdue message in a session or role box:

1. appears in needs-you as one `failed_delivery` item per mailbox (needs-you.md);
2. counts in `/health` `deliveries`;
3. is a finding of doctor check `delivery`.

When a box with overdue mail was re-noticed, the `failed_delivery` text and the `delivery` finding for it end with ` (re-sent N times, last YYYY-MM-DD HH:MMZ)`, where N is the number of distinct wake times later than 15 minutes after their message and the time is UTC.

It stops being overdue when the cursor covers it, or when the box is a `session:<id>` box whose session is `ended`. A message is never overdue in a `session:<id>` box whose session is `ended`, whatever its age. Messages in an ended session's box stay readable, and the user may read and acknowledge any box.

## Events

`message.created {message_id, mailbox, kind}`, `message.acked {mailbox, acked_seq}`, `delivery.failed {message_id, mailbox, kind, attempt, error}`.

## Acceptance scenarios

MB-01. Given a live session on a `wake: live` host, when a message is sent to it, then the host plugin's `send` is called once with the fixed text and one `deliveries` row with outcome `ok` exists.
MB-02. Given any wake, then its text contains neither the subject nor the body of any message.
MB-03. Given three unacknowledged messages for one session, when `core:delivery` runs, then one wake is sent and it says 3.
MB-04. Given a `wake: none` host, when a message is sent, then the host plugin's `send` is not called and the message is readable with `mail.read`.
MB-05. Given re-notices off (`delivery.renotice_after: null`), an unacknowledged message at 10:00 and wakes that fail, then attempts happen at 10:00, 10:01, 10:05, 10:15, 10:45 and 11:15, each with a `deliveries` row and a `delivery.failed` event.
MB-06. Given a message unacknowledged for 15 minutes, then `board.show` has one `failed_delivery` item for its mailbox and `/health` counts it; after `mail.ack` covers it, the item is gone and no wake follows.
MB-07. Given messages seq 1–5, when the recipient acks 3, then `mail.read` returns 4 and 5; `mail.ack upto: 2` afterwards leaves the cursor at 3.
MB-08. Given a role box with cursor 7, when the lease moves to a new session, then that session's `mail.read` returns seq 8 onward.
MB-09. Given a session calling `mail.send` with kind `worker_done`, `chat` or `request`, then each is refused `forbidden`.
MB-10. Given a message from a session, when another session reads it, then its body is inside an `<external>` envelope; a message from `server` is not wrapped.
MB-11. Given `mail.ack` with `upto` above the highest seq, then it is refused `invalid`.
MB-12. Given a role with no holder, when a message is sent to it, then no wake happens, it becomes overdue after 15 minutes, and the next holder reads it.
MB-13. Given a `request` message, when an `answer` with that `reply_to` is sent, then the request's `resolved_at` is set in the same transaction.
MB-14. Given `mail.send` to an ended session, then it is refused `conflict`.
MB-15. Given an `answer` without `reply_to`, then it is refused `invalid`.
MB-16. Given a message unacknowledged for 15 minutes in a session's box, when that session ends, then `board.show` has no `failed_delivery` item for the box, the `overdue` count in `/health` `deliveries` and the doctor `delivery` check no longer count it, and `mail.read` on the box still returns the message.
MB-17. Given `mail.send` with `about` on a `notice`, or on a `question` to a box other than `user`, then it is refused `invalid`; given an `about` whose `session` does not exist, then it is refused `not_found`.
MB-18. Given four questions to `user`, one left open, one answered, one dismissed and one withdrawn by its asker, then `mail.read` gives `resolution` null, `answered`, `dismissed` and `withdrawn`, with `resolved_by` null, `user`, `user` and `session:<asker>`; a `notice` has `resolution` null.
MB-19. Given two questions from a session that has ended, when the user dismisses the first while the job orchestrator lease is held, then the answer goes to `role:job_orchestrator:<job>`; when the user dismisses the second after the lease is freed, then it goes to `role:orchestrator`.
MB-20. Given an acknowledged answer older than `mail_days` that replies to an unacknowledged question, then retention keeps it; once the question is acknowledged, retention deletes both.
