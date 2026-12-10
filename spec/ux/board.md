# Board and cards

Route `#/board`. Data: `board.show` with the active filters. Every card on the board is a card model (`schemas/card-model.schema.json`) built by the server; the page draws the model and reads no files.

## 1. Board

The board is drawn as **rows**, top to bottom. A row holds **sections** side by side; a section is one lane of cards. Each row has a bar with a collapse toggle, the row title and its card count. The Inbox is the "To triage" strip across the top of the first row, and the Outbox is a row of its own before the last row (§1.2). The status of a job decides where it sits through the section rules (§1.3), not through fixed columns.

### 1.1 Wireframe (desktop)

```
┌ Filter: [ node ] Label [any ▾] Type [any ▾] [⚑ Needs you] [⧗ Pending] ──────────────────────────────────┐
├ ▾ Incoming  5 cards                                github: ok 10:42   slack: ok 10:41 ───────────────────┤
│ ┌ To triage 2 ──────────────────────────────────────────────────────────────────────────────────────────┐ │
│ │ ┌ tile ─────────────────┐ ┌ tile ─────────────────┐                                                   │ │
│ │ │ … [Create job] [Dismiss]│ │ … [Start review] [Dismiss]│                                              │ │
│ │ └───────────────────────┘ └───────────────────────┘                                                   │ │
│ └───────────────────────────────────────────────────────────────────────────────────────────────────────┘ │
│ ┌ FYI 1 ───────┐ ┌ Alerts 1 ────┐ ┌ Reviews 1 ─────┐                                                     │
│ │ tile         │ │ tile         │ │ tile           │                                                     │
│ └──────────────┘ └──────────────┘ └────────────────┘                                                     │
├ ▾ In progress  4 cards ───────────────────────────────────────────────────────────────────────────────────┤
│ ┌ Tickets 2 ──────────────────────┐ ┌ Tasks 2 ────────────────────────┐                                 │
│ │ tile  tile                      │ │ tile  tile                      │                                 │
│ └─────────────────────────────────┘ └─────────────────────────────────┘                                 │
├ ▾ To do  5 cards ─────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌ To do 3  + ─────────────────────┐ ┌ Pending 2 ──────────────────────┐                                 │
│ └─────────────────────────────────┘ └─────────────────────────────────┘                                 │
├ ▾ Outbox  1 card ───────────────────────────────────────────────────────────  Open the Outbox ──────────┤
├ ▸ Done / Parked  6 cards ─────────────────────────────────────────────────────────────────────────────────┤
└──────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Sections are grey lanes that share the row's width, with the tiles in a grid inside. A section is at least 320 px wide and its tile grid has columns of at least 300 px, so a tile's title, type chip and id are not cut short; the tile foot wraps and chips never shrink. The page scrolls vertically. Phones: the row bars are hidden, one section is shown at a time and the section switcher lists every section (`README.md` §11).

### 1.2 Rows and sections

Rows come from the settings key `board.rows` (`schemas/board-config.schema.json`; the data specification owns the key). Absent or empty, the default rows are:

| Row | Sections (`match`) | Collapsed at first |
|---|---|---|
| Incoming (`incoming`) | FYI (`status: todo`, `type: fyi`), Alerts (`todo`, `alert`), Reviews (`todo`, `review`) | no |
| In progress (`progress`) | Tickets (`active`, type `ticket`), Tasks (`active`) | no |
| To do (`todo`) | To do (`todo`), Pending (`waiting`) | no |
| Done / Parked (`done`) | Done (`done`), Parked (`parked`) | yes |

The page adds the rest:

| Part | Holds | Order |
|---|---|---|
| To triage strip | Inbox items with status `new` (`inbox.list`), and reminders not linked to a job that are due within 24 h (`reminder.list`). The page builds their cards (§2). It is the first section of the first row and is shown only while it holds a card: there is no empty "Nothing here". | Due reminders first by `at`, then items by `received` descending |
| Job sections | The sections of `board.show` `rows`, in row and section order | `rank` ascending |
| Other | A section `unplaced` added by the server to the last row for jobs no section matches, so no job is hidden | `rank` |
| Outbox row | One section "Outbox": compact cards for outward actions awaiting the user (state `submitted`, awaiting `user`) and failed ones (`outbox.list`), newest first, each opening `#/action/<id>`. The row bar has the link "Open the Outbox" (`#/outbox`); an empty section reads "Nothing waiting". The Outbox takes no drops. | Before the row `done`, else last |

The To do section carries the `+` that opens the New job form (§1.7); it is the first section whose rule is plain `todo` with no type or label criterion.

Each row bar shows the row title and the number of cards in it, and toggles the row. The row's open or closed choice is kept per browser in `localStorage` key `px.board.rows` (row id to collapsed); with no choice the row's `collapsed` setting applies. Each section header shows its title and card count. Sections have ids; the default section ids are `fyi`, `alerts`, `reviews`, `tickets`, `tasks`, `todo`, `pending`, `done`, `parked`.

The first row's bar also shows the **integration health**: one entry per integration plugin, `<plugin>: <last poll exit> <hh:mm>` (for example `github: ok 10:42`), from `plugin.list` and `schedule.list` (`poll:<plugin>`); `<plugin>: disabled` or `: failed` for a plugin in that state. A failed poll shows its error (`last_error`, else `last_reason`) after the entry and as its tooltip, in `--px-warn`. A job that has a live `job_orchestrator` session (`session.list {state: [live]}`) carries the tag "Job orchestrator" and an accent outline on its tile. The page refreshes both on `session.*`, `schedule.run` and `plugin.state` events.

`board.show` still returns the legacy `columns` (status columns and the `board.columns` work columns, §1.3); the page draws `rows`. A server that returns no `rows` is drawn as Incoming (work columns), In progress (Active, Waiting), To do (To do, Parked) and Done.

### 1.3 Section rules

A section is `{id, title, match}`. `match` is an object whose criteria must all match:

| Criterion | Matches a card when |
|---|---|
| `status` | its status is one of the values |
| `type` | its job type is one of the values |
| `labels_any` | it has at least one of the labels |
| `labels_all` | it has every one of the labels |
| `ref_system` | one of its refs has a system in the values |
| `ref_kind` | one of its refs has a kind in the values |

A criterion that is absent matches every card. Placement is made by the server in `board.show`:

1. For each job, the sections are tested in row order, then section order. The job goes in the first section whose `match` is true for it. A section id used twice keeps its first. This is why the default To do section holds the `todo` jobs the Incoming sections did not claim.
2. A job no section matches goes in the section `unplaced` ("Other") of the last row.
3. Each job appears in exactly one section.

Worked example:

```yaml
board:
  rows:
    - id: work
      title: Work
      sections:
        - id: reviews
          title: Reviews
          match: {type: [review], status: [todo, active]}
        - id: build
          title: Build work
          match: {status: [active], labels_all: ["project:build"]}
        - id: rest
          title: Everything else
          match: {status: [todo, active, waiting]}
```

With these rows, job `node22` (`type: task`, `status: active`, `labels: [project:build]`) goes in Build work. If its status becomes `waiting`, it goes in Everything else, because the Build rule needs `active`. A job of type `review` in `todo` goes in Reviews.

A **label section** is a section whose `match` has exactly one label criterion with exactly one label (`labels_all: [L]` or `labels_any: [L]`). A drop on a label section adds that one label (§1.4). A **typed section** has a `type` criterion.

The older setting `board.columns` (work columns `{id, title, match}`, same `match`) still fills the legacy `columns` of `board.show` and has no effect on the rows. Settings > Board edits it (`settings.md` §1).

### 1.4 Drag and drop

A drag starts after the pointer moves 6 px with the button held, or after a 300 ms long press on touch-capable desktops. While dragging, sections that take the card are outlined in `--px-accent`; the others are dimmed and show the reason on hover.

A drop on a section sets the job's status to the first value of the section's `match.status` when the job's status is not in it, and applies the `job.move` rules of that status.

| Drag | Drop on | Command | Rules |
|---|---|---|---|
| Job tile | Same section, new position | `job.move {id, before, after, expect_rev}` | `before` or `after` is the id of the neighbour at the drop point that has the job's status; neither is sent when no such neighbour exists (the job takes the last rank of its status) |
| Job tile | A section whose rule takes it | `job.move {id, before?, after?, status?, type?, add_labels?, remove_labels?}` | `status` as above. If the job leaves a label section, that label is removed in the same call (`remove_labels`); dropping on a label section adds its label. `type` changes the job's type as below. |
| Job tile | A section whose status is `waiting` | Prompt "Waiting on", then `job.move {id, before?, after?, status: waiting, waiting_on}` | `waiting_on` is required; Cancel aborts the move |
| Job tile | A section whose status is `done` | Dialog: outcome `Completed` (default), `Cancelled` or `Dismissed`; Cancelled needs a confirm, Dismissed none. Then `job.move {id, status: done, outcome}` | No neighbour is sent |
| Job tile | A section the card cannot match | Not allowed | Tooltip: "The card does not match this column's rule" |
| Job tile | Other | Not allowed | Tooltip: "These jobs match no section; edit the card or the board rows" |
| Job tile | To triage strip | Not allowed | Tooltip: "Only new items and due reminders show in the Inbox" |
| Job tile | Outbox | Not allowed | Tooltip: "The Outbox row shows actions waiting for you" |
| Inbox tile | A section whose status is `todo`, `active` or `parked` | Opens the Accept form (`inbox-outbox.md` §1.3) prefilled with the section's label and, for a typed section, its first type; after `inbox.accept`, the page calls `job.move {id, status}` when the target status is not `todo` | Nothing changes until the form is submitted. A section of another status is refused: "Accept the item into To do, Active or Parked first". |
| Done tile | Any other section | As a job tile; `job.move` clears the outcome | |

**Type.** A drop can change the job's type, in the same `job.move` as its status and rank (`type` is an argument of `job.move` and `job.setFields`). On a typed section the job takes the section's first type, unless its type is one of the section's types. On a section with no type rule, a job whose type some other section selects becomes `task` when the section takes `active` jobs (Tasks), or when the job would be placed back in a typed section above it (To do); Pending, Parked and Done keep the type. A change shows the tooltip "Drop to make this a <type>". A drop is refused when the job still fails the section's other criteria after the type change (labels aside).

`before` and `after` are never both sent. After the command returns, the page applies the next `board.show`. If the server placed the card in a different section from the drop target, the page shows "node22 is in <section>".

### 1.4.1 Card menu

The tile's `⋯` button (accessible name "Actions for <id>", key `m`) and a right-click on a job tile (not with Shift) open one dropdown menu (`role=menu`) under the button or at the pointer. It lists, in groups separated by a rule:

1. Move to <each other section that takes the card>, by the same rules as a drop. The menu offers no section that refuses the card.
2. Move to top, Move up, Move down, Move to bottom (`job.move` with the new neighbours).
3. Labels… (a dialog with the label editor, §1.6) and Chat about this (opens the Chat panel and adds `About job:<id> (<title>): ` to the message box).
4. The actions that packages contribute (`contributions.md`).

Arrow keys move through the items, Home and End go to the ends, Enter runs one, Escape and a click outside close the menu, Tab closes it, and focus returns to `⋯`. There is no "Open workspace": no command shows a session's workspace.

Alt+Left and Alt+Right move the focused card to the previous or next section that takes it (`README.md` §12.1).

### 1.5 Filters

| Control | Matches | Applied by | URL parameter |
|---|---|---|---|
| Text | Case-insensitive substring of the card text | `board.show {text}` | `q` |
| Label | One label, including `project:<name>`; options from the labels on the board | `board.show {label}` | `label` |
| Type | Job type | `board.show {type}` | `type` |
| Needs you | Cards whose `attention` is not null | The page, on the cards returned | `needs=1` |
| Pending | Cards whose `pending` is true | The page, on the cards returned | `pending=1` |

The header's Project select (Board only, `README.md` §3) sets the Label filter to a `project:` label. The page applies the Text filter to the inbox cards' title and text; a Label or Type filter hides them all. Filters are kept in the hash (`#/board?label=project:build&needs=1`) so a filtered board can be bookmarked. `Esc` in the text box clears it.

### 1.6 Labels and projects

- A project is the label `project:<name>`. A tile shows the project name without the prefix as its first chip. The popup shows labels in two groups: Project and Labels.
- The label editor is in the popup header and in the card menu's Labels… dialog: chips with `×` to remove, and an input with suggestions from the labels on the board. Enter adds. Each change calls `job.setFields {id, add_labels, remove_labels, expect_rev}`.
- Labels are validated by the server against the data specification's label rule; an `invalid` result shows the message under the input.
- A job may have at most one `project:` label; adding a second replaces the first in one `job.setFields` call, after a confirm "Move node22 from project build to project ci?".

### 1.7 New job

The `+` in the To do section header opens:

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
| Loading | Each section shows 3 skeleton tiles |
| Empty board (no jobs, no inbox) | Centre text: "No jobs yet. Create one with + in To do, or accept an item from the inbox." |
| Empty section | "Nothing here" in `--px-muted` dashed box; the Outbox says "Nothing waiting"; the To triage strip is not shown |
| Error | `README.md` §5 |
| Offline | Tiles greyed; drag disabled; card menu disabled |

## 2. Card model

The server builds one card model per job in `board.show`. The schema is `schemas/card-model.schema.json`, the API's `CardModel`:

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | `job:<type>`, `inbox:<system>`, `action:<integration>` or `reminder` (and `ref:<system>/<kind>` for ref chips). A card renderer matches on it. |
| `id` | string | `job:<id>`, `inbox:<id>`, `action:<id>` or `reminder:<id>` |
| `title` | string | Job title; item title; action summary; reminder text |
| `tile` | string | One-line tile text: the first line of the job card's `## Card` section |
| `status` | string or null | Job status, inbox status or action state |
| `outcome` | string or null | `completed`, `cancelled` or `dismissed` for a done job; else null |
| `waiting_on` | string or null | What a waiting job waits on; else null |
| `labels` | string[] | Labels; the project is the `project:<name>` label |
| `refs` | ref[] | `{system, kind, id, role}`; title, state and url come from `ref.get` |
| `pending` | boolean | A request about this card has no answer yet |
| `attention` | string or null | Why the card needs the user |
| `status_line` | string, optional | The first `Status:` line of the job's Summary, at most 200 characters; present only when the Summary has one |
| `next_line` | string, optional | The first `Next:` line of the Summary, at most 200 characters; present only when the Summary has one |
| `rank` | string or null | Job rank, never shown |
| `rev` | string or null | Job revision, sent as `expect_rev` when reordering (README section 10); null for other cards |
| `ext` | object | `ext.<plugin-id>.*` fields; unknown to the core |
| `updated` | timestamp | When the card's source last changed |

The page builds inbox cards from `inbox.list` (`kind: inbox:<source>`, for an integration poll `inbox:<system>`, `title`, `tile` = the item's summary, `status`, `refs`, and the item's `url`, `key` and kind for the buttons and the title link) and reminder cards from `reminder.list` (`kind: reminder`, `title` = the text, `tile` = the due time). They have the same fields, so renderers treat all cards alike.

Fields the table does not settle for each source:

- Job card: `attention` is `Approve: <summary>` of the earliest action of the job in state `submitted` awaiting the user, else null. `status_line` and `next_line` come from the Summary section (`data` specification, job card); they are absent when the Summary has no such line.
- Action card: `tile` is `<integration> <action>`; `refs` and `labels` are `[]`; `attention` is `Approve: <summary>` when the action is submitted and awaiting the user, else null; `updated` is the action's `updated`; `rank` is null.
- Reminder card: `status` is null; `tile` and `updated` are the reminder's `at`; `refs` is `[]`; `attention` is null.
- Inbox card: `kind` is `inbox:<source>`; `tile` is the item's `summary`, or empty; `updated` is the item's `updated`.

## 3. The card at three levels

### 3.1 Tile

```
┌──────────────────────────────────────┐
│ ⚑ Approve: Open the PR for Node 22   │  row 1: attention, pending (only when present)
│ Upgrade the build to Node 22         │  row 2: title (a link when the card has a url)
│ Status: runner image rebuilt         │  row 3: Status line (only when present)
│ Next: re-run the CI matrix           │  row 4: Next line (only when present)
│ node22 [waiting] build task #412 3h  │  row 5: id, status pill, chips, age, outcome mark
│ Waiting on the CI runner image       │  row 6: tile text
│ [Create job] [Dismiss]               │  buttons (triage tiles only)
└──────────────────────────────────────┘
```

| Row | Field | Display limit |
|---|---|---|
| 1 | `attention`; `⧗ Pending` when `pending` | 1 line, ellipsis |
| 2 | `title`, bold | 2 lines, ellipsis |
| 3, 4 | `status_line` as "Status: …" and `next_line` as "Next: …", when present | 1 line each, ellipsis; the whole text is the tooltip |
| 5 | Job id (or short id); the status as a small outlined pill with a dot in the status colour (job cards only); chips: the project name, the job type from `kind` (omitted for `task`), the id of the first ref with role `primary`, then one chip per other ref; the time since `updated` ("3h"). A done job also shows `✓` for `completed`, `✕` for `cancelled` or `⊘` for `dismissed` (its accessible label is the outcome) | 1 line, wrapping; at most 4 chips, then `+n`; chips never shrink |
| 6 | `tile`; for a waiting job with an empty `tile`, "Waiting on " + `waiting_on`; omitted when both are empty | 3 lines, ellipsis |

- The `⋯` menu button sits on the job tile (§1.4.1); it is not part of the rows above.
- A card with `pending` has a dashed border and its title in `--px-muted`; it can still be opened and dragged.
- A card with `attention` has a 3 px left border in `--px-warn`.
- A job with status `active` has a left accent in `--px-accent`. The status pill has a dot in the status colour: `active` in `--px-ok`, `waiting` in `--px-warn`, `done` in `--px-info`, `parked` with a dashed outline. A job with a live job orchestrator has an accent outline and the tag "Job orchestrator" (§1.2).
- **Title links.** The title of any job card is a link to the `url` of its primary ref, from `ref.get`. A secondary ref is used only when the job has no primary ref; a job with a primary ref whose URL is unknown shows plain text and never links to another ref. For example: a `ticket` card links to its Jira issue and a `review` card to its GitHub pull request. The title of a raw inbox tile links to the item's `url`, and so does the inbox popup's title. The link opens in a new tab (`target=_blank`, `rel="noopener noreferrer"`); a click on it does not open the popup and does not start a drag. The board asks `ref.get` once for the refs of the linked tiles; with no URL the title is plain text. Only `http` and `https` addresses are followed. `inbox.accept` seeds the job's first ref with the item's `url` (`ref.get` keeps it when the integration has none), so a job made from an item keeps its link.
- **Triage tiles.** Buttons sit under the tile text:
  - Inbox tile: **Create job** (opens the Accept form, `inbox-outbox.md` §1.3; its Type is a select of `jobType.list`) and **Dismiss** (asks a short, optional reason in a dialog, then `inbox.dismiss {id, reason?}`; a toast "Dismissed: <title>" offers Undo, which calls `inbox.restore`). A GitHub pull request item has **Start review** in place of Create job (`inbox-outbox.md` §1.3).
  - Reminder tile: **Done** (`reminder.done`).
  - A job tile in a section of the row `incoming`: **Dismiss** and **Start work**. Dismiss calls `job.move {id, status: done, outcome: dismissed}`, after the confirm "Dismiss <id>?" unless the job's type is `fyi`; its toast offers Undo, which calls `job.move {id, status: todo}`. Start work is §3.2.2.
- Inbox tiles: row 2 is the item title, row 5 is the short id and the refs, and row 6 is the item's summary.
- Reminder tiles: row 2 is the reminder text, row 6 is the due time.
- A package `cardRenderer` for the card's `kind` replaces this layout (`contributions.md`).

Click, tap or Enter on a tile opens the popup. The tile is never a drag handle for text selection: text in tiles is not selectable.

### 3.2 Popup

Route `#/card/<card-id>`. Data: `job.show {id}`, `ref.get {refs}`, `outbox.list {job}`, `reminder.list {job}`. Clicking the backdrop closes it, as `Esc` and the close button do. For a job:

```
┌ Upgrade the build to Node 22                                       [×] ┐
│ node22 · [task ▾] · (○)(▶)(⧗)(⏸)(✓) · Project: build · Labels: ci ×  [+]│
│ [Dismiss] [Start work] [Ask orchestrator…]                             │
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
├ Files ─────────────────────────────────────────────────────────────────┤
│ Job file        jobs/node22/job.md                 [View ↗] [Edit ↗]   │
│ Run 3 report    jobs/node22/runs/3/report.md       [View ↗] [Edit ↗]   │
│ Run 4 brief     jobs/node22/runs/4/brief.md        [View ↗] [Edit ↗]   │
│ Note: ci-images.md  jobs/node22/notes/ci-images.md [View ↗] [Edit ↗]   │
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
| Header | `Job`: `title` (a link when the job has a ref url, §3.1), `id`, `type`, `status`, `labels`, `waiting_on`, `outcome` | Type select (the job types of `jobType.list`) → `job.setFields {id, type, expect_rev}`; status row → `job.move` (§3.2.0); label editor → `job.setFields` |
| Action row | A **Review** button for a `review` job; **Dismiss** and **Start work** for a triaged job (§3.2.2); Ask orchestrator…; then contributed actions (`contributions.md`) | Review → §3.2.0; Dismiss and Start → §3.2.2; Ask orchestrator… → §3.2.1 |
| Attention and pending | The card's `attention` text; pending requests from `mail.read {box: role:orchestrator, include_acked: true}`, requests with this `job` and `resolved_at` null | The attention row is text; the Outbox section below has the Review link. A pending row shows the request text and age |
| Summary, Where I am, Next steps, and the job type's other editable sections | `sections` of `job.show` as Markdown | Edit opens a text area in place; Save (`Ctrl+Enter`) → `job.setSection {id, section, text, mode: replace, expect_rev}`. The `Card` section is a one-line field. A section shows its text and nothing else (no stray "null" after it). |
| Waiting on | `waiting_on` | Edited with the status row |
| Links | `refs`, enriched by `ref.get` (`title`, `state`, `url`); `role` | Open the `url` in a new tab |
| Files | The job's files (§3.3): `job.md`, each finished run's report and each run's brief, the notes, then the registered files of the card's `Files` section | View and Edit on each row |
| Outbox | `outbox.list {job, state}`: actions in `submitted`, `sending` or `failed` (never `draft`) | Review → `#/action/<id>` |
| Runs | `Job.runs`: id, status, created, started, ended, tier; `run.show {job, run}` on demand for `brief`, `report` (`result`) and `work` | Brief and Report open as read-only Markdown in the popup; Files lists `work` paths and `attachments` names, each `work` path with Open ↗ (§3.3) |
| Notes | `notes` (names) | Read → `job.show {id, note}`, shown read-only in the popup; Open ↗ → §3.3 |
| Sessions | `Job.sessions`: role, run, state, host, started | Link to `#/sessions?job=<id>` |
| Reminders | `reminder.list {job}` | Done → `reminder.done`; + Add → `reminder.add {job, at, text}` |
| Decisions | `sections.Decisions` | + Add → `job.decide {id, text}` (the server adds the date) |
| Log | `sections.Log` (last 10; older entries are in `history.md`) | Read-only. "History ↗" opens `jobs/<id>/history.md` (§3.3) |

**Stale revision on field edits.** The type select and the label editor (here and in the card menu) send `job.setFields` with `expect_rev`. On a `conflict` the page reloads the job (`job.show`), builds the change again from the current job and sends it once with the current `rev`, without a dialog; a second `conflict`, or a change that no longer applies, sends nothing more and shows an error toast ("Not saved: ..."). A failed edit is never silent. Text edits (sections, charter) keep the conflict dialog of README section 10.

Sections are shown in the card's order. Empty sections are hidden, except Where I am and Next steps, which show "Not written yet". The Sessions and Log sections of `job.md` are generated by the server and cannot be edited. The `Files` section text of `job.md` is not shown as a section: the Files part above replaces it. Text of each section is limited to 20,000 characters in the popup; longer text is cut with "Show the rest in the file".

Inbox, action and reminder popups use the same frame: the inbox popup is the inbox detail (`inbox-outbox.md` §1.2), the action popup is the approval view (`inbox-outbox.md` §3), and the reminder popup shows text, due time, linked job and Done.

A charter, when the job has one (`Job.charter` not null), is shown as the section "Charter" with Edit → `job.setCharter {id, text, expect_rev}`.

#### 3.2.0 Status row and Review

The status is one row of five small icon buttons: To do (○), Active (▶), Waiting (⧗), Parked (⏸) and Done (✓). Each has the status as its accessible name and tooltip; the current one is pressed (`aria-pressed`). A click calls `job.move {id, status}`: Waiting asks "Waiting on" (required; Cancel makes no call), Done asks the outcome as a drop does (§1.4). There are no separate Park, Done or Move buttons.

A `review` job has a **Review** button (an external-window icon) that opens its newest finished run report with View (§3.3) in a new tab; with no report it reads "Review: no report yet" and does nothing.

#### 3.2.1 Ask orchestrator

A text box: "What should the orchestrator do with this card?" Send calls `mail.send {to: role:orchestrator, kind: request, subject: "job:node22", body, job}`. The card shows the pending marker until an `answer` with `reply_to` equal to the request id arrives. If no session holds the orchestrator lease (`session.list {lease: orchestrator}` is empty), the dialog shows "The orchestrator is not running. The request will wait in its mailbox." and Send stays enabled.

#### 3.2.2 Triaged jobs: Dismiss and Start

A job that sits in the Incoming row (or, with no board loaded, a `todo` job of type `fyi`, `alert` or `review`) shows **Dismiss** and a Start button in the popup's action row, as on its tile (§3.1). The Start button is named by the job's type:

| Type | Button | Start does |
|---|---|---|
| `alert` | Start investigation | `mail.send {to: role:orchestrator, kind: request, subject: "job:<id>", job: <id>, body: "Start the investigation for alert job <id> per my playbook; move it to Active when running"}`; the job does not move, and shows Pending until the request is answered; toast "Asked the orchestrator to start the investigation: <id>" |
| `review` | Start review | The same, with body "Start the PR review for job <id> per my playbook"; toast "Asked the orchestrator to start the review: <id>" |
| `fyi` | Start work | One `job.move {id, status: active, type: task}`: the job becomes a `task` |
| other | Start work | `job.move {id, status: active}` |

For `alert` and `review` the orchestrator, not the page, starts the work, because the playbook for it is the user's (`instructions` specification, triage).

### 3.3 File links

The popup's **Files** part lists every file of the job, one row each: a label, **View** and **Edit**. The path is not shown. A label too long for the row is cut with an ellipsis on one line, and its title tooltip holds the full label; View and Edit keep their size at every width.

| Row | Path |
|---|---|
| Job file | `jobs/<id>/job.md` |
| Run <n> report ("Review report" for a `review` job; "Review report, run <n>" with several) | `jobs/<id>/runs/<n>/report.md`, for each finished run (`done`, `partial`, `failed`) |
| Run <n> brief | `jobs/<id>/runs/<n>/brief.md`, for each run |
| Note: <name> | `jobs/<id>/notes/<name>` |
| Registered files | The files of the card's `Files` section, with the label given there |

- **View** opens `/view?path=<path>` in a new tab: the server renders a `.md` or `.txt` file of the data folder as a standalone page (API `http.md`). It is offered only for those two extensions. The page is read-only and carries the same credential as the dashboard.
- **Edit** calls `file.open {path, folder?}`: the server opens the file with the operating system's default program (the user's editor). `file.open` opens tracked files of the data folder (`folder` omitted) or the config folder (`folder: config`). It refuses paths under `.plexus/` and `.git/`, and files that are not regular files; the page shows the `invalid` message. A file that does not exist shows "Not written yet".

The page does not edit files itself. Each row's Edit shows the zone of the file (data specification, zones), so the user knows who else writes it. View and Edit are the same size of button, the zone chip has a tooltip, and a legend under the list reads "View opens the file here, in a new tab. Edit opens it in your editor." followed by what the `server` zone means:

| Zone | Files the page links | Chip | Who writes |
|---|---|---|---|
| Config (config folder) | Any file under `plexus.yaml`, `config/`, `custom/`, opened from the proposal view and Settings | `config` | The user. Agents propose changes (`proposals.md`). |
| Server-owned (data folder) | `jobs/<id>/job.md`, `charter.md`, `history.md`, run `brief.md` and `report.md`, `STATE.md` | `server` | The server, through commands. Agents read only. A hand edit is allowed; text in the generated Sessions and Log sections is overwritten at the next render. |
| Workspace (data folder) | `jobs/<id>/notes/*`, `jobs/<id>/runs/<run>/work/**` | `workspace` | Agents write these directly, and revise them freely. The user may edit them. |

- Attachments (`runs/<run>/attachments/`) are untracked; the popup lists their names and has no link for them.
- After a file is changed outside the page, the server commits the change as a separate commit before its next commit (data specification, hand edits). The change shows on the next `change` frame (`doc.external_edit` for server-owned and config files); the page then refetches the card and its `rev`.
- Notes and work files are free text with no structured fields. They have no revision, so editing them in an editor never causes a conflict.

## 4. Acceptance scenarios

UX-board-01. Given jobs in every status and a due reminder, then the rows are Incoming (To triage, FYI, Alerts, Reviews), In progress (Tickets, Tasks), To do (To do, Pending), Outbox and Done / Parked, in that order, and each section header shows its card count.
UX-board-02. Given the rows of §1.3 and job `node22` (`task`, `active`, `project:build`), then it shows only in Build work; after its status becomes `waiting`, it shows only in the first section that matches, and a job in no section shows in Other.
UX-board-03. Given a tile dropped between two tiles of the same status, then `job.move` carries one of `before` or `after`, never both, and the board shows the next `board.show` order.
UX-board-04. Given a tile dropped on a section of status `waiting`, then "Waiting on" is asked and Cancel makes no call; on a section of status `done`, the outcome dialog shows and Cancelled asks for a confirm.
UX-board-05. Given a tile dropped on a label section `T`, then `job.move` adds `T`'s label; dropped on a typed section of another type, then one `job.move` carries the new type and the tooltip says "Drop to make this a <type>"; dropped on the Outbox, then nothing is called and the tooltip gives the reason.
UX-board-06. Given an inbox tile dropped on Tasks, then the Accept form opens and nothing changes until it is submitted; after `inbox.accept`, the page calls `job.move {status: active}`.
UX-board-07. Given the card menu's moves, then each move it offers calls the same `job.move` a drop would.
UX-board-08. Given filters `label=project:build&needs=1` in the hash, then reloading the page shows the same filtered board.
UX-board-09. Given a job with `project:build`, when the user adds `project:ci`, then a confirm shows and one `job.setFields` replaces the label.
UX-board-10. Given the New job form, then the id follows the title until edited, a taken id shows the `conflict` message under the field, and Create opens the new card's popup.
UX-board-11. Given a card with `pending` true, then the tile has a dashed border and `⧗ Pending`; given `attention`, then the tile has the left border and the attention text in row 1.
UX-board-12. Given a popup section edit saved with `Ctrl+Enter`, then `job.setSection` carries `expect_rev`; the Sessions and Log sections have no Edit.
UX-board-13. Given Ask orchestrator with no live orchestrator lease, then the dialog says the orchestrator is not running and Send still sends the request.
UX-board-14. Given file links in the popup, then each shows its zone chip (`config`, `server` or `workspace`), attachments have no link, and a link under `.plexus/` is refused with the `invalid` message.
UX-board-15. Given a package renderer for the card's kind, then the tile frame, attention border, drag behaviour and `⋯` menu stay the core's.
UX-board-groups-01. Given the rows, then each is collapsible with its card count, Done / Parked starts collapsed, and the user's choice survives a reload (`px.board.rows`).
UX-board-groups-02. Given a job with a live job orchestrator, then its tile is tagged "Job orchestrator"; the first row's bar shows each integration's last poll, and a failed poll's error.
UX-board-outbox-01. Given actions awaiting the user and failed ones, then the Outbox row between To do and Done / Parked shows them, each linking to its action.
UX-board-menu-01. Given a right-click on a job tile and the `⋯` button, then both open the same menu; arrows, Enter and Escape work and focus returns to `⋯`.
UX-board-menu-02. Given the menu, then Labels… edits the labels and Chat about this puts `About job:<id> (<title>): ` in the chat box.
UX-board-popup-01. Given a popup section, then it shows its text and nothing else.
UX-board-popup-02. Given the popup's status row, then one button per status changes it, Waiting and Done still ask, and a click on the backdrop closes the popup.
UX-board-popup-03. Given the popup's type select, then it lists the job types and changes the type with `job.setFields`.
UX-board-popup-04. Given a type change whose `expect_rev` is stale (another writer changed the job after the popup loaded it), then the popup reloads the job and sends the change once more when it still applies; when it no longer applies (the job already has that type), it sends nothing and shows an error toast "Not saved: <id> changed meanwhile and this change no longer applies."
UX-board-popup-05. Given a label change whose `expect_rev` is stale, then the popup reloads the job, builds the change again from its current labels and sends it once more, without a toast.
UX-board-popup-06. Given a job with a `draft`, a `submitted` and a `failed` action, then the popup asks `outbox.list {job}` for `submitted`, `sending` and `failed`, and its Outbox section lists two rows and no draft.
UX-board-triage-01. Given a To triage tile, then it has Create job and Dismiss; Create job opens the Accept form with the job types.
UX-board-triage-02. Given Dismiss on an inbox tile, then a short optional reason is asked and sent with `inbox.dismiss`, and the toast's Undo calls `inbox.restore`.
UX-board-triage-03. Given a triaged job in the row Incoming, then it has Dismiss and a Start button: an `fyi` is dismissed without a confirm, a `review` asks first, and Start review sends the orchestrator a request and moves nothing.
UX-board-triage-04. Given an `alert` job, then Start investigation sends the alert request; given an `fyi` job, Start work moves it to Active as a `task` in one `job.move`.
UX-board-triage-05. Given a GitHub pull request item, then its tile and popup have Start review, which creates a `review` job titled `Review <repo>#<n> <title>` and sends the start request; other items keep Create job, and the popup has the same primary button, Create job… and a described Link to job….
UX-board-links-01. Given a job of any type with a ref url, or a raw inbox item with a `url`, then its title links to it on the tile and in the popup, in a new tab, without opening the popup.
UX-board-links-02. Given a `ticket` or `review` card, then its title links to the issue or pull request and the tile's type chip is not cut short.
UX-board-files-01. Given a job with runs and notes, then the popup lists its files with View (new tab, `.md` and `.txt` only) and Edit (`file.open`), shows no path, cuts a long label to one line with the full label in its title, and a `review` job has a Review button for its newest report.
UX-board-status-01. Given a Summary with `Status:` and `Next:` lines, then the tile shows each under the title, one line, cut to the tile, with the whole text as its tooltip.
