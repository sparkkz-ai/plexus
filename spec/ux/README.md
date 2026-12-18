# Plexus dashboard and tray app: UX specification

This specification defines the dashboard web page and the tray app. It adds detail the design document leaves open and does not repeat it. Where this file and the design document differ, the design document wins and the difference is a defect in this file. The API specification owns command, argument, result, entity and error names; the data specification owns files, config keys, zones, enums and the events catalogue (`../README.md` lists every owner). This specification uses their names and does not define its own.

| File | Covers |
|---|---|
| `README.md` (this file) | Conventions, information architecture, header and needs-you, command links, global states, live updates, keyboard, accessibility, mobile, themes, spec decisions, commands used |
| `board.md` | Board rows and sections, the To triage strip, ordering, drag and drop, filters, labels; the card at tile, popup and file-link level |
| `inbox-outbox.md` | Inbox; outbox; the approval view |
| `sessions-chat.md` | Sessions and runs view; orchestrator chat panel |
| `settings.md` | Settings tabs; plugin settings and sign-in; doctor; sign-in and pairing; first-run setup |
| `proposals.md` | Config proposals: list, diff view, approve and reject, auto mode |
| `contributions.md` | Dashboard contribution points `cardRenderer` and `action` |
| `tray.md` | Tray app on macOS and Windows: icon, menu, windows, keeping it running |
| `schemas/card-model.schema.json` | The card model every renderer receives (same as the API's `CardModel`) |
| `schemas/board-config.schema.json` | The `board` settings key (rows with sections, and the legacy work columns) |

## 1. Conventions

- **Normative words.** "Must" is a requirement a test can check. "May" is permitted, not required.
- **Commands.** Every datum and every action names the registry command that supplies or performs it, written `name` (for example `job.move`). The page reaches a command as the design's Assumptions state: `GET /api/q/<command>` for effect `read`, `POST /api/cmd/<command>` for any other effect. The API specification owns arguments and results; this specification names only the fields the UI uses. Section 14 lists every command the UI calls.
- **Credential.** The page holds the user credential as the cookie `plexus_session` from pairing. Every `/api` request it makes must carry the header `X-Plexus-Client: dashboard`. The page never holds the agent, session or reviewer credential. The tray sends `X-Plexus-Client: tray` with the user token as a bearer token.
- **Errors.** Every failed command returns the shared error shape `{code, message, details?}` with `code` one of `usage`, `not_found`, `conflict`, `invalid`, `forbidden`, `unsupported`, `unavailable`, `internal`. Section 8 maps each code to what the page shows.
- **Revisions.** `rev` on an entity is opaque. The page compares it for equality only and sends it back as `expect_rev` on edits (section 10).
- **Ids.** Action, inbox, event, message and session ids are ULIDs. The UI shows the short form, the last 8 characters (`01JQ9C4RXT2M8B5K7Q3W1Z6Y0D` is shown as `3W1Z6Y0D`). Hover or focus shows the full id. Job ids are slugs and proposal ids are shown in full.
- **Times.** Shown in the browser's time zone. Within 24 hours: relative (`4 min ago`, `3 h ago`). Older: `3 Mar 10:41`. Older than the current year: `3 Mar 2026`. The full ISO time is the element's `title` and `datetime`.
- **Untrusted text.** All text from cards, reports, inbox items, actions, proposals and chat is rendered as text, or as Markdown through the pinned Markdown renderer with raw HTML disabled. Links open in a new tab with `rel="noopener noreferrer"`. No content may run script.
- **Files.** The page never reads or writes a file. It shows a file as a link that calls `file.open` (`board.md` section 3.3). The config folder and the data folder are the data specification's zones; the page names the zone of every file link.

## 2. Information architecture

The dashboard is one plain web page served by the server at `/`, for any browser and for an embedded browser pane in an agent host; the tray's app window loads the same page (U18). It uses hash routes, so the server serves one file for every screen.

```
┌ Header (always) ─────────────────────────────────────────────────────────────────────────────┐
│ Plexus  Last updated 10:42:07  [Board] [Inbox 3] [Sessions]                                   │
│                    ⚑ 4  Project [All ▾]  Theme [System ▾]  [Refresh]  [Chat]  ⚙  ● Live      │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
  #/board            Board (default)
    #/card/<card-id>   Card popup, over the current screen
  #/inbox            Inbox list
  #/outbox           Outbox history
    #/action/<id>      Approval view, a popup over the current screen
  #/sessions         Sessions and runs
    #/mailbox/<box>    A mailbox's unread messages, a popup over the current screen
  #/needs-you        Redirects to #/board?attention=1: the Board, with the For your attention row open
    #/attention/<id>   Attention popup: a question or permission, over the current screen
  #/settings/<tab>   Settings: policy | plugins | credentials | storage | backup | doctor | board | proposals | appearance
    #/proposal/<id>    Config proposal view, a popup over the current screen
  #/cmd/<command>    Command link: confirm view for a user command
  #/setup            First-run setup
  Chat panel         Side panel, toggled on any screen; state kept per browser
/signin              Sign-in screen (served when the request has no valid cookie)
/pair?code=…         Pairing link target; exchanges the code, then redirects to /
```

| Screen | Reached from | Spec |
|---|---|---|
| Board | Header tab; default route | `board.md` §1 |
| Card popup | Click or Enter on a tile; link `#/card/<id>` | `board.md` §3.2 |
| Inbox | Header tab; the To triage strip on the board | `inbox-outbox.md` §1 |
| Outbox history | The link "Outbox history" in the For your attention bar and footer; key `g o`; link `#/outbox` | `inbox-outbox.md` §2 |
| Approval view | Outbox history row; For your attention tile; tray "Open in dashboard"; card popup action row; link `#/action/<id>` (a popup over the screen it was opened from, over the Board when the link is opened directly); the tray's window mode is a page, not a popup | `inbox-outbox.md` §3 |
| Sessions | Header tab; popup Sessions section | `sessions-chat.md` §1 |
| Mailbox popup | The Read link of a `failed_delivery` tile and of an overdue session line; link `#/mailbox/<box>` (a popup over the screen it was opened from, over the Board when the link is opened directly) | `sessions-chat.md` §1.5 |
| For your attention row | Header flag `⚑ n`; key `n`; link `#/board?attention=1`; link `#/needs-you` (redirects) | `board.md` §1.2.1, §3 |
| Attention popup | A `question` or `permission` tile; link `#/attention/<message id>` (a popup over the screen it was opened from, over the Board when the link is opened directly) | `board.md` §3.4 |
| Chat panel | Header "Chat"; key `c`; Reply on a `question` tile or in the attention popup | `sessions-chat.md` §2 |
| Settings | Header gear; For your attention tiles that point to a tab | `settings.md` §1 |
| Config proposal view | For your attention tile `proposal`; Settings > Proposals; tray; link `#/proposal/<id>` (a popup over the screen it was opened from, over the Board when the link is opened directly); the tray's window mode is a page, not a popup | `proposals.md` §2 |
| Command link | A link the CLI prints for a user command | §2.1 |
| First-run setup | First load in a browser while a setup check is not ok; Settings > Doctor "Setup checklist" | `settings.md` §4 |
| Sign-in | Any request without a valid cookie | `settings.md` §3 |

An unknown route must show the Board with a toast "Page not found". A card, action or proposal id that does not exist must show "Not found" inside the popup or view, with a link back to the Board.

### 2.1 Command links

The CLI does not hold the user credential. The CLI form of a `user` command prints a link `http://127.0.0.1:<port>/#/cmd/<command>?<args>` (API `cli.md` section 3). The link carries no credential, token or pairing code.

The route `#/cmd/<command>` shows a confirm view:

```
┌ Back up the data and config folders ──────────────────────────────┐
│ backup.create                                                     │
│ dir  [/Volumes/Backup                    ]                        │
│ ☑ include attachments                                             │
│                                       [Cancel]  [Run]             │
└───────────────────────────────────────────────────────────────────┘
```

- The view shows the command's summary and a form for its arguments, generated from the command's input schema (`registry.list`) and filled from the link's query string. Required arguments the link lacks are asked for. `secret.set` is asked for its value here; the link carries only the name.
- For `package.add`, the view first calls `package.inspect` and shows the plan (`settings.md` §1.2). For `config.applyProposal`, it first shows the proposal (`proposals.md`). For `storage.compactHistory`, it first runs the dry run and shows the result. The confirm hash comes from that plan or proposal.
- The command runs only when the user clicks Run. A link never runs a command by itself, and a page without a valid cookie shows the sign-in screen first.
- The result replaces the form: the command's result for a person, or the error by section 8. The view then links to the screen where the change shows.
- A command whose effect is not `user` is refused: "This command does not need a link."

## 3. Header

```
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Plexus  Last updated 10:42:07  Board  Inbox(3)  Sessions                                       │
│                    ⚑ 4  Project [All ▾]  Theme [System ▾]  [Refresh]  [Chat]  ⚙  ● Live      │
│ ⚠ No backup yet. [Back up now] [Dismiss for today]                                           │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

| Element | Data (command) | Rule |
|---|---|---|
| Title | "Plexus", linking to `#/board` | |
| Last updated | The time of the last refetch of the open screen, `hh:mm:ss` | |
| Tabs | Board, Inbox, Sessions | The current tab is outlined (`aria-current="page"`). There are no Outbox and Needs you tabs: the For your attention row (`board.md` §1.2.1) holds both, and Outbox history is linked from it. |
| Inbox count | `inbox.list` with `status: new`, count | Hidden at 0 |
| Needs-you flag `⚑ n` | `board.show`, `needs_you` | A link to `#/board?attention=1`: the Board with the For your attention row expanded and scrolled into view. `n` is the number of items. Colour `--px-danger` when any item has severity `error`, `--px-warn` otherwise. Hidden at 0. |
| Project select | The open jobs of type `project` on the board | Board only; sets the Board's Project filter (`board.md` §1.5). Hidden when no project exists. |
| Theme select | System, Light, Dark (stored per browser, §13) | |
| Refresh | Reloads the open screen, the counts, the board and the chat, then runs the integration polls (§3.2) | |
| Chat | Toggles the chat panel (`sessions-chat.md` §2) | |
| Settings | Link to `#/settings/policy` | |
| Connection dot | Live feed state (§9) | `● Live`, `◌ Reconnecting`, `○ Offline` |
| Banner | `needs_you` items of kind `backup` or `storage` | At most one banner; `storage` before `backup` |

### 3.1 Needs-you items

`board.show` returns `needs_you`: items `{kind, id, text, command}`. The server derives them from state on every call; there is no notification record and nothing to acknowledge. An item disappears when the state that produced it changes.

The For your attention row of the Board (`board.md` §1.2.1) shows them: `approval` and `failed_send` in its Outbox section, every other kind in its Needs you section, one tile each (`board.md` §3.1). The header flag counts them. The route `#/needs-you` redirects to `#/board?attention=1`. With no items the row's bar reads "Nothing needs you". The "Group title" column below names each kind in the tray and in the accessible names of the tiles.

| `kind` | Item | Severity | `id` | Group title | Opens | Inline action | Clears when |
|---|---|---|---|---|---|---|---|
| `approval` | A `submitted` action with `awaiting: user` (the mode is ask, or a reviewer did not start or did not decide in time) | warn | Action id | Approvals | "Review": the approval view | — | The action leaves `submitted` or `awaiting` changes |
| `failed_send` | An action in state `failed` | error | Action id | Failed sends | "Review": the approval view, which has Retry | — | Retry succeeds, or the action is discarded |
| `proposal` | A config proposal in state `proposed` | warn | Proposal id | Config proposals | "Review": the proposal view | — | The proposal is applied or rejected |
| `question` | An open question in the `user` box (`behaviour/mailbox.md` "Questions to the user") | warn | Message id | Questions | — | "Reply": opens the chat panel at the question with its reply box open and focused (`sessions-chat.md` §2.2); "Dismiss": a dialog asks "Tell the session why (optional)", then `mail.dismiss {id, note?}` and the toast "Dismissed: <text>" | The question is answered, dismissed or withdrawn, or the user acknowledges the box past it |
| `permission` | An open question with `about.kind: permission`: a worker's host permission prompt, relayed by its orchestrator | warn | Message id | Permissions | — | "Reply" and "Dismiss" as for `question`; "Deny…": the same dialog, then `mail.dismiss {id, decision: deny, note?}` and the toast "Denied: <text>". Allow is given in the host (Orca), not here | As for `question`, or the worker's session ends |
| `failed_delivery` | A mailbox with a message not acknowledged within `delivery.overdue_after` (one item per mailbox; not the box of an ended session) | error | Mailbox (`session:<id>` or `role:<name>`) | Overdue messages | "Open": the Sessions view | "Read": the mailbox popup (`sessions-chat.md` §1.5); "Mark read": `mail.read {box}` then `mail.ack {box, upto}` | The box's cursor covers the message, or its session ends |
| `plugin` | A plugin failed, or disabled after crashes | error | Plugin id | Plugins | "Open": Settings > Plugins | "Restart" (`plugin.restart`) when the item's `command` is `plugin.restart`, "Enable" (`plugin.enable`) when it is `plugin.enable` | The plugin is `ready` |
| `schedule` | A scheduler entry whose latest 3 or more runs failed or timed out | error | Entry id | Failing schedules | "Open": Settings > Plugins | — | The entry's next run is `ok` |
| `backup` | No backup, or the last one older than `backup.warn_after_days` | warn | none | Backup | "Open": Settings > Backup | "Back up now": the Back up now dialog of Settings > Backup (`settings.md` §1.5) | A backup succeeds |
| `storage` | The data folder above `storage.warn_size_gb` | warn | none | Storage | "Open": Settings > Storage | — | Size under the threshold |

Retry is not offered on the tile itself: `outbox.retry` carries the hash of the content the user was shown (U3), and only the approval view shows it.

The `text` of each item is a full sentence:

| `kind` | `text` |
|---|---|
| `approval` | `Approve <integration> <action>: <summary>` |
| `failed_send` | `<integration> <action> failed: <summary>` |
| `proposal` | `Review proposal <name>: <reason>` |
| `question` | The question's subject, else its body, on one line |
| `permission` | `Permission needed: <session name>: <command>` |
| `schedule` | `Schedule <entry> has failed <n> times in a row since <time>; last error: <message>` |
| `failed_delivery` | `<n> unread message is overdue in <box>.` or `<n> unread messages are overdue in <box>.`; when the box was re-noticed, ` (re-sent <k> time(s), last <YYYY-MM-DD HH:MM>Z)` is added before the final full stop |
| `plugin` | `Plugin <id> is <state>.` with `state` `failed` or `disabled` |
| `backup` | `The last backup was on <YYYY-MM-DD>.` or `No backup has been made.` |
| `storage` | `The data folder holds <n.n> GB.` |

The card's `attention` (`board.md` §2) is the shorter `Approve: <summary>`.

`backup` and `storage` items also show as the banner. A banner may be dismissed for the current day with "Dismiss for today". The dismissal is per browser (`localStorage`) and never hides the item in the For your attention row. No other item can be hidden: failed sends, failed deliveries and failed plugins are never silent.

Reminders that are due do not appear in needs-you. They show in the board's To triage strip (`board.md` §1.2).

### 3.2 Refresh

Refresh reloads the open screen and runs the integration polls. It first refetches what is on screen, then reads `plugin.list` and `schedule.list` and calls `schedule.run {id: poll:<plugin>}` for every enabled integration whose poll is not already running. While those polls run the button reads "Polling…" and is disabled and busy; it ends when none of the started polls is running, or after 130 s at most (the page asks `schedule.list` once a second). The page then refetches again, and shows an error toast `<poll id>: <reason>` for each poll that did not end `ok` (`last_error`, else `last_reason`, else the exit). A second click while it polls does nothing.

## 4. Global layout

- Desktop (width ≥ 1024 px): header, then the screen. The chat panel, when open, takes a right column 380 px wide, and the screen narrows. The card popup, the approval popup and the proposal popup are modal dialogs 720 px wide, centred, max height 90 vh.
- Tablet (640–1023 px): as desktop; the chat panel overlays the screen instead of narrowing it.
- Phone (< 640 px): see §11.

## 5. Loading, empty and error states

Every screen has these states. Tests must be able to reach each one with fake data.

| State | When | Shown |
|---|---|---|
| Loading | First fetch for the screen has not returned within 150 ms | Skeleton rows or tiles in the screen's layout; no spinner before 150 ms |
| Empty | Fetch returned no items | One sentence and, where one exists, the action that creates the first item (each screen's spec gives the text) |
| Error | Fetch failed with an error shape | The `message`, the `code`, and "Try again" which repeats the fetch |
| Offline | Server unreachable (§9) | Last data, greyed; every write control disabled with tooltip "Plexus server is not reachable" |
| Stale revision | A write returned `conflict` (§10) | The conflict dialog for that write |

## 6. Write behaviour

- Deterministic changes (move, reorder, park, done, labels, section edits, dismiss, approve, reject, retry, policy) call their command at once. The page must show the change optimistically only for moves and reorders; it must revert the change and show the error toast if the command fails.
- Changes that need judgement are sent to the orchestrator with `mail.send {to: role:orchestrator, kind: request, subject, body, job?}`. The subject card shows a pending marker from that moment (`board.md` §3.1). The card's `pending` becomes false when an `answer` whose `reply_to` is the request's id arrives; the answer is in the `user` box and shows in the chat panel.
- Every control that calls a command must be disabled while the call is in flight and must not send a second call on a second click.
- Destructive or loosening changes need a confirm dialog: done with outcome `cancelled` (an outcome `dismissed` needs none in the Done dialog; the Dismiss button on a triaged job confirms unless its type is `fyi`), reject, discard, session release, removing a package, removing a secret, any send-policy change that moves an outlet or action away from `ask`, turning on chat approval, setting `proposals.custom` to `auto`, and signing out all browsers.
- A user-effect command the page runs is run with the cookie; the user's click is the approval.

## 7. Toasts

Toasts appear bottom right (bottom centre on phones), stack up to 3, and close after 6 s, or stay until closed if they report an error. Every toast is also announced through an `aria-live="polite"` region; error toasts use `aria-live="assertive"`.

## 8. Error code mapping

| Code | Toast text pattern | Other behaviour |
|---|---|---|
| `usage`, `invalid` | "Could not save: <message>" | Field errors from `details.errors` are shown next to their fields when the form has them |
| `not_found` | "<Thing> no longer exists" | Refetch the screen |
| `conflict` | none | Conflict dialog (§10) for edits; for other writes "Changed since you opened it: <message>" and a refetch |
| `forbidden` | "Not allowed: <message>" | If the response is 401 (cookie no longer valid), go to `/signin` |
| `unsupported` | "<Plugin> does not support this" | |
| `unavailable` | "Not available: <message>. Try again later." | For a plugin timeout the toast adds the `Retry-After` time |
| `internal` | "Plexus hit an error. Request <request_id> is in the log." | |
| Network failure | none | Offline state (§9) |

## 9. Live updates

The page opens one Server-Sent Events stream at `GET /api/events` with the cookie. The stream carries no entity contents; the page refetches what it shows.

| Frame | Data | Page behaviour |
|---|---|---|
| `hello` | `{"rev": 812, "api": 1}` | First frame after a connect without `Last-Event-ID`. If `api` differs from the value the page loaded with, show the banner "Plexus was updated. [Reload]". |
| `change` | `{"rev": 813, "events": [{"type": "action.state", "job": "node22", "run": null, "session": null, "id": "01JQ9D0000000000000000000A"}]}` | Refetch by the table below |
| `reset` | `{"rev": 900}` | Events were removed by retention; refetch everything the open screen shows |

On every `change` frame the page refetches `board.show` (header, needs-you, board), at most once per second. It also refetches the open screen's data when an event's `type` touches it:

| Event type | Refetch |
|---|---|
| `job.*`, `doc.external_edit` | The open card popup (`job.show`) when `job` is its id |
| `run.*` | The open popup's runs; the Sessions view's runs |
| `session.*`, `lease.changed`, `message.created`, `message.acked`, `delivery.failed` | The Sessions view; the chat panel (`message.*`); the Board's job orchestrator tags (`session.*`) |
| `inbox.*` | The Inbox list and the To triage strip |
| `action.state` | The Outbox history list and the For your attention row's footer and tiles; the approval view when the id matches |
| `proposal.state` | The proposals list; the proposal view when the id matches |
| `policy.changed`, `plugin.state`, `package.changed`, `config.changed`, `backup.created` | The open Settings tab |
| `schedule.run`, `plugin.state` | The Board's integration health; the open plugin settings form (`settings.md` §1.2), unless it is being edited |
| `reminder.state` | Reminders in the popup and the To triage strip |

Rules:

1. Every response carries `rev`, the global revision. The page keeps the highest `rev` it has applied and ignores a result whose `rev` is lower than the one already shown for that screen.
2. On reconnect, the page sends `Last-Event-ID: <rev>`. The server replays the frames after it, or sends `reset` when it cannot.
3. Reconnect uses backoff 1 s, 2 s, 4 s, 8 s, then every 15 s. After the first failed attempt the connection dot shows `◌ Reconnecting`. After 30 s without a connection the page enters the offline state.
4. While offline, the page polls `GET /health` every 15 s; on success it reconnects the stream and refetches the open screen.
5. A cookie rejected on reconnect (HTTP 401) sends the page to `/signin`.
6. When the page becomes visible again (`visibilitychange`), it refetches the open screen, because Safari does not run handlers in hidden pages.

## 10. Stale-revision conflicts

Edits that replace content send `expect_rev` with the `rev` the page loaded: `job.setSection`, `job.setCharter`, `job.setFields`, `job.move` (when reordering), and `outbox.edit`. A `conflict` result carries `details.current_rev` and opens this dialog:

```
┌ This changed while you were editing ──────────────────────────────┐
│ "Where I am" on node22 was changed by session 01JQ8M (3 s ago).   │
│                                                                   │
│ ┌ Your text ───────────────┐ ┌ Current text ───────────────────┐  │
│ │ …                        │ │ …                               │  │
│ └──────────────────────────┘ └─────────────────────────────────┘  │
│ [Use the current text]  [Replace it with mine]  [Copy my text]    │
└───────────────────────────────────────────────────────────────────┘
```

- "Use the current text" drops the user's edit and shows the current text.
- "Replace it with mine" sends the user's text again with `expect_rev` set to `details.current_rev`, after the user has seen the current text.
- The dialog names the actor of the change from the latest event on the object (`event.list {job, limit: 1}`, `actor`).
- No write may be retried automatically after a conflict.
- Notes and work files have no revision conflict: agents and the user edit them as files (`board.md` §3.3).

## 11. Mobile width

At widths under 640 px:

- The header shows the logo, the needs-you flag, a menu button, and the connection dot. Tabs move into the menu.
- The board shows one section at a time with a horizontal switcher listing every section (`To triage · FYI · Alerts · Reviews · Tickets · …`) and swipe between them. The row bars and the integration health are hidden and every row is open, except the For your attention bar, which stays and toggles its sections; the Outbox and Needs you sections are the first two entries of the switcher while the row holds an item. Drag and drop is disabled; the tile's card menu is the only way to move or reorder.
- The card popup, the approval view, the proposal view and the chat panel are full screen.
- Touch targets are at least 44 × 44 px.
- The page must not scroll horizontally at 320 px width, except inside code blocks and diffs, which scroll within themselves.

## 12. Keyboard and accessibility

### 12.1 Shortcuts

Shortcuts are active when focus is not in a text field. `?` lists them.

| Key | Action |
|---|---|
| `g b`, `g i`, `g o`, `g s` | Go to Board, Inbox, Outbox, Sessions |
| `/` | Focus the board filter |
| `c` | Toggle the chat panel |
| `n` | Open the For your attention row on the Board (`#/board?attention=1`) |
| Arrow keys | Move focus between tiles (within a section: up and down; between sections: left and right, in the order the sections are drawn) |
| `Enter` | Open the focused tile's popup or the focused row |
| `m` | Open the focused tile's card menu |
| `Alt+↑` / `Alt+↓` | Move the focused card up or down one place (`job.move`) |
| `Alt+←` / `Alt+→` | Move the focused card to the previous or next section that takes it, by the same rules as a drop (`board.md` §1.4) |
| `e` | Open the focused card's file (`file.open`) |
| `Esc` | Close the top dialog, popup or panel |
| `Ctrl+Enter` / `Cmd+Enter` | Send in the chat panel; save the section being edited in the popup |

The approval view and the proposal view have no single-key approve. Approve needs a click, a tap, or Tab to the button and Enter or Space.

### 12.2 Accessibility

- The page must meet WCAG 2.2 level AA. An automated check (axe-core in the headless-browser UI tests) must report no violations on each screen in both themes.
- Each section is a `list` with an accessible name `"<Section title>, <n> cards"`. Each tile is a `listitem` containing one button whose accessible name is the tile's title followed by its status and its attention text. Each row bar is a button with `aria-expanded`.
- Drag and drop must have the keyboard and card-menu equivalents above; a move made by keyboard is announced: "Moved node22 to Pending, position 2 of 5".
- Dialogs trap focus, return focus to the control that opened them, and have a labelled close button.
- Colour is never the only carrier of meaning: every status, severity and attention has a text label or icon with a text alternative.
- Animations respect `prefers-reduced-motion: reduce` by being removed.

## 13. Themes

The page follows the system theme by default. Settings > Appearance offers System, Light and Dark, stored per browser. The page sets `data-theme="light"` or `"dark"` on `<html>` when the user overrides the system.

Colours are CSS custom properties on `:root`, named `--px-<name>` (the plugin specification's token names). A package overrides them with `ui/tokens.css`, and the user layer with `custom/ui/tokens.css`; the server serves each after the core sheet, in layer order. A change to `custom/ui/tokens.css` is a protected-tier config change: it needs the user's approval (`proposals.md`).

| Token | Light | Dark | Use |
|---|---|---|---|
| `--px-bg` | `#f7f7f5` | `#2e3440` | Page background |
| `--px-surface` | `#efefeb` | `#363d4b` | Row bars, columns |
| `--px-panel` | `#ebebe6` | `#363d4b` | Sections (lanes), panels |
| `--px-card` | `#ffffff` | `#3f4758` | Tiles, dialogs |
| `--px-ink` | `#1d1d1b` | `#eceff4` | Text |
| `--px-muted` | `#66665f` | `#b1bac9` | Secondary text |
| `--px-line` | `#d9d9d3` | `#4c566a` | Borders |
| `--px-control` | `#85857e` | `#8e99ad` | Border of buttons, selects and inputs |
| `--px-accent` | `#1f5fbf` | `#88c0d0` | Links, focus, primary buttons |
| `--px-ok` | `#1c7a3a` | `#a3be8c` | Sent, done completed, active |
| `--px-warn` | `#8a5300` | `#ebcb8b` | Needs you, waiting |
| `--px-danger` | `#b3261e` | `#f49ea5` | Errors, failed sends, reject |
| `--px-info` | `#1f5fbf` | `#88c0d0` | Info chips, done |
| `--px-focus` | `#1f5fbf` | `#88c0d0` | 2 px focus ring, offset 2 px |

The light values are a warm neutral palette; the dark values are from the Nord palette.

Look:

- Buttons, selects and inputs share one look: a 4 px radius and a `--px-control` border. In list tabs and in the Settings menu, the current item is an outlined pill.
- Tiles have a 10 px radius, a soft shadow and a short hover lift (140 ms). Menus fade in over 120 ms. Status pills carry a dot in the status colour (`board.md` §3.1). Section titles are small capitals with a count badge, and an empty section shows a dashed "Nothing here" box.
- Motion is off under `prefers-reduced-motion` (§12.2).

A contrast test must check that every text token on `--px-bg`, `--px-surface`, `--px-panel` and `--px-card` has a contrast ratio of at least 4.5:1 in both themes, including after the override sheets are applied. `doctor` reports a failing override, and the page uses the core value for the failing token.

## 14. Commands used

Every registry command the UI calls, by screen. A command not listed here is not called by the UI.

| Screen | Commands |
|---|---|
| Header, board | `board.show`, `config.show`, `inbox.list`, `inbox.accept`, `inbox.dismiss`, `inbox.restore`, `outbox.list`, `reminder.list`, `reminder.done`, `jobType.list`, `job.create`, `job.move`, `job.setFields`, `ref.parse`, `ref.get`, `mail.send`, `plugin.list`, `schedule.list`, `schedule.run`, `session.list`, `run.list`, `run.create`, `session.start` |
| Card popup | `job.show`, `job.move`, `job.setFields`, `job.setSection`, `job.setCharter`, `job.decide`, `ref.get`, `run.show`, `outbox.list`, `reminder.list`, `reminder.add`, `reminder.done`, `mail.send`, `mail.read`, `file.open`, `jobType.list` |
| Inbox | `inbox.list`, `inbox.show`, `inbox.accept`, `inbox.dismiss`, `inbox.restore`, `job.list`, `job.move`, `mail.send`, `schedule.list` |
| Outbox, approval view | `outbox.list`, `outbox.show`, `outbox.catalog`, `outbox.edit`, `outbox.submit`, `outbox.discard`, `outbox.approve`, `outbox.reject`, `outbox.retry`, `policy.show`, `event.list`, `session.list` |
| For your attention row, attention popup | `board.show`, `outbox.list`, `mail.read`, `mail.dismiss`, `mail.ack`, `session.list`, `plugin.restart`, `plugin.enable`, `backup.create` |
| Sessions, chat | `session.list`, `session.startOrchestrator`, `run.list`, `run.show`, `session.release`, `host.status`, `mail.read`, `mail.send`, `mail.ack`, `mail.dismiss` |
| Settings | `policy.show`, `policy.set`, `outbox.catalog`, `plugin.list`, `plugin.enable`, `plugin.disable`, `plugin.restart`, `plugin.oauthStart`, `plugin.oauthStatus`, `plugin.oauthSignOut`, `schedule.list`, `package.list`, `package.inspect`, `package.add`, `package.remove`, `secret.list`, `secret.set`, `secret.delete`, `storage.report`, `storage.compactHistory`, `backup.create`, `doctor.run`, `config.show`, `config.set`, `custom.list`, `auth.signOut`, `auth.rotate`, `server.restart`, `host.status`, `file.open` |
| Proposals | `config.listProposals`, `config.applyProposal`, `config.rejectProposal`, `config.show`, `config.set`, `event.list`, `file.open`, `session.list` |
| Contributions | The commands that `action` contributions bind (`read` and `local` only) |
| Command links | `registry.list`, then the linked command |
| Tray | `board.show`, `outbox.show`, `outbox.approve`, `outbox.reject`, `config.listProposals`, `config.applyProposal`, `config.rejectProposal`, `auth.pairingLink`, `server.stop`, `server.restart`, `mail.read` |

Names that this specification defines itself:

| Name | Meaning | Where used |
|---|---|---|
| Routes `#/board`, `#/card/<id>`, `#/inbox`, `#/outbox`, `#/action/<id>`, `#/sessions`, `#/needs-you` (a redirect), `#/attention/<id>`, `#/settings/<tab>`, `#/proposal/<id>`, `#/cmd/<command>`, `#/setup` | Hash routes of the page | §2 |
| `localStorage` keys `px.chat.draft`, `px.chat.open`, `px.theme`, `px.banner.<kind>`, `px.setup.seen`, `px.board.rows`, `px.card.parts`, `px.card.width` | Per-browser conveniences; the page works without them | Chat, Appearance, banners, setup, board rows, card popup parts and width (`board.md` §3.2) |
| Route `/view?path=<path>` and the `POST /view/edit` form of that page (API `http.md`) | A standalone read-only page for a `.md` or `.txt` file of the data folder, opened by View | `board.md` §3.3 |

## 15. Spec decisions

Choices made where the design is silent. Each can change without affecting the architecture.

| # | Decision | Reason |
|---|---|---|
| U1 | Hash routes (`#/board`), one HTML file. | The server serves one file; no route table to keep in step. |
| U2 | `via` in an approval record comes from the transport: cookie → `dashboard`, user bearer token → `tray`. The client never sends `via`. | A client cannot misstate its channel. |
| U3 | The page computes SHA-256 of the action's `canonical` text and enables Approve only when it equals `content_sha256`, and the target and content it rendered equal the parsed `canonical` (`inbox-outbox.md` §3.3). | Makes "the hash of the content shown" true of the bytes on screen, not only of the bytes fetched. |
| U4 | Editing an action (`draft`, `submitted` or `rejected`) returns it to `draft`, clears its approval and any review, and recomputes its hash. The user submits it again. A `failed` action is retried or discarded, never edited. | One rule: an approval always covers exactly the content it was given for. |
| U5 | A dashboard request is resolved by an `answer` whose `reply_to` is the request id; the server then clears `pending`. | The design says requests are mailbox messages; a reply is the smallest record of resolution. |
| U6 | A card is in the first section, in row and section order, whose rule matches it; a card no section matches is in the section Other. A drop on a section is allowed when the card can meet its rule by a change of status, one label, or its type (`board.md` §1.4). | One card, one section; drag and drop never needs judgement, and no job is hidden. |
| U7 | The page sends the neighbours' ids (`before`, `after`) in `job.move`; the server computes the rank. | The server stays the only writer of ranks. |
| U8 | The page edits card sections with `job.setSection` and opens files in the OS editor with `file.open`. There is no in-page file editor. | The design has the file open in an editor and agents edit by section. |
| U9 | The tray app does not restart the server automatically. | The design gives the tray start, stop and restart only. |
| U10 | Setting a secret from the dashboard is allowed (`secret.set`); its value is never returned by any command. | The dashboard has the user credential; the CLI cannot. |
| U11 | The tray app covers macOS and Windows only in v1. No notification carries an Approve or Apply button; approval always goes through the approval or proposal window. | The design's tray approves "after showing its target and content". |
| U12 | The board is rows of sections; the default rows are Incoming, In progress, To do and Done / Parked, and `board.rows` replaces them. The For your attention row and the To triage strip are added by the page and are not configurable. | Triage work, running work and finished work are in view at once, and the settings stay in step with the jobs' statuses and types. What waits for the user is the first thing on the page. |
| U13 | A `discarded` action is shown in the Outbox history's Closed group. A `failed` action can be discarded by the user only. | Otherwise a failure that Retry cannot fix stays in needs-you forever. |
| U14 | User commands run from the CLI are links to a confirm view in the dashboard (§2.1). | The CLI holds no user credential. |
| U15 | Contributed renderers only draw. Contributed actions bind only `read` and `local` commands. The core always draws the approval view and the proposal view. | Package code runs in the page with the user's cookie; the approval surface must stay core. |
| U16 | Agents change configuration only through proposals. The page shows every proposal as a diff and applies it only on the user's click, except custom-tier proposals when `proposals.custom` is `auto` (`proposals.md`). | The config folder is the one place that sets send policy and permissions. |
| U17 | The tray app is Electron, in the core's language and code style (`tray.md` §9). Native per platform is the fallback. Tauri 2 is not used: its notification plugin has action buttons on mobile platforms only. | One code base for macOS and Windows that reuses the core's secret-store access, API client and hash check, and the dashboard's approval and proposal views. |
| U18 | The dashboard is a plain web page served by the server, for any browser and for embedded browser panes. The tray's optional app window (`tray.md` §3) loads the same page; there is no separate desktop dashboard. | One page to build, test and secure. |
| U19 | The header's Refresh also runs every enabled integration's poll (§3.2). | The user who clicks Refresh wants new items now, not at the next scheduled poll. |
| U20 | For an `alert` or a `review` job, Start sends the orchestrator a request instead of moving the job (`board.md` §3.2.2). | The playbook for starting that work is the user's, and the orchestrator reads it. |

## 16. Acceptance scenarios

Each scenario is one headless-browser test against a server with fake plugins, named by its id (`UX-<file>-<nn>`, where `<file>` is the UX file's stem). Every UX file ends with its own scenarios.

UX-README-01. Given an unknown route, then the Board shows with the toast "Page not found"; given `#/card/job:nope`, then the popup shows "Not found" with a link to the Board.
UX-README-02. Given 2 needs-you items, one of severity `error`, then the header flag reads `⚑ 2` in `--px-danger`, the header has no Outbox or Needs you tab, and the flag opens `#/board`, where the For your attention bar is in its `error` state and the row holds both items; given none, then the flag is hidden and the bar reads "Nothing needs you".
UX-README-03. Given `backup` and `storage` items, then one banner shows, for `storage`; after "Dismiss for today", the banner is gone and the For your attention row still holds both items.
UX-README-04. Given a command link `#/cmd/secret.set?name=github_token`, then the confirm view asks for the value and runs nothing until Run is clicked; given a link for a command whose effect is not `user`, then it shows "This command does not need a link."
UX-README-05. Given each screen with fake data, then its loading (after 150 ms), empty, error and offline states can each be reached, and offline disables every write control with the tooltip "Plexus server is not reachable".
UX-README-06. Given a drag that moves a card and a `job.move` that fails, then the card returns to its place and an error toast shows; a second click on a control while its call is in flight sends no second call.
UX-README-07. Given each error code in §8, then the page shows the toast text of the table; given a 401, then the page goes to `/signin`.
UX-README-08. Given a `change` frame with an `action.state` event for the open approval view, then the page refetches `board.show` and `outbox.show`, and does not refetch `board.show` more than once per second.
UX-README-09. Given the stream drops, then the dot shows `◌ Reconnecting` after the first failed attempt and the offline state after 30 s; on reconnect the page sends `Last-Event-ID` and handles `reset` by refetching the open screen.
UX-README-10. Given a section edit whose `job.setSection` returns `conflict`, then the conflict dialog shows both texts and the actor, and "Replace it with mine" resends with `expect_rev` equal to `details.current_rev`; nothing is retried without a click.
UX-README-11. Given a 320 px wide window, then no screen scrolls horizontally outside code blocks and diffs, drag and drop is off, and the card menu moves cards.
UX-README-12. Given keyboard only, then `Alt+→` moves the focused card to the next section that takes it and announces "Moved <id> to <section>, position <n> of <m>"; the approval and proposal views have no single-key approve.
UX-README-13. Given each screen in the light and dark themes, then axe-core reports no WCAG 2.2 AA violation.
UX-README-14. Given `prefers-reduced-motion: reduce`, then no animation runs.
UX-README-15. Given a `hello` frame whose `api` differs from the page's, then the banner "Plexus was updated. [Reload]" shows.
UX-README-16. Given enabled integrations with idle polls, then Refresh shows "Polling…", runs each poll once with `schedule.run`, ends when they have ended, and toasts the error of a poll that failed.
UX-README-17. Given `approval`, `proposal`, `question` and `plugin` items, then the row's Outbox section holds the approval and its Needs you section the question, the proposal and the plugin, in that order; the approval's Review links to `#/action/<id>` and the proposal's to `#/proposal/<id>`; Restart on the plugin tile calls `plugin.restart {id}` and the tile goes when the item clears; Reply opens the chat panel.
UX-README-18. Given a `failed_delivery` item, then its tile has Read, which opens `#/mailbox/<box>`, and Mark read, which calls `mail.ack {box, upto}` with the highest unread `seq`, toasts "Marked read: <box>" and drops the tile on the next `board.show`.
UX-README-19. Given a `question` and a `permission` item, then the Needs you section holds the permission, then the question; Dismiss… on the question asks for a note, calls `mail.dismiss {id, note}`, toasts "Dismissed: <text>" and the tile goes when the item clears; the question tile has no Deny…; Deny… on the permission tile calls `mail.dismiss {id, decision: deny}` and the tile goes.
UX-README-20. Given the `n` key or a link to `#/needs-you`, then the page shows `#/board` with the For your attention row expanded, also when the user had collapsed it; `#/outbox` is titled "Outbox history".
