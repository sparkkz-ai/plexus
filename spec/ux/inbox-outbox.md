# Inbox, outbox and approval

## 1. Inbox

Route `#/inbox`. Data: `inbox.list {status}`. Inbox items also appear as tiles in the board's To triage strip (`board.md` §1.2); both surfaces call the same commands.

### 1.1 List

```
┌ Inbox   [New 3] [Accepted] [Dismissed]                  Filter [          ] ┐
├─────────────────────────────────────────────────────────────────────────────┤
│ github  Review requested: Add retry to uploader   example-org/app#418  12 m │
│         2 events                                [Create job…] [Dismiss] [⋯] │
│ github  Assigned: Flaky test in parser            example-org/lib#77    3 h │
│         → linked to job parser-flake                                        │
└─────────────────────────────────────────────────────────────────────────────┘
```

| Field | Source (`InboxItem`) | Limit |
|---|---|---|
| Source | `source`: the integration or agent-run source that produced the item | — |
| Title | `title` | 1 line, ellipsis |
| Ref | The first of `refs`, its `id` linked to `url` | — |
| Events | Number of `events` | — |
| Age | `received` (`updated` when newer, shown as "updated 5 m") | — |
| Job | `job`, for accepted items | — |

Tabs: New (`status: new`, newest `updated` first), Accepted, Dismissed. Empty New tab: "Nothing new. Polls last ran <time>." with the time from the most recent `last_run` of a `poll:` or `source:` entry in `schedule.list`. The text filter is applied by the page to the loaded items.

### 1.2 Detail

Opened by clicking a row or an inbox tile (`#/card/inbox:<ulid>`). Data: `inbox.show {id}`.

```
┌ Review requested: Add retry to uploader ↗                               [×] ┐
│ github · example-org/app#418 ↗ · new · 12 min ago                           │
│ [Start review] [Create job…] [Link to job…] [Dismiss] [Ask orchestrator…]   │
│ Create job… makes a new job from this item. Link to job… adds it to an      │
│ existing job.                                                               │
├ External content from github (shown as data) ───────────────────────────────┤
│ │ …item summary and body, Markdown rendered with raw HTML disabled…         │
├ Events ─────────────────────────────────────────────────────────────────────┤
│ 10:31 review requested  ·  10:40 new commits                                │
└─────────────────────────────────────────────────────────────────────────────┘
```

Item text (`summary`, `body`) is drawn inside a bordered box headed "External content from <source>". This is the on-screen counterpart of the `<external>` envelope agents see. The popup's title links to the item's `url` when it has one, in a new tab (`board.md` §3.1). Start review is shown only for a GitHub pull request item; the helper line is shown while the item is `new`.

### 1.3 Actions

| Action | Shown when | Command | Notes |
|---|---|---|---|
| Create job… | `new` | `inbox.accept {id, create: {id, title, type, labels}}` | The "Accept as a new job" form, as New job (`board.md` §1.7), prefilled: title from the item, type `task` (a select of `jobType.list`), the item's `refs` carried to the job by the server; the server seeds the job's first ref with the item's `url` (and, for an item with a `url` and no refs, makes the ref `{system: source, kind, id: key}`), so the job's title links to it. When the form was opened by a drop, the page then calls `job.move {id, status}` for the drop section's status. Tooltip: "Make a new job from this item". |
| Start review | `new`, a GitHub pull request item (`source` `github`, `kind` `pr`) | `inbox.accept {id, create: {id, title: "Review <repo>#<n> <title>", type: review}}`, then `mail.send` as `board.md` §3.2.2 | The primary button in place of Create job…. `<repo>#<n>` is the item `key` without its owner. |
| Link to job… | `new` | `inbox.accept {id, job: <job id>}` | Job picker over open jobs (`job.list`), searchable. The server adds the item's refs to the job. Tooltip: "Add this item to an existing job". |
| Dismiss | `new` | `inbox.dismiss {id, reason?}` | No confirm; a toast offers Undo for 6 s, which calls `inbox.restore`. On the board tile a short optional reason is asked first (`board.md` §3.1). |
| Ask orchestrator… | `new` | `mail.send {to: role:orchestrator, kind: request, subject: "inbox:<id>", body}` | For "create a job with these instructions" and similar judgements. The item shows the pending marker until an `answer` arrives. |
| Restore | `dismissed` | `inbox.restore {id}` | Back to `new` |
| Open job | `accepted` | — | Opens the job's popup |

The list's row has Create job…, Dismiss and a `⋯` link to the detail.

## 2. Outbox history

Route `#/outbox`, titled "Outbox history". It is not a header tab: the For your attention row of the Board (`board.md` §1.2.1) holds what waits for the user and links here from its bar and the Outbox footer; `g o` also opens it. Data: `outbox.list {state}`.

```
┌ Outbox history   [Open 3] [Sent] [Closed]                                   ┐
├─────────────────────────────────────────────────────────────────────────────┤
│ 3W1Z6Y0D  github pr.create   Open the PR for the Node 22 upgrade            │
│         example-org/app  feature/node22 → main   node22   submitted · ask   │
│         ⚑ Needs you · 4 min                                      [Review]   │
│ 7HQ2MAEK  github comment     Reply on parser flake                          │
│         example-org/lib#77   parser-flake   submitted · review              │
│         ◔ In review by code-reviewer since 10:52                 [Review]   │
│ K2P9ZD4F  github push        feature/node22                                 │
│         example-org/app   node22   failed · ask    ✕ rate_limited  [Review] │
└─────────────────────────────────────────────────────────────────────────────┘
```

| Group | `state` argument | Order |
|---|---|---|
| Open | `submitted`, `sending`, `failed`, `rejected` | Needs-you rows first, then `updated` descending |
| Sent | `sent` | `updated` descending |
| Closed | `discarded` | `updated` descending |

Each row shows: short id, integration and action name, `summary`, a one-line target summary (`preview.target_label`, else the target fields joined by spaces), `job`, `state`, the mode fixed at submit (`policy`), and an indicator from §3.4. Empty Open tab: "No outward actions waiting." No group lists a `draft`: the user sees an action once it is submitted, and the server discards a draft nobody submits (behaviour `actions.md`, "Draft clean-up"), after which it is in Closed.

## 3. Approval view

Route `#/action/<id>`. It opens as a popup over the screen it was opened from (the Outbox list, the Board, a card popup), like the card popup of `board.md` §3.2: the `×`, Esc and a click outside close it and return to that screen. A link opened directly shows the popup over the Board. A decision that succeeds (Approve and send, Retry, Reject, Discard) closes the popup. In the tray's window mode (`?window=1`, `tray.md` §4) the view is the page itself, not a popup. Data: `outbox.show {id}`, `policy.show {outlet}`, and `event.list {type: "action.state", job}` for the history. The tray's approval window shows the same parts (`tray.md` §4).

### 3.1 Wireframe

```
┌ Open the PR for the Node 22 upgrade                                       [×] ┐
│ 3W1Z6Y0D · github pr.create · submitted · job node22 · drafted by worker 01JQ8M│
├───────────────────────────────────────────────────────────────────────────────┤
│ Open pull request: Use Node 22                                                │
│ example-org/app: feature/node22 → main                                        │
│  • Draft: no                                                                  │
├ Policy ───────────────────────────────────────────────────────────────────────┤
│ Outlet github · action pr.create · mode ASK (default): you approve.           │
│ Chat approval: off                                                            │
├ Target ───────────────────────────────────────────────────────────────────────┤
│ repo   example-org/app                                                        │
│ head   feature/node22                                                         │
│ base   main                                                                   │
├ Content ─────────────────────────────────────── [Exact] [Rendered] ───────────┤
│ Upgrades the build and CI images to Node 22. …                                │
│ …                                                                             │
├───────────────────────────────────────────────────────────────────────────────┤
│ SHA-256 9f2c41…a07e  ✓ matches the content shown                              │
│ Note (optional) [                                                          ]  │
│ [Approve and send]   [Reject]   [Edit]   [Discard]                            │
├ History ──────────────────────────────────────────────────────────────────────┤
│ 10:44 drafted by worker 01JQ8M · 10:44 submitted (ask) · 10:44 awaiting you   │
└───────────────────────────────────────────────────────────────────────────────┘
```

### 3.2 Data shown

| Part | Field of `outbox.show` | Rule |
|---|---|---|
| Header | `summary`, `id`, `integration`, `action`, `state`, `job`, `drafted_by {credential, session}`, `created` | |
| Policy | `policy` (the mode fixed at submit), `chat_approval`; `policy.show` for the reviewer and the current mode | Mode text: ask "you approve"; review "the reviewer <name> approves; you may decide first"; auto "sent without approval". When the current mode of the outlet or action is stricter than `policy` (ask > review > auto), a line "The send policy changed since this was submitted: now <mode>." The stricter mode applies at approval. |
| Target | `target` | Every field of the target, in the integration's `target_schema` order (`outbox.catalog`), as key and value. Values are text, never links, except a `url` field, which is shown and linked. |
| Auto-send skipped | `auto_skipped [{rule, reason}]` | For `submitted`, when not empty, in the Policy part: "Not sent automatically: rule <rule>: <reason>", one line each |
| Summary | `preview` | The first part after the header, so the view opens with the action in plain words: `title` in bold (for Jira, the action), then `target_label` as the one-line summary, linked to `url` when present (for Jira, the issue key and title); `lines[]` as a list of text (for Jira, each field changed with its name and value, the status change of a transition, both issues and the type of a link; `integration.md` §6); `warnings[]` in `--px-warn`; `url` linked on its own line only when there is no `target_label`. Lines wrap. `text` is shown by the Content part (§3.3). Without a preview (an integration whose `preview` is unsupported) the part is left out |
| Content | `content` | See §3.3. `content` is a string or a JSON value. |
| Hash | `content_sha256`, `canonical` | See §3.3 |
| History | `event.list` events of type `action.state` whose `data.action_id` is this action | `at`, `from → to`, actor, and the event's `error` or `url` when set; oldest first |
| Result | `result {url?}`, `error {code, reason}` | For `sent` and `failed` |
| Rejection | `rejection {by, at, note}` | For `rejected` |
| Approval record | `approval {by, reviewer, via, at, content_sha256, session, words, note}` | For `sent`, and for `sending` |

### 3.3 Content and hash

- **Rendered** (the default; the tray's window mode opens in Exact, `tray.md` §4) shows the content as Markdown with long lines wrapped, for every action kind. When the preview has `text` (plugin `integration.md` §4.2; for Jira, a comment or description converted from ADF), Rendered shows that text as Markdown instead, under the line "As <integration> will show it, from the integration's preview. Exact shows the stored content." Otherwise string content is one Markdown document, and a JSON object shows each string field as Markdown under its key, and any other value as indented JSON. The renderer is the one the chat panel uses (`README.md` §1, "Untrusted text"): it builds elements and sets all text as text, so raw HTML is shown as typed and never parsed, and only `http`, `https` and `mailto` links are links.
- **Exact** shows string content as plain text in a monospace block, with whitespace kept and line numbers. A JSON value is shown as indented JSON with sorted keys. Approve is available in both modes. The hash checks of this section cover the content itself, whichever mode is shown.
- `outbox.show` returns `canonical`, the RFC 8785 JSON text `{integration, action, target, content}` that the server hashes, and `content_sha256`. Before it enables Approve, the page must:
  1. Compute SHA-256 of `canonical` (UTF-8) with WebCrypto and check that it equals `content_sha256`.
  2. Parse `canonical` and check that its `integration`, `action`, `target` and `content` are deeply equal to the values it rendered.
  3. Check that the whole content has been rendered (no lazy part unloaded).

  If any check fails, the hash line shows "✕ Content could not be verified. Reload." in `--px-danger`, and Approve stays disabled.
- Approve sends `outbox.approve {id, content_sha256, note?}` with the hash from step 1. A `conflict` result (content changed) reloads the view and shows "The content changed after you opened it. Review it again."
- The hash is shown as the first 6 and last 4 hexadecimal characters; the full value is in the element's `title` and in a Copy button.
- Content longer than 200,000 characters is shown in a scrolling block with "Load all <n> characters" first; check 3 fails until it is loaded.

### 3.4 Mode indicators

| Situation | Indicator (row and view) |
|---|---|
| `submitted`, `awaiting: user`, mode `ask` | `⚑ Needs you` |
| `submitted`, `awaiting: reviewer` | `◔ In review by <reviewer> since <time>`; the view adds the reviewer session's short id (`review_session`), linked to the Sessions view |
| `submitted`, `awaiting: user`, mode `review` | `⚑ The reviewer did not decide: you decide` |
| `rejected`, `rejection.by` is a reviewer | `✕ Rejected by <reviewer>: <note>`; the drafting session has the note |
| `rejected`, `rejection.by` is the user | `✕ Rejected by you: <note>` |
| Outlet has `chat_approval: true` | Policy part: "Chat approval: on. The orchestrator may approve this from your words in chat." |
| Approved via chat (`approval.via: chat`) | Approval record: "Approved via chat. Words relayed by session <short id>:" then `approval.words` in a quote box, then "These words were reported by an agent; Plexus did not see you type them." |
| `approval.via: auto` | "Sent without approval (auto)"; with `approval.rule`, "Sent without approval (auto: <rule>)" |
| `sending` | `◌ Sending…`; no buttons |
| `failed` | `✕ <code>: <reason>` and, for `outcome unknown`, the preview `url` so the user can check the target before pressing Retry |

### 3.5 Actions by state

| State | Buttons (command) |
|---|---|
| `draft` | Submit (`outbox.submit {id}`), Edit, Discard (`outbox.discard {id}`, confirm) |
| `submitted` | Approve and send (`outbox.approve`), Reject (`outbox.reject {id, note}`), Edit, Discard (confirm) |
| `sending` | none |
| `sent` | Open result (`result.url`) |
| `failed` | Retry (`outbox.retry {id, content_sha256}`), Discard (`outbox.discard {id}`, confirm; user only) |
| `rejected` | Edit, Discard (confirm) |
| `discarded` | none |

- Approve is a single click; the note is optional. A note is returned to the drafting session as feedback.
- Reject opens a confirm with a required note ("Tell the drafting session why"). The note is returned to the drafting session, which may edit the action and submit it again.
- Retry sends the action again, and the call is the new approval; the button is enabled only after the hash check of §3.3 passes. A failed action cannot be edited: the view says "A failed action is retried or discarded. To change it, discard it and ask the session for a new draft."
- Discard opens a confirm with an optional reason. Discarding a `submitted` action under review ends the reviewer session.

### 3.6 Edit and resubmit

Edit is offered in `draft`, `submitted` and `rejected`. Every edit returns the action to `draft`, clears its approval, `awaiting` and any reviewer session, and recomputes `content_sha256`. The action is sent only after it is submitted again and approved for the new content.

```
┌ Edit 3W1Z6Y0D · github pr.create ───────────────────────────────────────┐
│ Target                                                                  │
│ repo [example-org/app ]  head [feature/node22]  base [main ▾]           │
│ Content                                                                 │
│ ┌─────────────────────────────────────────────────────────────────────┐ │
│ │ Upgrades the build and CI images to Node 22. …                      │ │
│ └─────────────────────────────────────────────────────────────────────┘ │
│ Saving returns the action to draft. Any approval or review starts again.│
│                                   [Cancel] [Save]  [Save and submit]    │
└─────────────────────────────────────────────────────────────────────────┘
```

- Target fields are a form generated from the action's `target_schema` (`outbox.catalog`); content is a text area for string content, or a JSON editor validated against `content_schema` for JSON content. The summary is a text field.
- Save calls `outbox.edit {id, target, content, summary, expect_rev}`. The server validates the draft through the integration before it saves. `invalid` shows the integration's reason under the form; `conflict` opens the dialog of `README.md` §10.
- "Save and submit" calls `outbox.edit` then `outbox.submit {id}`. In `submitted`, the view warns first: "This cancels the approval or review in progress."
- After a save the view reloads. Approve then needs the new hash, so an approval always covers the content as edited.
- Submitting under an `auto` mode sends at once; the button reads "Save and send" and opens a confirm: "This outlet sends without approval. Send now?"

### 3.7 Worked example

1. A worker drafts `github comment {repo: example-org/lib, number: 77}` and submits it. Outlet `github` has `actions: {comment: auto}` in the design's example policy, so the server sends it at once and records the approval `{by: policy, via: auto}`. The Outbox Sent tab shows it with "Sent without approval (auto)".
2. A worker drafts `github pr.create` and submits it. Outlet mode is `ask`, so `awaiting` is `user`. The header flag counts 1 (`approval`); the tray notifies. The user opens the approval view; the page verifies the hash; the user clicks Approve and send. The server records `{by: user, via: dashboard, content_sha256}` and sends. The view moves to `sent` and shows the PR link.
3. A worker drafts `github push`. The action type has `review`. The row shows "In review by code-reviewer". The reviewer rejects with a note; the row shows "Rejected by code-reviewer", and the drafting session edits the action and submits it again. If the reviewer does not decide within `review.decision_timeout_minutes`, the row shows "The reviewer did not decide: you decide", the header flag counts it, and the user approves or rejects as in step 2.

## 4. Acceptance scenarios

UX-inbox-outbox-01. Given an empty New tab, then it reads "Nothing new. Polls last ran <time>." with the most recent poll time from `schedule.list`.
UX-inbox-outbox-02. Given an inbox item, then its summary and body are drawn inside the box headed "External content from <source>".
UX-inbox-outbox-03. Given Dismiss, then `inbox.dismiss` is called with no confirm, and Undo within 6 s calls `inbox.restore`.
UX-inbox-outbox-04. Given Link to job, then `inbox.accept {id, job}` is called with the picked job.
UX-inbox-outbox-05. Given actions in every state, then Open, Sent and Closed of the Outbox history hold the states of §2 (no `draft` in any group), and needs-you rows come first in Open.
UX-inbox-outbox-06. Given a submitted action, then the approval view shows every target field as text, the exact content (after choosing Exact) with line numbers, and the hash as 6 and 4 characters with a Copy button.
UX-inbox-outbox-07. Given `canonical` whose SHA-256 differs from `content_sha256`, or whose parsed content differs from what is rendered, then the hash line reads "✕ Content could not be verified. Reload." and Approve stays disabled.
UX-inbox-outbox-08. Given content over 200,000 characters, then Approve stays disabled until "Load all" is used.
UX-inbox-outbox-09. Given Approve and send, then `outbox.approve` carries the hash the page computed; a `conflict` reloads the view with "The content changed after you opened it. Review it again."
UX-inbox-outbox-10. Given Reject, then a note is required before `outbox.reject` is called.
UX-inbox-outbox-11. Given a `failed` action, then Retry is enabled only after the hash check passes, and Edit is not offered.
UX-inbox-outbox-12. Given Edit and Save on a `submitted` action, then the view warns that the approval in progress is cancelled, calls `outbox.edit` with `expect_rev`, and reloads in `draft`.
UX-inbox-outbox-13. Given an outlet with `chat_approval: true`, then the policy part says chat approval is on; given an approval `via: chat`, then the words are quoted with "These words were reported by an agent; Plexus did not see you type them."
UX-inbox-outbox-14. Given each mode indicator situation of §3.4, then the row and the view show its text.
UX-inbox-outbox-15. Given "Save and send" under an `auto` mode, then a confirm "This outlet sends without approval. Send now?" shows first.
UX-inbox-outbox-16. Given Review on a row of the Outbox history, then the approval view opens as a popup over the list with its heading as the popup title, and closing it returns to `#/outbox`.
UX-inbox-outbox-17. Given a direct link `#/action/<id>`, then the popup shows over the Board; given Discard confirmed, then the popup closes and the hash is `#/board`.
UX-inbox-outbox-18. Given string content with Markdown, raw HTML and an unsafe link, then Rendered shows headings, emphasis, code and lists, shows the HTML as text, links only the `http(s)` URL and wraps long words; given Exact, then the source lines show with line numbers and the hash still verifies.
UX-inbox-outbox-19. Given JSON content, then Rendered shows each field's key, its string value as Markdown, and any other value as indented JSON.
UX-inbox-outbox-20. Given a Jira comment whose stored content is an ADF document and whose preview has a title, a label, a URL and `text` with a heading, a list and a link, then the Summary shows the title and the label linked to the URL, Rendered shows the heading, the list items and the link from `text` and no JSON, and Exact shows the stored content.
UX-inbox-outbox-21. Given a `draft`, a `submitted` and a `failed` action, then the For your attention row's `outbox.list` read asks for `submitted`, `sending` and `failed`, the Outbox history's Open group lists the `submitted` and `failed` actions only, and no screen row shows the draft.
UX-inbox-outbox-22. Given a Jira `issue.edit` whose preview lines name a custom field and its value, and a Jira `comment.add` whose preview `text` has a heading, a list and a link, then each view shows the Summary before the Policy and Target parts, with the title, the issue label linked to the issue and each line as a list item, and Rendered shows the comment's heading, list items and link.
UX-inbox-outbox-23. Given a Confluence `page.create` under a parent page whose preview comes from `integration-confluence` and whose body has a heading, bold and italic text, a list and a link, then the Summary shows the title, the parent page's title linked to the page and the action, space, parent, title and body lines as list items, and Rendered shows the heading, the bold and italic text, the list items and the link.
