# Board and cards

Route `#/board`. Data: `board.show` with the active filters. Every card on the board is a card model (`schemas/card-model.schema.json`) built by the server; the page draws the model and reads no files.

## 1. Board

The board is drawn as **rows**, top to bottom. A row holds **sections** side by side; a section is one lane of cards. Each row has a bar with a collapse toggle, the row title and its card count. The Inbox is the "To triage" strip across the top of the first row, and the For your attention row, with the Outbox and Needs you sections, is the first row (§1.2). The status of a job decides where it sits through the section rules (§1.3), not through fixed columns.

### 1.1 Wireframe (desktop)

```
┌ Filter: [ node ] Label [any ▾] Type [any ▾] [⚑ Needs you] [⧗ Pending] ──────────────────────────────────┐
├ ▾ ⚑ For your attention  4 ─────────────────────────────────────────────────────  Outbox history ────────┤
│ ┌ Outbox 2 ──────────────────────────────────┐ ┌ Needs you 2 ─────────────────────────────────────────┐ │
│ │ ┌ tile ─────────────────┐ ┌ tile ─────────┐ │ │ ┌ tile ───────────────────────────┐ ┌ tile ───────┐ │ │
│ │ │ ⚑ Approve             │ │ ✕ Failed: …   │ │ │ │ ⚑ Permission needed             │ │ ⚑ Question │ │ │
│ │ │ Push iter/x           │ │ Comment …     │ │ │ │ plexus-dev-60 wants to run:     │ │ Which …     │ │ │
│ │ │ github push · app     │ │ jira comment  │ │ │ │ gh run view --log-failed 1234   │ │ [Reply]     │ │ │
│ │ │ [Review]              │ │ [Review]      │ │ │ │ [Reply] [Dismiss…] [Deny…]      │ │ [Dismiss…]  │ │ │
│ │ └───────────────────────┘ └───────────────┘ │ │ └─────────────────────────────────┘ └─────────────┘ │ │
│ │ ◔ 1 in review · ◌ 0 sending · Outbox history │ │                                                      │ │
│ └─────────────────────────────────────────────┘ └──────────────────────────────────────────────────────┘ │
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
├ ▾ Gateway  3 cards  Certificate waits on security  ⚑ Needs you  [Chat] [Refresh] ──────────────────────────────┤
│ ┌ Active 1 ───────────────────────┐ ┌ Waiting 1 ──────────────────────┐ ┌ To do 1 ──────────────────────┐ │
│ │ tile                            │ │ tile                            │ │ tile                          │ │
│ └─────────────────────────────────┘ └─────────────────────────────────┘ └───────────────────────────────┘ │
├ ▾ To do  5 cards ─────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌ To do 3  + ─────────────────────┐ ┌ Pending 2 ──────────────────────┐                                 │
│ └─────────────────────────────────┘ └─────────────────────────────────┘                                 │
├ ▸ Done / Parked  6 cards ─────────────────────────────────────────────────────────────────────────────────┤
└──────────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Sections are grey lanes that share the row's width, with the tiles in a grid inside. A section is at least 320 px wide and its tile grid has columns of at least 300 px, so a tile's title, type chip and id are not cut short; the tile foot wraps and chips never shrink. The page scrolls vertically. Phones: the row bars are hidden, except the For your attention bar, one section is shown at a time and the section switcher lists every section (`README.md` §11).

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
| Project rows | One row per open project, below the row `progress` (else after the first row), described in the next paragraphs | The project job's `rank` |
| To triage strip | Inbox items with status `new` (`inbox.list`), and reminders not linked to a job that are due within 24 h (`reminder.list`). The page builds their cards (§2). It is the first section of the first row and is shown only while it holds a card: there is no empty "Nothing here". | Due reminders first by `at`, then items by `received` descending |
| Job sections | The sections of `board.show` `rows`, in row and section order | `rank` ascending |
| Other | A section `unplaced` added by the server to the last row for jobs no section matches, so no job is hidden | `rank` |
| For your attention row | The first row, never hidden (§1.2.1). Two sections, **Outbox** and **Needs you**, built from `board.show` `needs_you`. Neither takes a drop. | First |

**Project rows.** An open project is a job of type `project` whose status is not `done` and that is on the board. Each has a row, built by the page from the cards of `board.show`: the project's card is the row's bar and is not drawn as a tile, and every card whose `project` key is the project's id and whose status is `active`, `waiting` or `todo` is taken out of the sections of §1.3 and drawn in the row's sections **Active**, **Waiting** and **To do** (section ids `project:<id>:<status>`), by status, in `rank` order. A card of the project that is `parked` or `done`, or any card of a project that is done or not on the board (for example while the Project filter selects tasks only), stays where the section rules put it. The project sections have no `+`.

The row's bar has, left to right: the toggle (a triangle, `aria-expanded`; the row starts open and the choice is kept under the row id `project:<id>` in `px.board.rows`), the project's title (a link to `#/card/job:<id>`), its top line (the `Status:` line of its Summary, else its Card line), the number of cards in the row, the marker "⚑ Needs you", the **Chat** button and the **Refresh** button. Chat does what the card menu's Chat about this does (§1.4.1) for the project's card: it adds `About job:<id> (<title>): ` to the chat box and focuses it; it has the tooltip and accessible name "Chat about <title>" and is not a write control. The marker shows when a card of the row has `attention` or `pending`, or when `job.show` of the project (`in_flight`) has a job with `needs_you` or a watched ticket that is `blocked` (project-tracking design D22); the page reads `job.show` of each open project when it loads and when the board changes. Refresh calls `project.refresh {job}` (the server refreshes the tracker items and asks the project's live orchestrator), shows "Refreshing…" while it runs and the toast "Refreshed <title>" when it succeeds, and reads `in_flight` again. Phones: the bar is hidden like the other row bars.

The To do section carries the `+` that opens the New job form (§1.7); it is the first section whose rule is plain `todo` with no type or label criterion.

Each row bar shows the row title and the number of cards in it, and toggles the row. A click on any part of the bar that is not a link or a button toggles the row too; the title link of a project row (opens the project card) and the buttons (Refresh, Chat, Outbox history) keep their own action and do not toggle. The toggle button stays focusable and keeps Enter and Space. The row's open or closed choice is kept per browser in `localStorage` key `px.board.rows` (row id to collapsed); with no choice the row's `collapsed` setting applies. Each section header shows its title and card count. Sections have ids; the default section ids are `fyi`, `alerts`, `reviews`, `tickets`, `tasks`, `todo`, `pending`, `done`, `parked`.

The first row's bar also shows the **integration health**: one entry per integration plugin, `<plugin>: <last poll exit> <hh:mm>` (for example `github: ok 10:42`), from `plugin.list` and `schedule.list` (`poll:<plugin>`); `<plugin>: disabled` or `: failed` for a plugin in that state. A failed poll shows its error (`last_error`, else `last_reason`) after the entry and as its tooltip, in `--px-warn`. A job that has a live `job_orchestrator` session (`session.list {state: [live]}`) carries the tag "Job orchestrator" and an accent outline on its tile. A job with a live worker session of a run whose `mode` is `interactive` or `yolo` (`run.list {status: [running]}`, matched to the live sessions by job and run) carries the tag "Interactive" or "Yolo" beside it; the Yolo tag and tile outline are in `--px-warn` because the session's outward actions bypass the outbox. The page refreshes the tags on `session.*` and `run.*` events. The page refreshes both on `session.*`, `schedule.run` and `plugin.state` events.

The page, as the user credential, always receives done cards and `rows`. Agent and reviewer credentials receive neither by default (api `commands/jobs.md`, `board.show`), so a page never draws from that form.

`board.show` still returns the legacy `columns` (status columns and the `board.columns` work columns, §1.3); the page draws `rows`. A server that returns no `rows` is drawn as Incoming (work columns), In progress (Active, Waiting), To do (To do, Parked) and Done.

#### 1.2.1 The For your attention row

The row is the first row of the page. The page adds it; `board.rows` does not configure it, and it is never hidden. It has a **bar** and, under it, two sections.

**Bar.** The bar is the only part drawn while the row is collapsed. It has a toggle (`aria-expanded`), the title "⚑ For your attention", the number of items, and the link "Outbox history" (`#/outbox`).

- **Anything waiting.** While Outbox or Needs you holds an item, the whole bar is filled: a background of its own, not only a coloured count or border, so that it stands out collapsed or expanded. The fill is `--px-attn-bg` with text `--px-attn-ink`, or, when any item has severity `error` (`README.md` §3.1), `--px-attn-error-bg` (the value of `--px-danger`) with `--px-attn-error-ink`. The four are theme tokens (`README.md` §13) with values for the light and the dark theme.
- **Nothing waiting.** The bar is plain, with the background of the other row bars, and reads "⚑ For your attention · Nothing needs you". The row is collapsed and draws no sections.

**Collapse.** The user collapses and expands the row with the toggle; the choice is not stored. The row expands by itself when an item key (`<kind>:<id>`, the rule of the tray's alerts, `behaviour/needs-you.md`) appears that the last draw did not have. It collapses by itself when the last item goes. The first draw opens it when there are items. The `⚑ n` flag and the `n` key open `#/board?attention=1`, which expands the row and scrolls it into view; the page then replaces the hash by `#/board`.

**Data.** Both sections are built from `board.show` `needs_you`, the data of the header flag, so the flag and the row cannot differ. An action's tile adds the target, job and policy of the matching `outbox.list {state: [submitted, sending, failed]}` row. When that read fails, the tiles stay and the Outbox footer shows the error (`role="alert"`: "Could not read the outbox actions: <message>"); it is never drawn as "Nothing waiting" or as zero in review.

| Section | Holds | Order |
|---|---|---|
| Outbox | Items `approval` and `failed_send`: one tile each. Actions in review by a reviewer and actions `sending` are not tiles. | The server's order, oldest first |
| Needs you | Items `permission`, `question`, `proposal`, `failed_delivery`, `plugin`, `schedule`, `backup`, `storage`. A config proposal is here, not in Outbox. | By kind in that order, then the server's order |

The Outbox footer reads "◔ n in review · ◌ n sending · Outbox history": `n` in review counts the actions `submitted` with `awaiting: reviewer`, `n` sending the actions `sending`. Drafts and `rejected` actions are not shown; they wait on an agent. An empty section inside an open row reads "Nothing waiting" (Outbox) or "Nothing here" (Needs you). Neither section takes a drop (§1.4).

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
| Job tile | A project section | `job.setFields {id, project}` when the card is not in that project, then `job.move` with the section's status and the drop position (none when neither changes) | The drop does not change the type. A `review` or `project` job is refused: "A review stays in Reviews; it cannot be in a project" or "A project cannot be in a project" |
| Job tile in a project section | Any other section that takes it | `job.move` as for that section, then `job.setFields {id, project: null}` | A card that is in no project row (a parked task, for example) keeps its `project` when moved |
| Job tile | A section the card cannot match | Not allowed | Tooltip: "The card does not match this column's rule" |
| Job tile | Other | Not allowed | Tooltip: "These jobs match no section; edit the card or the board rows" |
| Job tile | To triage strip | Not allowed | Tooltip: "Only new items and due reminders show in the Inbox" |
| Job tile | Outbox or Needs you | Not allowed | Tooltip: "The For your attention row shows what waits for you" |
| Inbox tile | A project section | As the next row, and after `inbox.accept` the page calls `job.setFields {id, project}` | |
| Inbox tile | A section whose status is `todo`, `active` or `parked` | Opens the Accept form (`inbox-outbox.md` §1.3) prefilled with the section's label and, for a typed section, its first type; after `inbox.accept`, the page calls `job.move {id, status}` when the target status is not `todo` | Nothing changes until the form is submitted. A section of another status is refused: "Accept the item into To do, Active or Parked first". |
| Done tile | Any other section | As a job tile; `job.move` clears the outcome | |

**Type.** A drop can change the job's type, in the same `job.move` as its status and rank (`type` is an argument of `job.move` and `job.setFields`). On a typed section the job takes the section's first type, unless its type is one of the section's types. On a section with no type rule, a job whose type some other section selects becomes `task` when the section takes `active` jobs (Tasks), or when the job would be placed back in a typed section above it (To do); Pending, Parked and Done keep the type. A change shows the tooltip "Drop to make this a <type>". A drop is refused when the job still fails the section's other criteria after the type change (labels aside).

`before` and `after` are never both sent. After the command returns, the page applies the next `board.show`. If the server placed the card in a different section from the drop target, the page shows "node22 is in <section>".

### 1.4.1 Card menu

The tile's `⋯` button (accessible name "Actions for <id>", key `m`) and a right-click on a job tile (not with Shift) open one dropdown menu (`role=menu`) under the button or at the pointer. It lists, in groups separated by a rule:

1. Move… (`aria-haspopup="menu"`), which opens a submenu (`role=menu`, named "Move…") beside it holding two groups separated by a rule:
   - Move to <each other section that takes the card>, by the same rules as a drop (a project's section is named "<project title>: <section>"). The menu offers no section that refuses the card.
   - Move to top, Move up, Move down, Move to bottom (`job.move` with the new neighbours). A step that has no effect (Move up on the first card) is not offered.

   The item is absent when the card has no move to offer.
3. Start interactive run… and Start yolo session… (§1.4.2).
4. Labels… (a dialog with the label editor, §1.6) and Chat about this (opens the Chat panel and adds `About job:<id> (<title>): ` to the message box).
5. Go to session, when the job has a live session and the host can focus (§1.4.3).
6. The actions that packages contribute (`contributions.md`).

Arrow keys move through the items, Home and End go to the ends, Enter runs one, Escape and a click outside close the menu, Tab closes it, and focus returns to `⋯`. On Move…, Right, Enter or a click opens the submenu and focuses its first item; Left or Escape closes only the submenu and focus returns to Move…; a click on a submenu item or Enter on it runs it and closes the whole menu.

### 1.4.3 Go to session

The card menu, the project row bar (§1.2) and the popup action row (§3.2) offer Go to session when the job has a live session and `host.status` `capabilities.focus` is true. The sessions are those `session.list {state: [live], job}` returns: each worker, named "Worker of run <n>", and the job orchestrator. With one session the control reads "Go to session"; with several, the menu entry is a submenu "Go to session…" and the row and popup show one button each, "Go to worker of run <n>" and "Go to job orchestrator". With no live session, or a host that cannot focus, the control is absent.

Choosing one calls `session.focus {session}`. The host brings the session's workspace forward; it may not be able to select the session's own chat (`plugin/host.md` 2.6, 6). A failed call shows its error as a toast.

### 1.4.2 Start interactive run and Start yolo session

Both items open a dialog with a brief box, a **Where** choice and a Start button, and call, with the user credential, `run.create {job, mode, brief?}` and then `session.start {role: worker, job, run, placement?}` with the new run's id. The run reports to the job orchestrator when that lease is held (`behaviour/runs-sessions.md`).

Where is a group of radio buttons; the first is selected when the dialog opens:

| Where | Fields | `placement` sent |
|---|---|---|
| Default folder | none | none: the session starts in the folder the server chooses |
| Existing worktree | A select of the worktrees the job's earlier sessions ran in (the distinct `host_ref.worktree` of `session.list {job}`), ending with "Other path…"; a path box shows for "Other path…", and is the only control when the job has no such worktree | `{kind: worktree, path}` |
| New worktree | Repository (a path, empty at first), Branch (prefilled `iter/<id>-<mode>`), Base (prefilled `origin/main`) | `{kind: new_worktree, repo, branch, base?}`; an empty Base sends no `base` |
| Folder | A path box | `{kind: folder, path}` |

Start stays disabled while a field its choice needs (a path, or the repository and the branch) is empty. The server checks the placement (`runs-sessions.md`); the dialog does not.

| Item | Dialog | Brief | `mode` |
|---|---|---|---|
| Start interactive run… | "Start interactive run: <id>" | Required; Start stays disabled while the box is empty | `interactive` |
| Start yolo session… | "Start yolo session: <id>", with the line "A yolo session bypasses the outbox and has no Plexus permission rules: what it sends goes out without your approval." in `--px-warn` | Optional; an empty box sends no `brief` | `yolo` |

On success the dialog closes and a toast reads "Started interactive run: <id> run <n>" or "Started yolo session: <id> run <n>". A failure of `run.create` shows its toast and keeps the dialog open. A failure of `session.start` keeps the dialog open, shows its message in the dialog (a line in `--px-danger` above the buttons) as well as in a toast, and leaves the run created by the first call `planned`; Start then calls only `session.start` for that run, so a corrected placement does not leave a second planned run.

Alt+Left and Alt+Right move the focused card to the previous or next section that takes it (`README.md` §12.1).

### 1.5 Filters

| Control | Matches | Applied by | URL parameter |
|---|---|---|---|
| Text | Case-insensitive substring of the card text | `board.show {text}` | `q` |
| Label | One label; options from the labels on the board | `board.show {label}` | `label` |
| Project | Job cards whose `project` key is this job id; options are the open jobs of type `project` on the board | `board.show {project}` | `project` |
| Type | Job type | `board.show {type}` | `type` |
| Needs you | Cards whose `attention` is not null | The page, on the cards returned | `needs=1` |
| Pending | Cards whose `pending` is true | The page, on the cards returned | `pending=1` |

The header's Project select (Board only, `README.md` §3) sets the Project filter. The page applies the Text filter to the inbox cards' title and text; a Label, Project or Type filter hides them all. Filters are kept in the hash (`#/board?project=build&needs=1`) so a filtered board can be bookmarked. `Esc` in the text box clears it.

### 1.6 Labels and projects

- A project is a job of type `project`; a job belongs to it through its `project` key (behaviour `jobs.md`, "Projects"). The label `project:<name>` has no special meaning: it is a plain label. A tile shows the job's project id as its first chip. The popup shows "Project: <id>" when the job has one, and the labels.
- The label editor is in the popup header and in the card menu's Labels… dialog: chips with `×` to remove, and an input with suggestions from the labels on the board. Enter adds. Each change calls `job.setFields {id, add_labels, remove_labels, expect_rev}`.
- Labels are validated by the server against the data specification's label rule; an `invalid` result shows the message under the input.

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
| Empty board (no jobs, no inbox) | Centre text: "No jobs yet. Create one with + in To do, or accept an item from the inbox." The For your attention row is drawn above it. |
| Empty section | "Nothing here" in `--px-muted` dashed box; the Outbox section says "Nothing waiting"; the To triage strip is not shown |
| Error | `README.md` §5 |
| Offline | Tiles greyed; drag disabled; card menu disabled |

## 2. Card model

The server builds one card model per job in `board.show`. The schema is `schemas/card-model.schema.json`, the API's `CardModel`:

| Field | Type | Meaning |
|---|---|---|
| `kind` | string | `job:<type>`, `inbox:<system>`, `action:<integration>` or `reminder` (and `ref:<system>/<kind>` for ref chips). A card renderer matches on it. |
| `id` | string | `job:<id>`, `inbox:<id>`, `action:<id>` or `reminder:<id>` |
| `title` | string | Job title; item title; action summary; reminder text |
| `tile` | string | One-line tile text: the first line of the job card's `## Card` section (optional; empty when the section is empty or absent). The tile shows it only when the card has no `status_line` (§3.1) |
| `status` | string or null | Job status, inbox status or action state |
| `outcome` | string or null | `completed`, `cancelled` or `dismissed` for a done job; else null |
| `waiting_on` | string or null | What a waiting job waits on; else null |
| `labels` | string[] | Labels |
| `project` | string, optional | The id of the job's project, when it has one (job cards only) |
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
- Attention card (§1.2.1): built by the page from a `needs_you` item, with `attention` the tile's row 1 (§3.1) and `severity` `error` or `warn` (`README.md` §3.1). Not a `CardModel` of the server.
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
| 5 | Job id (or short id); the status as a small outlined pill with a dot in the status colour (job cards only); chips: the job's `project` id, the job type from `kind` (omitted for `task`), the id of the first ref with role `primary`, then one chip per other ref; the time since `updated` ("3h"). A done job also shows `✓` for `completed`, `✕` for `cancelled` or `⊘` for `dismissed` (its accessible label is the outcome) | 1 line, wrapping; at most 4 chips, then `+n`; chips never shrink |
| 6 | `tile`; for a waiting job with an empty `tile`, "Waiting on " + `waiting_on`; omitted when both are empty, and omitted when the card has a `status_line` (the Status row 3 is then the job's current state and the Card line is not shown) | 3 lines, ellipsis |

- The `⋯` menu button sits on the job tile (§1.4.1); it is not part of the rows above.
- A card with `pending` has a dashed border and its title in `--px-muted`; it can still be opened and dragged.
- A card with `attention` has a 3 px left border in `--px-warn`; an attention card of severity `error` has it in `--px-danger` and `✕` in place of `⚑` before its row 1.
- **Attention tiles** (§1.2.1) use the frame above; the table gives each kind's rows and buttons. Buttons sit under the tile text, as a triage tile's do.
- A job with status `active` has a left accent in `--px-accent`. The status pill has a dot in the status colour: `active` in `--px-ok`, `waiting` in `--px-warn`, `done` in `--px-info`, `parked` with a dashed outline. A job with a live job orchestrator has an accent outline and the tag "Job orchestrator" (§1.2).
- **Title links.** The title of any job card is a link to the `url` of its primary ref, from `ref.get`. A secondary ref is used only when the job has no primary ref; a job with a primary ref whose URL is unknown shows plain text and never links to another ref. For example: a `ticket` card links to its Jira issue and a `review` card to its GitHub pull request. The title of a raw inbox tile links to the item's `url`, and so does the inbox popup's title. The link opens in a new tab (`target=_blank`, `rel="noopener noreferrer"`); a click on it does not open the popup and does not start a drag. The board asks `ref.get` once for the refs of the linked tiles; with no URL the title is plain text. Only `http` and `https` addresses are followed. `inbox.accept` seeds the job's first ref with the item's `url` (`ref.get` keeps it when the integration has none), so a job made from an item keeps its link.
- **Triage tiles.** Buttons sit under the tile text:
  - Inbox tile: **Create job** (opens the Accept form, `inbox-outbox.md` §1.3; its Type is a select of `jobType.list`) and **Dismiss** (asks a short, optional reason in a dialog, then `inbox.dismiss {id, reason?}`; a toast "Dismissed: <title>" offers Undo, which calls `inbox.restore`). A GitHub pull request item has **Start review** in place of Create job (`inbox-outbox.md` §1.3).
  - Reminder tile: **Done** (`reminder.done`).
  - A job tile in a section of the row `incoming`: **Dismiss** and **Start work**. Dismiss calls `job.move {id, status: done, outcome: dismissed}`, after the confirm "Dismiss <id>?" unless the job's type is `fyi`; its toast offers Undo, which calls `job.move {id, status: todo}`. Start work is §3.2.2.

  | Item kind | Row 1 | Row 2 | Row 6 | Buttons | Opens |
  |---|---|---|---|---|---|
  | `approval` | `⚑ Approve`, or `⚑ The reviewer did not decide` when the action's policy is `review` | Action summary | `<integration> <action> · <target label> · <job> · policy <policy>` | Review | The approval view `#/action/<id>` |
  | `failed_send` | `✕ Failed: <error code>` | Action summary | as above | Review | `#/action/<id>`, with Retry |
  | `permission` | `⚑ Permission needed` | `<worker name> wants to run:` | The command, in monospace | Reply, Dismiss…, Deny… | `#/attention/<message id>` (§3.4) |
  | `question` | `⚑ Question` | Subject, else first line of the body | Asker and job | Reply, Dismiss… | `#/attention/<message id>` (§3.4) |
  | `proposal` | `⚑ Config proposal` | Proposal name and reason | | Review | `#/proposal/<id>` |
  | `failed_delivery` | `✕ Overdue messages` | The box | The item text | Read, Mark read | `#/mailbox/<box>` |
  | `plugin` | `✕ Plugin` | The item text | | Restart or Enable | `#/settings/plugins` |
  | `schedule` | `✕ Failing schedule` | The item text | | | `#/settings/plugins` |
  | `backup`, `storage` | `⚑ Backup`, `⚑ Storage` | The item text | | Back up now (backup) | `#/settings/backup`, `#/settings/storage` |

  The Reply, Dismiss… and Deny… buttons are those of `README.md` §3.1 and `sessions-chat.md` §2.2; Reply is §3.4. The `⋯` menu and drag do not apply to attention tiles.
- Inbox tiles: row 2 is the item title, row 5 is the short id and the refs, and row 6 is the item's summary.
- Reminder tiles: row 2 is the reminder text, row 6 is the due time.
- A package `cardRenderer` for the card's `kind` replaces this layout (`contributions.md`).

Click, tap or Enter on a tile opens the popup. The tile is never a drag handle for text selection: text in tiles is not selectable.

### 3.2 Popup

Route `#/card/<card-id>`. Data: `job.show {id}`, `ref.get {refs}`, `outbox.list {job}`, `reminder.list {job}`. Clicking the backdrop closes it, as `Esc` and the close button do; each asks first when typed text would be lost. While an edit is open the popup is not redrawn, and it fetches again when the edit ends. For a job:

```
┌ Upgrade the build to Node 22                                          [⤢] [×] ┐
│ (○)(▶)(⧗)(⏸)(✓) [task ▾] node22  Project: build · Labels: ci × [Add label]     │
│ [Dismiss] [Start work] [Ask orchestrator…] [Re-review] ← contributed actions    │
│ ⚑ Approve: Open the PR for the Node 22 upgrade                                  │
│ ⧗ Pending: "Create a follow-up job for the runner" (4 min)                      │
│ ┌──────────────────────────────────────────────────────────────────────────┐    │
│ │ PR #412 open; waiting for the CI runner image                    [Edit]  │    │
│ │ Status: runner image rebuilt                                             │    │
│ │ Next: rerun the build on Node 22                                         │    │
│ │ Waiting on: CI runner image from example-team                            │    │
│ └──────────────────────────────────────────────────────────────────────────┘    │
├ ▾ Summary ───────────────────────────────────────────────────────── [Edit] ─────┤
│   …Markdown, without the Status and Next lines…                                 │
├ ▸ Where I am ────────────────────────────────────────────────────── [Edit] ─────┤
├ ▸ Next steps ────────────────────────────────────────────────────── [Edit] ─────┤
├ ▸ Decisions 3 ────────────────────────────────────────────────────── [+ Add] ───┤
├ ▸ Sessions 1 live ──────────────────────────────────────────────────────────────┤
├ ▸ Log last 10 ───────────────────────────────────────────────── [History ↗] ────┤
├ ▸ Links 1 ──────────────────────────────────────────────────────────────────────┤
├ ▸ Outbox 1 ─────────────────────────────────────────────────────────────────────┤
├ ▸ Runs 4 ───────────────────────────────────────────────────────────────────────┤
├ ▸ Notes 1 ──────────────────────────────────────────────────────────────────────┤
├ ▸ Reminders 1 ──────────────────────────────────────────────────── [+ Add] ─────┤
├ ▸ Files 9 ──────────────────────────────────────────────────────────────────────┤
├ ▸ Charter ─────────────────────────────────────────────────── [Edit] [Open ↗] ──┤
└─────────────────────────────────────────────────────────────────────────────────┘ ⇔
```

**Layout.** The header is two rows: the status row, the type select, the id and the label editor; then the action row. Below them are the attention and pending rows and the **at-a-glance part**: the Card line (with Edit, a one-line field), the Summary's first `Status:` and `Next:` lines (the lines of §2 `status_line` and `next_line`, here not cut), and "Waiting on: <waiting_on>" for a waiting job. The at-a-glance part is left out when none of these exist, and it does not collapse. The Summary part then shows its text without those two lines ("Status and Next only, shown above" when nothing else is left); its Edit edits the whole Summary.

**Part order.** After the at-a-glance part: the type's lead parts (below), Summary, the card's other sections in the card's order (Where I am, Next steps, the type's own sections, Decisions, Sessions, Log), then Links, Outbox, Runs, Notes, Reminders, Files and Charter. A part with nothing to show is left out as before.

**Collapsing.** Each part's name is a toggle button (`aria-expanded`, a ▸ or ▾ mark) that shows or hides its body; its tools (Edit, + Add, History ↗) stay in the header. After the name a count shows how much is inside: Decisions and Links by entries, `last <n>` for the Log, `<n> live` for Sessions, and rows for Outbox, Runs, Notes, Reminders, Files and In flight. By default only Summary and In flight are open, with each type's lead parts. The user's choice is kept in the browser under the part name in `px.card.parts` (as board rows are kept in `px.board.rows`, §1.2), and applies to every popup; the choice for a lead part is kept as `<type>/<part>`, so closing Files on a review does not change it on other types. Edit and + Add on a collapsed part open it for the edit without keeping that choice.

**Lead parts by type.** One table in the page (`TYPE_PARTS`) names, per job type, the parts drawn first and open by default. It holds `review: Files`: a review card exists to open its review file, so Files comes before Summary and is open.

**Long lists.** Files shows its first 8 rows, Runs its 5 newest runs and Notes its first 8 notes; a "Show all (<n>)" button under the list draws the rest in place, and the popup remembers that until it closes. Sessions lists the sessions that have not ended; the ended ones are behind "Show ended (<n>)", and "No live sessions" shows when there are none.

**Width.** The popup is 960 px wide (at most the window). A handle on its right edge drags the width (the popup stays centred; at least 480 px; Left and Right arrows on the focused handle change it by 80 px), and the **Full screen** button (⤢, beside ×; "Exit full screen" when on) makes it fill the window. Both are kept in `px.card.width` as `{width, full}`. The popup frame does not scroll: its body does, so the title, ⤢ and × stay in view. On phones (§1, under 640 px) the popup always fills the screen and has neither control.

| Part | Data | Actions (command) |
|---|---|---|
| Header | `Job`: `title` (a link when the job has a ref url, §3.1), `id`, `type`, `status`, `labels`, `waiting_on`, `outcome` | Type select (the job types of `jobType.list`) → `job.setFields {id, type, expect_rev}`; status row → `job.move` (§3.2.0); label editor → `job.setFields` |
| Action row | A **Review** button for a `review` job; **Dismiss** and **Start work** for a triaged job (§3.2.2); Ask orchestrator…; then contributed actions (`contributions.md`) | Review → §3.2.0; Dismiss and Start → §3.2.2; Ask orchestrator… → §3.2.1 |
| Attention and pending | The card's `attention` text; pending requests from `mail.read {box: role:orchestrator, include_acked: true}`, requests with this `job` and `resolved_at` null | The attention row is text; the Outbox section below has the Review link. A pending row shows the request text and age |
| Summary, Where I am, Next steps, and the job type's other editable sections | `sections` of `job.show` as Markdown | Edit opens a text area in place; Save (`Ctrl+Enter`) → `job.setSection {id, section, text, mode: replace, expect_rev}`. The `Card` section is a one-line field. A section shows its text and nothing else (no stray "null" after it). |
| At a glance | `sections.Card`; the first `Status:` and `Next:` lines of `sections.Summary`; `waiting_on` | The Card line's Edit → `job.setSection {id, section: Card, text, mode: replace, expect_rev}`; Waiting on is edited with the status row |
| Links | `refs`, enriched by `ref.get` (`title`, `state`, `url`); `role` | Open the `url` in a new tab |
| Files | The job's files (§3.3): `job.md`, each finished run's report and each run's brief, the notes, then the registered files of the card's `Files` section | View and Edit on each row |
| Outbox | `outbox.list {job, state}`: actions in `submitted`, `sending` or `failed` (never `draft`) | Review → `#/action/<id>` |
| Runs | `Job.runs`, the newest first, one row each as `Run <n> · <status> · <start>–<end> · <tier>` (the start as §1 times, so older runs carry their day): id, status, created, started, ended, tier; `run.show {job, run}` on demand for `brief`, `report` (`result`) and `work` | Brief and Report open as read-only Markdown in the popup, and a second click on the same button closes it; Files lists `work` paths and `attachments` names, each `work` path with Open ↗ (§3.3) |
| Notes | `notes` (names) | Read → `job.show {id, note}`, shown read-only in the popup; Open ↗ → §3.3 |
| Sessions | `Job.sessions`: role, run, state, host, started; `Job.runs` `mode`. A session of an interactive or yolo run reads `worker · run 73 · interactive · "<name>" · live · host-orca · since 11:40` (`yolo` for a yolo run; `name` is the session's name) | Link to `#/sessions?job=<id>` |
| Reminders | `reminder.list {job}` | Done → `reminder.done`; + Add → `reminder.add {job, at, text}` |
| Decisions | `sections.Decisions` | + Add → `job.decide {id, text}` (the server adds the date) |
| Log | `sections.Log` (last 10; older entries are in `history.md`) | Read-only. "History ↗" opens `jobs/<id>/history.md` (§3.3) |

**Stale revision on field edits.** The type select and the label editor (here and in the card menu) send `job.setFields` with `expect_rev`. On a `conflict` the page reloads the job (`job.show`), builds the change again from the current job and sends it once with the current `rev`, without a dialog; a second `conflict`, or a change that no longer applies, sends nothing more and shows an error toast ("Not saved: ..."). A failed edit is never silent. Text edits (sections, charter) keep the conflict dialog of README section 10.

Sections are shown in the order of **Part order** above. Empty sections are hidden, except Where I am and Next steps, which show "Not written yet". The Sessions and Log sections of `job.md` are generated by the server and cannot be edited. The `Files` section text of `job.md` is not shown as a section: the Files part above replaces it. Text of each section is limited to 20,000 characters in the popup; longer text is cut with "Show the rest in the file".

Inbox, action and reminder popups use the same frame: the inbox popup is the inbox detail (`inbox-outbox.md` §1.2), the action popup is the approval view (`inbox-outbox.md` §3), and the reminder popup shows text, due time, linked job and Done.

A charter, when the job has one (`Job.charter` not null), is shown as the section "Charter" with Edit → `job.setCharter {id, text, expect_rev}`.

#### 3.2.3 Project popup

The popup of a job of type `project` shows the header, the action row and the attention and pending rows as above, then the at-a-glance part and, in this order: **In flight**, **Plan**, **Summary**, **Decisions** and **Log**, then the Links, Outbox, Runs, Notes, Reminders, Files and Charter parts. Where I am, Next steps and Sessions are not shown. In flight and Summary are open by default (§3.2, Collapsing). Summary and Plan are editable in place and shown even when empty ("Not written yet"); Plan holds a link to the plan and a short summary, as Markdown. The card's `In flight` section is not a part of its own: its text is the last element of the In flight part.

When the popup opens the page calls `project.refresh {job, ask: false}` once, so the tracker items are current without asking the orchestrator (design D25), and reads `job.show` again when it returns. The In flight part draws `job.show` `in_flight`: a line "Refreshing…", "Tracker items refreshed <time>" (with "(list cut short)" when `watch.complete` is false) or "Tracker items not refreshed yet"; the project's open jobs (title linking to its card, status, `waiting_on` or Card line, "⚑ Needs you"); the watched tickets (key linking to the ticket, title, status label, assignee, "⚑ Blocked"); and the `In flight` section text. With none of these it reads "Nothing in flight".

#### 3.2.0 Status row and Review

The status is one row of five small icon buttons: To do (○), Active (▶), Waiting (⧗), Parked (⏸) and Done (✓). Each has the status as its accessible name and tooltip; the current one is pressed (`aria-pressed`). A click calls `job.move {id, status}`: Waiting asks "Waiting on" (required; Cancel makes no call), Done asks the outcome as a drop does (§1.4). There are no separate Park, Done or Move buttons.

A `review` job has a **Review** button (an external-window icon) that opens its newest finished run report with View (§3.3) in a new tab; with no report it reads "Review: no report yet" and does nothing.

#### 3.2.1 Ask orchestrator

A text box: "What should the orchestrator do with this card?" Send calls `mail.send {to, kind: request, subject: "job:node22", body, job}`, where `to` is the job's orchestrator box (behaviour `runs-sessions.md`): `role:job_orchestrator:<project>` for a job in an open project, else `role:orchestrator`. The card shows the pending marker until an `answer` with `reply_to` equal to the request id arrives. If no session holds the lease of that box (`session.list {lease}` has none for `orchestrator`, or for `job_orchestrator:<project>`), the dialog shows "The orchestrator is not running. The request will wait in its mailbox." and Send stays enabled.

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

The popup's **Files** part lists every file of the job, one row each: a label, **View** and **Edit**. The rows are in this order: the job file, the registered files, the notes, then each run's report and brief, the newest run first; the first 8 show, and "Show all (<n>)" draws the rest (§3.2, Long lists). The path is not shown. A label too long for the row is cut with an ellipsis on one line, and its title tooltip holds the full label; View and Edit keep their size at every width.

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

### 3.4 Attention popup

Route `#/attention/<message id>`: the popup of a `question` or `permission` item (§1.2.1). Data: the message from `mail.read {box: user, include_acked: true}`, paged until found, and the sessions named by `from` and `data.about.session` from `session.list {id}`. A message that is not found shows "Not found" with a link to the Board.

```
┌ Permission needed: plexus-dev-60                                         [×] ┐
│ Raised by plexus-dev-orchestrator · job plexus-dev · run 60 · 4 min ago      │
├ External content from session:01M99KMD ──────────────────────────────────────┤
│ Worker plexus-dev-60 is waiting for permission to run:                       │
│   gh run view --log-failed 1234                                              │
│ <the message body>                                                           │
├──────────────────────────────────────────────────────────────────────────────┤
│ Allow is only possible in Orca. Deny can be sent from here.                  │
│ [Reply]  [Deny…]  [Dismiss…]                                                 │
└──────────────────────────────────────────────────────────────────────────────┘
```

- The title is the question's subject, or for a permission "Permission needed: <worker name>". The message body is **external content** in a box headed "External content from <from>" (`README.md` §1). A permission also shows the command, from `data.about.command`, in monospace, and the line "Allow is only possible in Orca. Deny can be sent from here."; a question has neither that line nor Deny….
- **Reply** follows `sessions-chat.md` §2.2: while the asker's box reaches its session (`starting`, `live` or `lost`), it opens the chat panel at that question's reply box. When the asker has ended, it puts `Re: question:<id> (<subject>): ` in the main chat box and focuses it, so the orchestrator sees the reference; the chat links `question:<id>` to this popup, as it links `job:<id>` to the card popup. The popup closes.
- **Dismiss…** and **Deny…** open the dialog of `README.md` §3.1 and call `mail.dismiss`. The popup closes and the board is read again.
- A message that is already closed shows how ("Answered", "Dismissed" or "Withdrawn by the asker", by `resolved_by`) and no buttons.
- Clicking the backdrop, `Esc` and the close button close it, as the card popup.

## 4. Acceptance scenarios

UX-board-01. Given jobs in every status and a due reminder, then the rows are For your attention (Outbox, Needs you), Incoming (To triage, FYI, Alerts, Reviews), In progress (Tickets, Tasks), To do (To do, Pending) and Done / Parked, in that order, and each section header shows its card count.
UX-board-02. Given the rows of §1.3 and job `node22` (`task`, `active`, `project:build`), then it shows only in Build work; after its status becomes `waiting`, it shows only in the first section that matches, and a job in no section shows in Other.
UX-board-03. Given a tile dropped between two tiles of the same status, then `job.move` carries one of `before` or `after`, never both, and the board shows the next `board.show` order.
UX-board-04. Given a tile dropped on a section of status `waiting`, then "Waiting on" is asked and Cancel makes no call; on a section of status `done`, the outcome dialog shows and Cancelled asks for a confirm.
UX-board-05. Given a tile dropped on a label section `T`, then `job.move` adds `T`'s label; dropped on a typed section of another type, then one `job.move` carries the new type and the tooltip says "Drop to make this a <type>"; dropped on the Outbox or Needs you section, then nothing is called and the tooltip gives the reason.
UX-board-06. Given an inbox tile dropped on Tasks, then the Accept form opens and nothing changes until it is submitted; after `inbox.accept`, the page calls `job.move {status: active}`.
UX-board-07. Given the card menu's moves, then each move it offers calls the same `job.move` a drop would.
UX-board-08. Given filters `project=build&needs=1` in the hash, then reloading the page shows the same filtered board.
UX-board-09. Given a job with the label `project:build`, when the user adds `project:ci`, then both are labels and one `job.setFields` call carries `add_labels: [project:ci]` with no confirm; a job with `project: build` shows "Project: build" in the popup.
UX-board-10. Given the New job form, then the id follows the title until edited, a taken id shows the `conflict` message under the field, and Create opens the new card's popup.
UX-board-11. Given a card with `pending` true, then the tile has a dashed border and `⧗ Pending`; given `attention`, then the tile has the left border and the attention text in row 1.
UX-board-12. Given a popup section edit saved with `Ctrl+Enter`, then `job.setSection` carries `expect_rev`; the Sessions and Log sections have no Edit.
UX-board-13. Given Ask orchestrator with no live orchestrator lease, then the dialog says the orchestrator is not running and Send still sends the request. Given a job whose `project` is an open project, then Send calls `mail.send` with `to: role:job_orchestrator:<project>`, and the not-running note shows when no session holds that lease.
UX-board-14. Given file links in the popup, then each shows its zone chip (`config`, `server` or `workspace`), attachments have no link, and a link under `.plexus/` is refused with the `invalid` message.
UX-board-15. Given a package renderer for the card's kind, then the tile frame, attention border, drag behaviour and `⋯` menu stay the core's.
UX-project-01. Given an open project with tasks that are active, waiting and todo, a parked task, a done task and a task of no project, then below In progress there is a row with the project's title, top line, "3 cards" and Active, Waiting and To do sections holding the three tasks; the project's card is not a tile; the other tasks stay in their ordinary sections; the marker "⚑ Needs you" shows once a task has an unanswered request; the triangle collapses the row.
UX-project-02. Given a project row, then Refresh calls `project.refresh {job}`, and opening the project's popup calls `project.refresh {job, ask: false}`; the popup shows Summary, Plan, In flight and Decisions.
UX-project-03. Given a task dropped on a project section, then `job.setFields {id, project}` is sent and then `job.move` with the section's status; dropped from the row on another section, then `job.move` and `job.setFields {id, project: null}` are sent; a `review` dropped on a project section sends nothing.
UX-project-04. Given a project row's bar, then a click on the blank part of the bar toggles the row and is kept in `px.board.rows`; a click on the title link opens the project card and a click on Refresh or Chat does not toggle it; Chat puts `About job:<id> (<title>): ` in the chat box and focuses it.
UX-board-groups-01. Given the rows, then each is collapsible with its card count, Done / Parked starts collapsed, and the user's choice survives a reload (`px.board.rows`).
UX-board-groups-02. Given a job with a live job orchestrator, then its tile is tagged "Job orchestrator"; the first row's bar shows each integration's last poll, and a failed poll's error.
UX-board-groups-03. Given a job with a live worker session of an interactive run and another job with one of a yolo run, then their tiles carry the tags "Interactive" and "Yolo", the Yolo tag is in `--px-warn`, and a job whose live worker is of a standard run has neither.
UX-board-groups-04. Given the title bar of the In progress row, then a click on the blank part of the bar collapses and expands the row like the toggle.
UX-board-attention-01. Given an approval, a failed send, a question, a permission and a storage item, then the For your attention row is the first row; Outbox holds the approval and the failed send, Needs you holds the permission, the question and the storage item in that order; the approval tile shows the target and job of its `outbox.list` row; and the footer reads the counts of actions in review and sending.
UX-board-attention-02. Given nothing waiting, then the bar is plain, reads "For your attention · Nothing needs you", is collapsed, and no section is drawn.
UX-board-attention-03. Given one item, then the whole bar has the `--px-attn-bg` background, also while collapsed; given an item of severity `error`, then it has the `--px-attn-error-bg` background.
UX-board-attention-04. Given a row the user collapsed, then the same items leave it collapsed, a new item key expands it, an item going away does not change it, and the last item going collapses it.
UX-board-attention-05. Given a job tile dragged over Outbox or Needs you, then the section is refused with the tooltip of §1.4 and no command is sent.
UX-board-attention-06. Given `outbox.list` fails, then the Outbox footer shows the error as an alert, not zero in review, and the tiles from `needs_you` stay.
UX-board-attention-07. Given a question tile, then it opens `#/attention/<id>` with the body as external content, Reply and Dismiss… and no Deny…; Dismiss… with a note calls `mail.dismiss {id, note}` and closes the popup.
UX-board-attention-08. Given a permission, then its popup shows the command and the line that Allow is only possible in Orca; Deny… calls `mail.dismiss {id, decision: deny}`.
UX-board-attention-09. Given a question whose asker session is live, then Reply on its tile opens the chat panel at that question's reply box and leaves the main box empty.
UX-board-attention-10. Given a question whose asker session has ended, then Reply puts `Re: question:<id> (<subject>): ` in the main chat box and focuses it.
UX-board-menu-01. Given a right-click on a job tile and the `⋯` button, then both open the same menu; arrows, Enter and Escape work and focus returns to `⋯`.
UX-board-menu-02. Given the menu, then Labels… edits the labels and Chat about this puts `About job:<id> (<title>): ` in the chat box.
UX-board-menu-03. Given the menu, then Start interactive run… opens a dialog whose Start is disabled until the brief has text, and Start calls `run.create {job, mode: interactive, brief}` and then `session.start {role: worker, job, run}`.
UX-board-menu-04. Given the menu, then Start yolo session… shows the bypass warning, allows an empty brief, and Start calls `run.create {job, mode: yolo}` without `brief` and then `session.start`.
UX-board-menu-05. Given a `session.start` that fails, then the dialog stays open and the failure shows as a toast and as a line in the dialog.
UX-board-menu-06. Given the Start yolo session… dialog, then Where offers Default folder (selected), Existing worktree, New worktree and Folder; Folder sends `placement {kind: folder, path}`, New worktree sends `{kind: new_worktree, repo, branch, base}` and keeps Start disabled until the repository is filled, and Existing worktree lists the worktrees of the job's sessions.
UX-board-menu-07. Given a `session.start` that fails with a placement, then Start calls `session.start` again, with no second `run.create`, once the placement is corrected.
UX-board-menu-08. Given the menu, then Move… opens a submenu with the moves on Right, Enter or a click, Left and Escape close only the submenu and return focus to Move…, and choosing a move runs it and closes the menu.
UX-board-menu-09. Given a job with one live session and a host that can focus, then the card menu offers Go to session, and choosing it calls `session.focus {session}`.
UX-board-menu-10. Given a job with a live worker and a live job orchestrator, then Go to session… opens a submenu with Worker of run <n> and Job orchestrator, and each calls `session.focus` with its session.
UX-board-menu-11. Given a job with no live session, or a host whose `focus` capability is false, then the card menu, the project row and the popup have no Go to session control.
UX-board-menu-12. Given `session.focus` fails, then the failure shows as a toast.
UX-board-popup-07. Given a live session of an interactive run, then the popup's Sessions line reads `worker · run <n> · interactive · "<name>" · live · …`.
UX-board-popup-01. Given a popup section, then it shows its text and nothing else.
UX-board-popup-02. Given the popup's status row, then one button per status changes it, Waiting and Done still ask, and a click on the backdrop closes the popup.
UX-board-popup-03. Given the popup's type select, then it lists the job types and changes the type with `job.setFields`.
UX-board-popup-04. Given a type change whose `expect_rev` is stale (another writer changed the job after the popup loaded it), then the popup reloads the job and sends the change once more when it still applies; when it no longer applies (the job already has that type), it sends nothing and shows an error toast "Not saved: <id> changed meanwhile and this change no longer applies."
UX-board-popup-05. Given a label change whose `expect_rev` is stale, then the popup reloads the job, builds the change again from its current labels and sends it once more, without a toast.
UX-board-popup-06. Given a job with a `draft`, a `submitted` and a `failed` action, then the popup asks `outbox.list {job}` for `submitted`, `sending` and `failed`, and its Outbox section lists two rows and no draft.
UX-board-popup-08. Given a waiting task with a Card line and a Summary with `Status:` and `Next:` lines, then the at-a-glance part shows the Card line with Edit, the Status, Next and Waiting on lines, and the Summary below shows its text without those lines; the parts follow the order of §3.2 with only Summary open; a project's popup has In flight, Plan and Summary first with In flight and Summary open; a `review` popup has Files first and open.
UX-board-popup-09. Given a part opened or closed by its toggle, then the choice is in `px.card.parts` under the part name and applies to the next popup and after a reload; Edit on a collapsed part opens it without changing `px.card.parts`.
UX-board-popup-10. Given a 1400 px window, then the popup is 960 px wide; dragging the edge handle and the arrow keys change the width, Full screen fills the window and hides the handle, Exit full screen returns to the dragged width, and both survive a reload.
UX-board-popup-11. Given a job with 12 runs, 10 notes and one live and two ended sessions, then Files shows 8 rows (job file and notes first, then each run's report and brief, the newest run first) and "Show all (35)" shows the rest; Runs shows 5 rows, the newest first, and "Show all (12)"; Notes shows 8; Sessions shows the live session, "1 live" in its header and "Show ended (2)".
UX-board-triage-01. Given a To triage tile, then it has Create job and Dismiss; Create job opens the Accept form with the job types.
UX-board-triage-02. Given Dismiss on an inbox tile, then a short optional reason is asked and sent with `inbox.dismiss`, and the toast's Undo calls `inbox.restore`.
UX-board-triage-03. Given a triaged job in the row Incoming, then it has Dismiss and a Start button: an `fyi` is dismissed without a confirm, a `review` asks first, and Start review sends the orchestrator a request and moves nothing.
UX-board-triage-04. Given an `alert` job, then Start investigation sends the alert request; given an `fyi` job, Start work moves it to Active as a `task` in one `job.move`.
UX-board-triage-05. Given a GitHub pull request item, then its tile and popup have Start review, which creates a `review` job titled `Review <repo>#<n> <title>` and sends the start request; other items keep Create job, and the popup has the same primary button, Create job… and a described Link to job….
UX-board-links-01. Given a job of any type with a ref url, or a raw inbox item with a `url`, then its title links to it on the tile and in the popup, in a new tab, without opening the popup.
UX-board-links-02. Given a `ticket` or `review` card, then its title links to the issue or pull request and the tile's type chip is not cut short.
UX-board-files-01. Given a job with runs and notes, then the popup lists its files with View (new tab, `.md` and `.txt` only) and Edit (`file.open`), shows no path, cuts a long label to one line with the full label in its title, and a `review` job has a Review button for its newest report.
UX-board-status-01. Given a Summary with `Status:` and `Next:` lines, then the tile shows each under the title, one line, cut to the tile, with the whole text as its tooltip.
UX-board-popup-12. Given text typed in the charter, a new decision, a new reminder or the label box, when another session changes the job, then the text stays, and after Cancel the popup shows the change.
UX-board-popup-13. Given typed text in a popup edit, when Escape, the close button or the backdrop is used, then the popup asks before it discards the text; with nothing typed it closes at once.
