# Sessions, runs and chat

## 1. Sessions and runs

Route `#/sessions`, with optional filters `?job=<id>`, `?state=live`. Data: `session.list {job?, state?, role?}` (each item carries its `lease`, `unacked` and `delivery_overdue`) and `run.list {job?}`.

### 1.1 Wireframe

```
┌ Sessions   State [live ▾]  Job [any ▾]                                       ┐
├ Roles ───────────────────────────────────────────────────────────────────────┤
│ orchestrator          held by 01JQ7Y · live · host-orca · since 08:02        │
│ job_orchestrator:node22  held by 01JQ8A · live · host-orca · since 09:40     │
├ Sessions ────────────────────────────────────────────────────────────────────┤
│ Id        Role              Job      Run  State   Host       Started  Unread  │
│ 01JQ7Y…   orchestrator      —        —    live    host-orca  08:02    0       │
│ 01JQ8A…   job_orchestrator  node22   —    live    host-orca  09:40    0       │
│ 01JQ8M…   worker            node22   4    live    host-orca  10:50    1  [Release] │
│ 01JQA1…   reviewer          —        —    live    host-orca  10:52    0  (3W1Z6Y0D) │
│ 01JQ5C…   worker            parser…  2    lost    host-orca  Tue       0  [Release] │
│ ⚠ 01JQ8M: a message is overdue (not acknowledged for 15 min)                  │
├ Runs ────────────────────────────────────────────────────────────────────────┤
│ Job     Run  Status   Tier     Session  Created  Ended   Result               │
│ node22  4    running  deep     01JQ8M   10:50    —       —                    │
│ node22  3    done     default  01JQ80   10:02    10:41   done   [Brief][Report] │
└──────────────────────────────────────────────────────────────────────────────┘
```

### 1.2 Data shown

| Field | Source | Notes |
|---|---|---|
| Roles | Sessions whose `lease` is not null: `orchestrator` or `job_orchestrator:<job>`, the holder, its `state` | A role with no live holder shows "no live holder" in `--px-warn` |
| Session id | `id`, short form | Full id on hover and in a Copy button |
| Role | `role`: `orchestrator`, `job_orchestrator`, `worker`, `poll`, `reviewer` | The reviewer row names the action it reviews (`action`, short id, linked to the approval view) |
| Job, Run | `job` and `run` | Linked to the card popup and the run's brief. The Run cell reads `<run> · interactive` or `<run> · yolo` for a session of a run whose `mode` (from `run.list`) is `interactive` or `yolo`; a `standard` run shows the run id alone |
| State | `state`: `starting`, `live`, `ended`, `lost` | `lost` in `--px-warn` |
| Host | `host`, the host plugin id | `host_ref` is opaque and is not shown |
| Started | `started`, and `ended` for ended sessions | |
| Unread | `unacked`: messages in the session's box (and its role box, for a lease holder) after the acknowledged position | A session with `delivery_overdue` true shows "a message is overdue (not acknowledged for <delivery.overdue_after>)" in `--px-danger`, followed by the controls Read and Mark read for `session:<id>` (§1.5) |
| Runs | `run.list`: `job`, `run`, `status` (`planned`, `running`, `done`, `partial`, `failed`, `abandoned`), `tier`, `mode`, `session`, `created`, `ended`; the report's `result` from `run.show {job, run}` on demand | |

The default filter is `state=live`; "All" shows ended and lost sessions as `session.list` returns them.

The server wakes a recipient of an unacknowledged message at 1, 5 and 15 minutes, then re-notices it at the interval the mailbox behaviour sets (`behaviour/mailbox.md`, Wake-ups; `core:delivery`). The page has no retry control. A message that stays unacknowledged beyond `delivery.overdue_after` is the needs-you item `failed_delivery`, which opens this view; its text says how often the box was re-sent (`README.md` §3.1).

### 1.3 Actions

| Action | Shown when | Command | Confirm |
|---|---|---|---|
| Release | Session `live` or `lost`, role `worker` or `poll` | `session.release {session}` | "End session 01JQ8M (worker, node22 run 4)? Its worktree is kept." (`children` is `keep`.) |
| Open brief, report | Run row | `run.show {job, run}`: read-only Markdown in the view | none |
| Open card | Job cell | `#/card/job:<id>` | none |

Coordinator sessions (orchestrator, job orchestrator) have no Release button in v1: ending a coordinator is a host action, and takeover is a lease change made by the new session (`session.takeover`).

The `orchestrator` role row has the button **Start orchestrator** while no live session holds the role (the same button and states as in the chat panel, §2.5).

### 1.5 Reading a mailbox

The overdue line of a session and each `failed_delivery` tile of the For your attention row carry two controls for the mailbox (`session:<id>` or `role:<name>`):

- **Read** opens `#/mailbox/<box>`, a popup (`README.md` §2). It lists `mail.read {box, include_acked: false}` in seq order: for each message the sender, kind, subject, age and body. A body is external content: it is shown as text inside a box headed "External content from <sender>", never as HTML. The popup has Mark read and, with no unread message, reads "No unread messages."
- **Mark read** calls `mail.ack {box, upto}` with the highest `seq` listed, with no confirm (as "Mark all read" in the chat panel), then toasts "Marked read: <box>". Used on a row or line, it first calls `mail.read {box, include_acked: false}` for that seq. A box with no unread message is not acknowledged. The needs-you item and the overdue line go on the next `board.show` or `session.list`.

The user credential may read and acknowledge any mailbox (`behaviour/mailbox.md`, the box rule).

### 1.4 States

Empty (no live sessions): "No agent sessions are running. Start the orchestrator in your agent host." When the host plugin is disabled (`plugin.list`), the view shows "Host plugin <id> is disabled. See Settings > Plugins." above the table, and states come from the registry only.

## 2. Orchestrator chat panel

A side panel (`README.md` §4), toggled by the header Chat button or `c`. The user's messages are of kind `chat` in the box `role:orchestrator`; the orchestrator's replies and sessions' questions are in the box `user`. Data: `mail.read {box: role:orchestrator, include_acked: true, limit: 50}` and `mail.read {box: user, include_acked: true, limit: 50}`, merged by `created`. The panel shows `chat` messages from the first box, and `question`, `answer` and `notice` messages from the second.

### 2.1 Wireframe

```
┌ Chat with the orchestrator               ● 01JQ7Y live   [×] ┐
├──────────────────────────────────────────────────────────────┤
│                        Load earlier                          │
│ You · 10:40                                                  │
│ Start a worker on node22 to update the runner image.         │
│                                                  ✓ read 10:40 │
│ Orchestrator · 10:41                                         │
│ Started run 4 on node22 (tier deep).                         │
│ ┌ Question from worker 01JQ8M · node22 run 4 ─────────────┐  │
│ │ Should the runner image pin 22.4 or track 22.x?         │  │
│ │ [Reply…]                                                │  │
│ └─────────────────────────────────────────────────────────┘  │
├──────────────────────────────────────────────────────────────┤
│ [Message the orchestrator…                               ]   │
│ Words here do not approve actions unless chat approval is on │
│ for that outlet.                       [Mark all read] [Send]│
└──────────────────────────────────────────────────────────────┘
```

### 2.2 Rules

- Send (`Ctrl+Enter`, `Cmd+Enter`, or the button) calls `mail.send {to: role:orchestrator, kind: chat, body}`. `Enter` adds a line. Messages are limited to 8,000 characters; the counter appears after 7,000.
- The sender is set by the server from the credential. The page never sends a `from` field.
- Each user message shows `◌ waiting` while `acked` is false and `✓ read` once its `seq` is at or below the box's acknowledged position (`Message.acked`). A message with `delivery_overdue` on the orchestrator session also shows `✕ not read after <delivery.overdue_after>` in `--px-danger`.
- The panel header shows the orchestrator lease holder and its state (`session.list {lease: true}`, filtered to the `orchestrator` lease holder). With no live holder it shows "Orchestrator not running. Messages wait in its mailbox." and Send stays enabled.
- Messages from agents are rendered as Markdown with raw HTML disabled. A `job:<id>`, `action:<id>` or `question:<id>` reference in a message is linked to its popup, approval view or attention popup (`board.md` §3.4).
- A `question` message shows as a boxed item with the asking session, job and run. An open question (`resolution` null and not acknowledged) has Reply… and Dismiss. Reply… opens a text box labelled `Re: <subject>`; Send calls `mail.send {to: session:<id>, kind: answer, reply_to: <message id>, body}`. The reply does not acknowledge the `user` box: the answer itself closes that question, and earlier questions stay open.
- Dismiss opens a dialog "Tell the session why (optional)", then calls `mail.dismiss {id, note?}` and toasts "Dismissed: <subject>". There is no Undo; the session has already been told.
- A resolved question shows a line instead of its buttons: "Answered by you", "Dismissed by you", or "Withdrawn: <reason>", the reason being the body of the withdrawal `notice` (`reply_to` the question). Other senders are named by their `from`.
- Reply on a `question` or `permission` tile of the For your attention row, or in the attention popup (`board.md` §3.4), opens the panel, scrolls to that question, opens its reply box and focuses it. A question not among the loaded messages is fetched from the unacknowledged part of the `user` box first. When the asker has ended, so that its `session:<id>` box no longer reaches it (the asker box is a role box, `behaviour/mailbox.md` "Questions to the user"), Reply instead puts `Re: question:<id> (<subject>): ` in the main chat box and focuses it, as "Chat about this" does, so the orchestrator sees the reference; the page decides this with `session.list {id}` on the question's `from`.
- Acknowledgement is one position per box. "Mark all read" first counts the open questions shown; when there are any, it asks "Dismiss <n> open question(s)? <k> asker(s) will be told." and on "Dismiss and mark read" calls `mail.dismiss {id}` for each, then `mail.ack {box: user, upto: <last seq>}`. Cancel changes nothing. Opening the panel acknowledges nothing.
- New messages arrive through the live feed. If the panel is scrolled to the bottom when a message arrives, it stays at the bottom and the button is not shown. If it is scrolled up, it shows "New messages ↓". The button hides when the user scrolls to the bottom or clicks it.
- The draft text is kept per browser in `localStorage` (`px.chat.draft`) until sent.
- When the host plugin's `wake` capability is `none` (`host.status`), the panel header shows "Read on the orchestrator's next turn".

### 2.3 Chat approval

The panel does not approve anything itself. When the orchestrator asks "Send it?" in chat:

- If the outlet has chat approval on, the user's reply is relayed by the orchestrator through `outbox.approveFromChat`, and the approval view later shows it as in `inbox-outbox.md` §3.4. Only a session that holds the orchestrator or a job orchestrator lease may call it.
- If it is off, the orchestrator points the user at the approval view. The submit already created the needs-you item `approval`. The user's words change nothing.

### 2.4 States

| State | Shown |
|---|---|
| Empty | "No messages yet. Ask the orchestrator to start, check or explain work." |
| Loading | Three skeleton bubbles |
| Offline | Send disabled; draft kept |

### 2.5 Start and replace the orchestrator

Two buttons sit under the panel header. Both call `session.startOrchestrator`, which starts a session through the selected host and runtime.

**Start orchestrator.** Shown while no live session holds the `orchestrator` lease, next to "Orchestrator not running. Messages wait in its mailbox." (and in the Sessions view's `orchestrator` role row, §1.3). It calls `session.startOrchestrator {}`. While the call runs the label is "Starting…" and the button is disabled. A failure shows its reason in a red `role=alert` line under the button, in plain words:

| Result | Line |
|---|---|
| `unavailable` | "Could not start the orchestrator: <reason>." (for example "Orca is not running.") |
| `conflict` | "An orchestrator is already running." |
| `unsupported` | "The selected host cannot start sessions. Open one yourself and run plexus session register --role orchestrator." |
| `invalid`, `usage` | "Could not start the orchestrator: <message>" |
| anything else | "Could not start the orchestrator. See the server log." |

A success needs no message: the button goes away when the `session.` and `lease.` events show a live holder.

**New orchestrator session.** Shown while a session holds the lease. It opens a confirm dialog "The current orchestrator will be asked to write its hand-over, then a new session will take its place. The old session keeps running until you close it." with Replace orchestrator and Cancel. Replace calls `session.startOrchestrator {replace: true}` and shows progress under the button:

1. "Asking the current orchestrator to hand over, then starting the new session… This can take up to 90 seconds." while the call runs;
2. "New session started. Waiting for it to take over…" when it returns;
3. "New orchestrator took over. You can close the old session." when the new session holds the lease.

A result with `stale_state` true adds the warning "The old session did not write a hand-over; the new one may be missing recent state." A `conflict` reads "A replacement is already starting."; other errors read as for Start orchestrator, and the button stays usable. The page never stops the old session.

## 3. Acceptance scenarios

UX-sessions-chat-01. Given no live sessions, then the view reads "No agent sessions are running. Start the orchestrator in your agent host."
UX-sessions-chat-02. Given a role with no live holder, then its row shows "no live holder" in `--px-warn`; given `delivery_overdue`, then the session row shows the overdue text in `--px-danger`.
UX-sessions-chat-03. Given a live worker, when Release is confirmed, then `session.release` is called and the confirm said the worktree is kept; coordinator rows have no Release.
UX-sessions-chat-04. Given a disabled host plugin, then the view shows "Host plugin <id> is disabled. See Settings > Plugins."
UX-sessions-chat-05. Given a chat message sent with `Ctrl+Enter`, then `mail.send` carries `to`, `kind: chat` and `body` and no `from`; `Enter` adds a line.
UX-sessions-chat-06. Given a sent message, then it shows `◌ waiting` until its `seq` is acknowledged, then `✓ read`.
UX-sessions-chat-07. Given two `question` messages, when the user replies to the second, then `mail.send` answers with `reply_to`, no `mail.ack` is called, the second shows "Answered by you" and the first still offers Reply…; opening the panel acknowledges nothing.
UX-sessions-chat-08. Given agent text with raw HTML, then it is shown as text, not rendered.
UX-sessions-chat-09. Given no orchestrator lease holder, then the header says messages wait in its mailbox and Send stays enabled.
UX-sessions-chat-10. Given a draft and a reload, then the draft is still in the text box.
UX-sessions-chat-11. Given no lease holder, then the chat panel offers Start orchestrator; a failed start shows its reason in a line under the button, and a successful one hides the button.
UX-sessions-chat-12. Given a session that holds the lease, then Start orchestrator is not offered.
UX-sessions-chat-13. Given no lease holder, then the Sessions view's `orchestrator` role row offers Start orchestrator.
UX-sessions-chat-14. Given a session that holds the lease, then the panel offers New orchestrator session: it confirms in plain words, shows the progress texts of §2.5, the stale-state warning when the result has it, and that the new session took over.
UX-sessions-chat-15. Given a failed replace, then its reason shows and the button stays usable.
UX-sessions-chat-16. Given a session with `delivery_overdue`, then its line has Read, which opens a popup listing the box's unread messages as text, and Mark read, which calls `mail.ack {box: session:<id>, upto}`; a message body with raw HTML is shown as text.
UX-sessions-chat-17. Given a message arriving while the list is scrolled to the bottom, then it scrolls into view and "New messages ↓" is not shown; given one arriving while the list is scrolled up, then the button shows, and it hides when the user scrolls to the bottom or clicks it.
UX-sessions-chat-18. Given an open question and one withdrawn, then the withdrawn one shows "Withdrawn: <reason>" and no buttons; Dismiss on the open one asks for a note, calls `mail.dismiss {id, note}`, toasts "Dismissed: <subject>" and the question then shows "Dismissed by you".
UX-sessions-chat-19. Given three open questions from two sessions and one answered, when the user presses Mark all read, then the confirm reads "Dismiss 3 open questions? 2 askers will be told."; Cancel calls nothing; confirming calls `mail.dismiss` for the three, then `mail.ack` to the last seq.
UX-sessions-chat-20. Given a needs-you `question` whose message is not among the panel's loaded messages, when the user presses Reply on its For your attention tile, then the panel fetches it, shows it with its reply box open, and focuses the box.
UX-sessions-chat-21. Given a question whose asker session has ended, when the user presses Reply on its tile or in its attention popup, then the main chat box holds `Re: question:<id> (<subject>): ` and has focus, and no reply box opens; a `question:<id>` in a chat message links to `#/attention/<id>`.
UX-sessions-chat-22. Given a live worker of an interactive run, one of a yolo run and one of a standard run (`run.list` `mode`), then the Run cells read `4 · interactive`, `5 · yolo` and `6`.
