# Board and cards

Route `#/board`. Data: `board.show` with the active filters. Every card on the board is a card model (`schemas/card-model.schema.json`) built by the server; the page draws the model and reads no files.

## 1. Board

### 1.1 Wireframe (desktop)

```
┌ Filter: [ node        ] Label [project:build ▾] Type [any ▾] [⚑ Needs you] [⧗ Pending] ┐
├──────────────┬───────────────┬───────────────┬───────────────┬──────────────┬─────────────┬──────────────┤
│ Inbox 3      │ Reviews 2     │ To do 4    +  │ Active 3      │ Waiting 2    │ Parked 1    │ Done 5       │
│──────────────│───────────────│───────────────│───────────────│──────────────│─────────────│──────────────│
│ ┌──────────┐ │ ┌───────────┐ │ ┌───────────┐ │ ┌───────────┐ │ ┌──────────┐ │ ┌─────────┐ │ ┌──────────┐ │
│ │ tile     │ │ │ tile      │ │ │ tile      │ │ │ tile      │ │ │ tile     │ │ │ tile    │ │ │ tile     │ │
│ └──────────┘ │ └───────────┘ │ └───────────┘ │ └───────────┘ │ └──────────┘ │ └─────────┘ │ └──────────┘ │
│ …            │ …             │ …             │ …             │ …            │             │              │
└──────────────┴───────────────┴───────────────┴───────────────┴──────────────┴─────────────┴──────────────┘
```

Columns are 280 px wide, scroll vertically on their own, and the board scrolls horizontally when they do not fit. Phones: one column at a time (`README.md` §11).

### 1.2 Columns

Left to right:

| # | Column | Holds | Order |
|---|---|---|---|
| 1 | Inbox | Inbox items with status `new` (`inbox.list`), and reminders not linked to a job that are due within 24 h (`reminder.list`). The page builds their cards (§2). | Due reminders first by `at`, then items by `received` descending |
| 2 | Work columns | `board.show` columns of kind `work`, in `board.columns` order | `rank` ascending |
| 3 | To do | Column `todo` of `board.show` | `rank` |
| 4 | Active | Column `active` | `rank` |
| 5 | Waiting | Column `waiting` | `rank` |
| 6 | Parked | Column `parked` | `rank` |
| 7 | Done | Column `done`: done jobs not yet archived (the server archives them after `jobs.archive_after_days`, default 14) | `rank` |

Status columns have fixed ids equal to the status (`todo`, `active`, `waiting`, `parked`, `done`) and fixed titles. They cannot be renamed, removed or reordered. Each column header shows its title and the number of cards shown.

### 1.3 Work columns

A work column is `{id, title, match}` in the settings key `board.columns` (`schemas/board-config.schema.json`; the data specification owns the key). `match` is an object whose criteria must all match:

| Criterion | Matches a card when |
|---|---|
| `status` | its status is one of the values |
| `type` | its job type is one of the values |
| `labels_any` | it has at least one of the labels |
| `labels_all` | it has every one of the labels |
| `ref_system` | one of its refs has a system in the values |
| `ref_kind` | one of its refs has a kind in the values |

A criterion that is absent matches every card. Placement is made by the server in `board.show`:

1. For each job, the work columns are tested in config order. The job goes in the first work column whose `match` is true for it.
2. Otherwise the job goes in its status column.
3. Each job appears in exactly one column.

Worked example:

```yaml
board:
  columns:
    - id: reviews
      title: Reviews
      match: {type: [review], status: [todo, active]}
    - id: build
      title: Build work
      match: {status: [active], labels_all: ["project:build"]}
```

With these columns, job `node22` (`type: task`, `status: active`, `labels: [project:build]`) goes in Build work. If its status becomes `waiting`, it goes in Waiting, because the rule needs `active`. A job of type `review` in `todo` goes in Reviews.

A **label column** is a work column whose `match` has exactly one label criterion with exactly one label (`labels_all: [L]` or `labels_any: [L]`). Only label columns accept drops (§1.4). The page may add or remove only that one label to make a job match.

### 1.4 Drag and drop

A drag starts after the pointer moves 6 px with the button held, or after a 300 ms long press on touch-capable desktops. While dragging, valid columns are outlined in `--px-accent`; invalid columns are dimmed and show the reason on hover.

| Drag | Drop on | Command | Rules |
|---|---|---|---|
| Job tile | Same column, new position | `job.move {id, before, after, expect_rev}` | `before` or `after` is the id of the neighbour at the drop point that has the job's status; neither is sent when no such neighbour exists (the job takes the last rank of its status) |
| Job tile | Status column `todo`, `active`, `parked` | `job.move {id, before?, after?, status}` | If the job is in a label column, its label is removed in the same call (`remove_labels`) |
| Job tile | Waiting | Prompt "Waiting on", then `job.move {id, before?, after?, status: waiting, waiting_on}` | `waiting_on` is required; Cancel aborts the move |
| Job tile | Done | Dialog: outcome `Completed` (default) or `Cancelled`; Cancelled needs a confirm. Then `job.move {id, status: done, outcome}` | No neighbour is sent |
| Job tile | Label column `T` | `job.move {id, before?, after?, add_labels: [T.label], remove_labels: [S.label]?, status?}` | `status` is the first value of `T.match.status` when the job's status is not in it. Refused, before any call, when another criterion of `T.match` is false for the job. |
| Job tile | Non-label work column | Not allowed | Tooltip: "This column is filled by a rule; edit the card to match it" |
| Job tile | Inbox | Not allowed | |
| Inbox tile | A status or label column | Opens the Accept form (`inbox-outbox.md` §1.3) prefilled with that column's label; after `inbox.accept`, the page calls `job.move {id, status}` when the target status is not `todo` | Nothing changes until the form is submitted |
| Done tile | Any other column | As a job tile; `job.move` clears the outcome | |

`before` and `after` are never both sent. After the command returns, the page applies the next `board.show`. If the server placed the card in a different column from the drop target, the page shows "node22 is in <column>".

The **Move menu** (tile `⋯` button, key `m`) offers the same moves without dragging: Move to <each allowed column>, Move to top, Move up, Move down, Move to bottom. Up, down, top and bottom use `job.move` with the new neighbours.

### 1.5 Filters

| Control | Matches | Applied by | URL parameter |
|---|---|---|---|
| Text | Case-insensitive substring of the card text | `board.show {text}` | `q` |
| Label | One label, including `project:<name>`; options from the labels on the board | `board.show {label}` | `label` |
| Type | Job type | `board.show {type}` | `type` |
| Needs you | Cards whose `attention` is not null | The page, on the cards returned | `needs=1` |
| Pending | Cards whose `pending` is true | The page, on the cards returned | `pending=1` |

Filters are kept in the hash (`#/board?label=project:build&needs=1`) so a filtered board can be bookmarked. `Esc` in the text box clears it.

### 1.6 Labels and projects

- A project is the label `project:<name>`. A tile shows the project name without the prefix as its first chip. The popup shows labels in two groups: Project and Labels.
- The label editor is in the popup header: chips with `×` to remove, and an input with suggestions from the labels on the board. Enter adds. Each change calls `job.setFields {id, add_labels, remove_labels, expect_rev}`.
- Labels are validated by the server against the data specification's label rule; an `invalid` result shows the message under the input.
- A job may have at most one `project:` label; adding a second replaces the first in one `job.setFields` call, after a confirm "Move node22 from project build to project ci?".

### 1.7 New job

The `+` in the To do header opens:

```
┌ New job ───────────────────────────────────────┐
│ Title  [Upgrade the build to Node 22         ] │
│ Id     [node22              ] (from title)     │
│ Type   [task ▾]                                │
│ Labels [project:build ×] [+]                   │
│ Link   [https://…  ] (optional; parsed to refs)│
│                       [Cancel] [Create]        │
└────────────────────────────────────────────────┘
```

- Id is generated from the title (lower case, non-alphanumerics to `-`, at most 40 characters) until the user edits it. A taken id returns `conflict`, shown under the field.
- Type options come from `jobType.list`.
- Link text is passed to `ref.parse {text}`; the first ref returned is sent with role `primary`.
- Create calls `job.create {id, title, type, labels, refs, status: todo}` and opens the new card's popup.

### 1.8 States

| State | Shown |
|---|---|
| Loading | Each column shows 3 skeleton tiles |
| Empty board (no jobs, no inbox) | Centre text: "No jobs yet. Create one with + in To do, or accept an item from the inbox." |
| Empty column | "Nothing here" in `--px-muted` |
| Error | `README.md` §5 |
| Offline | Tiles greyed; drag disabled; Move menu disabled |

## 2. Card model

The server builds one card model per job in `board.show`. The schema is `schemas/card-model.schema.json`, the API's `CardModel`:

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | `job:<type>`, `inbox:<system>`, `action:<integration>` or `reminder` (and `ref:<system>/<kind>` for ref chips). A card renderer matches on it. |
| `id` | string | `job:<id>`, `inbox:<id>`, `action:<id>` or `reminder:<id>` |
| `title` | string | Job title; item title; action summary; reminder text |
| `tile` | string | One-line tile text: the first line of the job card's `## Card` section |
| `status` | string or null | Job status, inbox status or action state |
| `outcome` | string or null | `completed` or `cancelled` for a done job; else null |
| `waiting_on` | string or null | What a waiting job waits on; else null |
| `labels` | string[] | Labels; the project is the `project:<name>` label |
| `refs` | ref[] | `{system, kind, id, role}`; title, state and url come from `ref.get` |
| `pending` | boolean | A request about this card has no answer yet |
| `attention` | string or null | Why the card needs the user |
| `rank` | string or null | Job rank, never shown |
| `rev` | string or null | Job revision, sent as `expect_rev` when reordering (README section 10); null for other cards |
| `ext` | object | `ext.<plugin-id>.*` fields; unknown to the core |
| `updated` | timestamp | When the card's source last changed |

The page builds inbox cards from `inbox.list` (`kind: inbox:<source>`, for an integration poll `inbox:<system>`, `title`, `tile` = the item's summary, `status`, `refs`) and reminder cards from `reminder.list` (`kind: reminder`, `title` = the text, `tile` = the due time). They have the same fields, so renderers treat all cards alike.

Fields the table does not settle for each source:

- Job card: `attention` is `Approve: <summary>` of the earliest action of the job in state `submitted` awaiting the user, else null.
- Action card: `tile` is `<integration> <action>`; `refs` and `labels` are `[]`; `attention` is `Approve: <summary>` when the action is submitted and awaiting the user, else null; `updated` is the action's `updated`; `rank` is null.
- Reminder card: `status` is null; `tile` and `updated` are the reminder's `at`; `refs` is `[]`; `attention` is null.
- Inbox card: `kind` is `inbox:<source>`; `tile` is the item's `summary`, or empty; `updated` is the item's `updated`.

## 3. The card at three levels

### 3.1 Tile

```
┌──────────────────────────────────────┐
│ ⚑ Approve: Open the PR for Node 22   │  row 1: attention, pending (only when present)
│ Upgrade the build to Node 22         │  row 2: title
│ Waiting on the CI runner image       │  row 3: tile text
│ build  task  example-org/app#412     │  row 4: project, type, primary ref
│ node22                          ⋯    │  row 5: id, menu
└──────────────────────────────────────┘
```

| Row | Field | Display limit |
|---|---|---|
| 1 | `attention`; `⧗ Pending` when `pending` | 1 line, ellipsis |
| 2 | `title` | 2 lines, ellipsis |
| 3 | `tile`; for a waiting job with an empty `tile`, "Waiting on " + `waiting_on`; omitted when both are empty | 2 lines, ellipsis |
| 4 | The project name, the job type from `kind` (omitted for `task`), the id of the first ref with role `primary`, then one chip per other ref | 1 line; at most 4 items, then `+n` |
| 5 | Job id (or short id), the time since `updated` ("3h"), the `⋯` Move menu. A done job also shows `✓` for `completed` or `✕` for `cancelled` | 1 line |

- A card with `pending` has a dashed border and its title in `--px-muted`; it can still be opened and dragged.
- A card with `attention` has a 3 px left border in `--px-warn`.
- Inbox tiles: row 2 is the item title, row 4 is the source and the ref; the tile has the inline buttons Accept and Dismiss (`inbox-outbox.md` §1).
- Reminder tiles: row 2 is the reminder text, row 3 is the due time; button Done (`reminder.done`).
- A package `cardRenderer` for the card's `kind` replaces this layout (`contributions.md`).

Click, tap or Enter on a tile opens the popup. The tile is never a drag handle for text selection: text in tiles is not selectable.

### 3.2 Popup

Route `#/card/<card-id>`. Data: `job.show {id}`, `ref.get {refs}`, `outbox.list {job}`, `reminder.list {job}`. For a job:

```
┌ Upgrade the build to Node 22                                       [×] ┐
│ node22 · task · [waiting ▾] · Project: build · Labels: ci ×  [+]       │
│ [Move ▾] [Park] [Done] [Open file ↗] [Ask orchestrator…]               │
│ [Re-review] ← contributed actions                                      │
├────────────────────────────────────────────────────────────────────────┤
│ ⚑ Approve: Open the PR for the Node 22 upgrade   [Review]              │
│ ⧗ Pending: "Create a follow-up job for the runner" (4 min)             │
├ Summary ──────────────────────────────────────────────── [Edit] ───────┤
│ …Markdown…                                                             │
├ Where I am ───────────────────────────────────────────── [Edit] ───────┤
├ Next steps ───────────────────────────────────────────── [Edit] ───────┤
├ Waiting on: CI runner image from example-team                          │
├ Links ─────────────────────────────────────────────────────────────────┤
│ PR  example-org/app#412  "Node 22 upgrade"  open   primary   ↗         │
├ Outbox ────────────────────────────────────────────────────────────────┤
│ 3W1Z6Y0D  github pr.create  submitted (ask)  10:44   [Review]          │
├ Runs ──────────────────────────────────────────────────────────────────┤
│ 3  done     10:02–10:41  default  [Brief] [Report: done] [Files ▾]     │
│ 4  running  10:50–       deep     [Brief] [Files ▾]                    │
├ Notes ─────────────────────────────────────────────────────────────────┤
│ ci-images.md   [Read] [Open ↗]                                         │
├ Sessions ──────────────────────────────────────────────────────────────┤
│ worker · run 4 · live · host-orca · since 10:50         [Sessions ↗]   │
├ Reminders ─────────────────────────────────────────────────────────────┤
│ Fri 09:00  Check the runner image                   [Done]  [+ Add]    │
├ Decisions ───────────────────────────────────────────── [+ Add] ───────┤
├ Log (last 10) ─────────────────────────────────────────────────────────┤
└────────────────────────────────────────────────────────────────────────┘
```

| Part | Data | Actions (command) |
|---|---|---|
| Header | `Job`: `title`, `id`, `type`, `status`, `labels`, `waiting_on`, `outcome` | Status select → `job.move` (done asks for the outcome; waiting asks for `waiting_on`); label editor → `job.setFields` |
| Action row | Core actions, then contributed actions (`contributions.md`) | Park = `job.move {status: parked}`; Done = outcome dialog then `job.move`; Open file → §3.3; Ask orchestrator… → §3.2.1 |
| Attention and pending | The card's `attention` text; pending requests from `mail.read {box: role:orchestrator, include_acked: true}`, requests with this `job` and `resolved_at` null | The attention row is text; the Outbox section below has the Review link. A pending row shows the request text and age |
| Summary, Where I am, Next steps, and the job type's other editable sections | `sections` of `job.show` as Markdown | Edit opens a text area in place; Save (`Ctrl+Enter`) → `job.setSection {id, section, text, mode: replace, expect_rev}`. The `Card` section is a one-line field. |
| Waiting on | `waiting_on` | Edited with the status select |
| Links | `refs`, enriched by `ref.get` (`title`, `state`, `url`); `role` | Open the `url` in a new tab |
| Outbox | `outbox.list {job}`: actions in `draft`, `submitted`, `sending` or `failed` | Review → `#/action/<id>` |
| Runs | `Job.runs`: id, status, created, started, ended, tier; `run.show {job, run}` on demand for `brief`, `report` (`result`) and `work` | Brief and Report open as read-only Markdown in the popup; Files lists `work` paths and `attachments` names, each `work` path with Open ↗ (§3.3) |
| Notes | `notes` (names) | Read → `job.show {id, note}`, shown read-only in the popup; Open ↗ → §3.3 |
| Sessions | `Job.sessions`: role, run, state, host, started | Link to `#/sessions?job=<id>` |
| Reminders | `reminder.list {job}` | Done → `reminder.done`; + Add → `reminder.add {job, at, text}` |
| Decisions | `sections.Decisions` | + Add → `job.decide {id, text}` (the server adds the date) |
| Log | `sections.Log` (last 10; older entries are in `history.md`) | Read-only. "History ↗" opens `jobs/<id>/history.md` (§3.3) |

Sections are shown in the card's order. Empty sections are hidden, except Where I am and Next steps, which show "Not written yet". The Sessions and Log sections of `job.md` are generated by the server and cannot be edited. Text of each section is limited to 20,000 characters in the popup; longer text is cut with "Show the rest in the file".

Inbox, action and reminder popups use the same frame: the inbox popup is the inbox detail (`inbox-outbox.md` §1.2), the action popup is the approval view (`inbox-outbox.md` §3), and the reminder popup shows text, due time, linked job and Done.

A charter, when the job has one (`Job.charter` not null), is shown as the section "Charter" with Edit → `job.setCharter {id, text, expect_rev}`.

#### 3.2.1 Ask orchestrator

A text box: "What should the orchestrator do with this card?" Send calls `mail.send {to: role:orchestrator, kind: request, subject: "job:node22", body, job}`. The card shows the pending marker until an `answer` with `reply_to` equal to the request id arrives. If no session holds the orchestrator lease (`session.list {lease: orchestrator}` is empty), the dialog shows "The orchestrator is not running. The request will wait in its mailbox." and Send stays enabled.

### 3.3 File links

The page does not edit files. A file link calls `file.open {path, folder?}`: the server opens the file with the operating system's default program (the user's editor). `file.open` opens tracked files of the data folder (`folder` omitted) or the config folder (`folder: config`). It refuses paths under `.plexus/` and `.git/`, and files that are not regular files; the page shows the `invalid` message.

Each link shows the zone of the file (data specification, zones), so the user knows who else writes it:

| Zone | Files the page links | Chip | Who writes |
|---|---|---|---|
| Config (config folder) | Any file under `plexus.yaml`, `config/`, `custom/`, opened from the proposal view and Settings | `config` | The user. Agents propose changes (`proposals.md`). |
| Server-owned (data folder) | `jobs/<id>/job.md`, `charter.md`, `history.md`, run `brief.md` and `report.md`, `STATE.md` | `server` | The server, through commands. Agents read only. A hand edit is allowed; text in the generated Sessions and Log sections is overwritten at the next render. |
| Workspace (data folder) | `jobs/<id>/notes/*`, `jobs/<id>/runs/<run>/work/**` | `workspace` | Agents write these directly, and revise them freely. The user may edit them. |

- Attachments (`runs/<run>/attachments/`) are untracked; the popup lists their names and has no link for them.
- After a file is changed outside the page, the server commits the change as a separate commit before its next commit (data specification, hand edits). The change shows on the next `change` frame (`doc.external_edit` for server-owned and config files); the page then refetches the card and its `rev`.
- Notes and work files are free text with no structured fields. They have no revision, so editing them in an editor never causes a conflict.

## 4. Acceptance scenarios

UX-board-01. Given jobs in every status and a due reminder, then the columns are Inbox, the work columns, To do, Active, Waiting, Parked, Done, in that order, and each header shows its card count.
UX-board-02. Given the work columns of §1.3 and job `node22` (`task`, `active`, `project:build`), then it shows only in Build work; after its status becomes `waiting`, it shows only in Waiting.
UX-board-03. Given a tile dropped between two tiles of the same status, then `job.move` carries one of `before` or `after`, never both, and the board shows the next `board.show` order.
UX-board-04. Given a tile dropped on Waiting, then "Waiting on" is asked and Cancel makes no call; on Done, the outcome dialog shows and Cancelled asks for a confirm.
UX-board-05. Given a tile dropped on a label column `T`, then `job.move` adds `T`'s label; dropped on a non-label work column or on Inbox, then nothing is called and the tooltip gives the reason.
UX-board-06. Given an inbox tile dropped on Active, then the Accept form opens and nothing changes until it is submitted; after `inbox.accept`, the page calls `job.move {status: active}`.
UX-board-07. Given the Move menu, then each move it offers calls the same `job.move` a drop would.
UX-board-08. Given filters `label=project:build&needs=1` in the hash, then reloading the page shows the same filtered board.
UX-board-09. Given a job with `project:build`, when the user adds `project:ci`, then a confirm shows and one `job.setFields` replaces the label.
UX-board-10. Given the New job form, then the id follows the title until edited, a taken id shows the `conflict` message under the field, and Create opens the new card's popup.
UX-board-11. Given a card with `pending` true, then the tile has a dashed border and `⧗ Pending`; given `attention`, then the tile has the left border and the attention text in row 1.
UX-board-12. Given a popup section edit saved with `Ctrl+Enter`, then `job.setSection` carries `expect_rev`; the Sessions and Log sections have no Edit.
UX-board-13. Given Ask orchestrator with no live orchestrator lease, then the dialog says the orchestrator is not running and Send still sends the request.
UX-board-14. Given file links in the popup, then each shows its zone chip (`config`, `server` or `workspace`), attachments have no link, and a link under `.plexus/` is refused with the `invalid` message.
UX-board-15. Given a package renderer for the card's kind, then the tile frame, attention border, drag behaviour and `⋯` menu stay the core's.
