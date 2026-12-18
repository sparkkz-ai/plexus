# Job lifecycle

A job moves freely between five statuses. Only `done` and `waiting` carry required fields. The server never changes a job's status by itself; its only automatic change is archiving a done job.

## Statuses

```
           any status may move to any other status
   +------+   +--------+   +---------+   +--------+   +------+
   | todo |<->| active |<->| waiting |<->| parked |<->| done |
   +------+   +--------+   +---------+   +--------+   +------+
                                                         |  ^
                     core:archive [closed + archive_after] v  | job.move out of done
                                                     archived (folder in archive/)
```

The move rules are the data specification's (README section 5.1):

| Move | Required input | Field changes |
|---|---|---|
| to `waiting` | `waiting_on`, 1–200 characters | set `waiting_on` |
| out of `waiting` | — | remove `waiting_on` |
| to `done` | `outcome`: `completed`, `cancelled` or `dismissed` | set `outcome`; set `closed` to now |
| out of `done` | — | remove `outcome` and `closed`; an archived job moves back to `jobs/<id>/` |

`dismissed` is for a job that was looked at and set aside, as a triaged alert or review nobody needs to act on; `cancelled` is for work that was started or planned and then dropped.

`job.move {id, status?, outcome?, waiting_on?, before?, after?, add_labels?, remove_labels?, type?, expect_rev?}`, effect local, does status, position, labels and type in one call. Its errors are in the registry. Without `before` or `after`, a job that changes column takes the last rank in it. The rank algorithm is the data specification's (README section 5.3); callers never send rank strings.

## Changing a job's type

`job.setFields {type}` and `job.move {type}` change a job's type; `job.move` does it in the same atomic write as a status and rank change, which is how a drop on a board section changes all three. The type must be one the layer resolver knows, else `invalid`; `expect_rev` is honoured. The card keeps every section it has. Sections of the new type that the card lacks are added empty, before Decisions. Sections of the old type that the new type lacks stay as orphans: they are still shown and parsed, only no longer typed, and they come back under the old type if the job returns to it. The change writes `job.updated` with `fields` containing `type`, and one Log line `type: <old> -> <new>` (a `job.log` event).

## Creation

`job.create {id?, title, type?, status?, waiting_on?, labels?, refs?, project?, fields?, card?, summary?}`, effect local.

| Rule | Value |
|---|---|
| Id | Given, or derived from the title (data README section 4). Given id taken in `jobs/` or `archive/`: `conflict`. Derived id taken: `-2`, `-3`, … appended. |
| Type | Default `jobs.default_type` (`task`). Must exist in the layer resolver: `invalid` otherwise. `fields` validate against the type. |
| Project | Optional; the rules of "Projects" below. |
| Status | Default `todo`. `done` is refused `invalid`. `waiting` needs `waiting_on` (1–200 characters), and `waiting_on` is given only with `waiting`, else `invalid` (the same rules as `job.move`). |
| Rank | After the highest rank among jobs in `jobs/`. |
| Card | Front matter, then the core sections, the type's sections, Decisions, Sessions, Log (data `documents.md` section 3.2). |
| Folders | `jobs/<id>/` and `jobs/<id>/notes/`. |

`inbox.accept` creates a job or adds a ref to one (intake.md).

## Projects

A project is a job of type `project`. A job belongs to it through the front-matter key `project`, whose value is the project job's id (data `documents.md` section 3.1).

- `job.create {project}` and `job.setFields {project}` set the key; `job.setFields {project: null}` removes it. The target must be a live job of type `project` whose status is not `done`, else `invalid`.
- A job of type `project` or `review` cannot have a project: a set that names one, and a type change to `project` or `review` while the key is set, are refused `invalid`. `job.setFields {type, project: null}` does both in one call.
- The check runs only when the key is set. A project later moved to `done` or archived leaves its tasks' keys as they are; the board shows such a task as an ordinary card.
- The key replaces the label `project:<name>`, which has no special meaning any more (UX specification, board section 1.6).
- `board.show {project}` returns only the job cards whose key is that id; `job.show` and `board.show` return the key as `project`.
- `job.list {project}` returns only the jobs whose key is that id.

### Refresh and In flight

A project's `watch` field (under `fields`) is `{system, query?}` (job type `project`). `project.refresh {job}` (for a job of type `project`, else `invalid`) does three things, and a failure of one does not stop the others:

1. **Watch.** With a `query`, it calls the `system`'s integration `refs.watch {watch: {query}}`. With no `query` it calls `refs.watch {watch: {children_of: <the project's primary ref>}}`, when the project has a primary ref of that `system`. It replaces the project's `watch_cache` rows with the items returned and records the refresh time and `complete` (data `state.md`, `watch_cache`). A project with no `watch`, or one with neither a query nor a primary ref of the system, watches nothing: the call is not made and the project's rows are cleared (`status` `none` in the result's `watch`). A call that fails, or a system with no ready integration, leaves the rows as they were (`status` `failed` in the result's `watch`, with the error). The refresh stores the result and writes no inbox item and no notice; the poll never calls `refs.watch`.
2. **Refs.** It fetches the project job's own refs again (`ref.get {refresh: true}`).
3. **Orchestrator.** When the caller is the user, `ask` is not `false` and a live session holds the lease `job_orchestrator:<project>`, it sends that role box a `request` with subject `job:<project>`, as the card's Ask orchestrator… does (UX specification, board section 3.2.1), asking it to refresh the In flight items. With no live orchestrator nothing is sent: only the first two steps run. A call by an agent never sends it, because only the user sends a `request`.

Nothing refreshes on a schedule: the cache is as old as the last `project.refresh`.

`job.show` of a job of type `project` adds `in_flight`, built on each read with no tracker call. It has three kinds of line, as the card's In flight list:

1. `jobs`: each job of the project that is not done, in rank order: `id`, `title`, `status`, `waiting_on`, `line` (its Card line) and `needs_you`, true when the job has an approval waiting, an unresolved request, or an open question or permission request from one of its sessions.
2. `watched`: each ticket in the project's `watch_cache` that is not a ref of any job that is not done, with `ref`, `title`, `state`, `state_label`, `url`, `assignee`, `blocked` and `seen` (the time of the refresh).
3. `items`: the text of the card's `In flight` section, which the project's orchestrator writes.

The `watch` key of `in_flight` gives the time of the last successful watch refresh and its `complete` flag (false when the tracker listed more than the limit); both are null before the first one.

## Card sections

| Section | Written by | Limits |
|---|---|---|
| Card, Summary, Where I am, Next steps, type replace sections | `job.setSection {id, section, text, mode?, expect_rev?}` | data `documents.md` section 1.5 |
| Type append sections | `job.setSection` with `mode: append` | Compacted to `history.md` |
| Decisions | `job.decide {id, text}` appends `- <yyyy-mm-dd> <text>` | 20 entries or 4,096 bytes; older entries move to `history.md` |
| Sessions | Rendered from `sessions` | Open sessions, then the five most recently ended |
| Log | Rendered from events with `card_log: yes`, and `job.log {id, text}` | 10 entries; older entries move to `history.md` |

Rules:

1. `expect_rev` that differs from the card's `rev` is refused `conflict` with `details.current_rev`; the file is unchanged. Without it the command changes only its section.
2. `job.decide` text that starts with a date is refused `invalid`, because the server adds the date.
3. An unknown section is refused `invalid`. Sessions and Log are generated: no command writes them, and a hand edit to them is overwritten at the next render.
4. Compaction runs inside the appending command and moves the oldest entries to `history.md` in the same commit (data `documents.md` section 4).
5. Title, labels, refs, type fields and type are changed with `job.setFields`. At most one ref has `role: primary`; otherwise `invalid`.
6. `job.setCharter {id, text, expect_rev?}` writes the charter (data `documents.md` section 5). The charter exists once the job has had a job orchestrator.
7. A card that a hand edit made invalid is handled as in zones.md.

## Archive

`core:archive`, daily:

1. For each job with `status: done` and `closed` older than `jobs.archive_after_days` (14): skip it while it has a session that is not `ended`, an action that is not `sent` or `discarded`, or a `proposed` config proposal.
2. Move `jobs/<id>/` to `archive/<yyyy of closed>/<id>/` with one `git mv` and one commit.
3. Record `job.archived {path}`.

Reads find archived jobs. Every write command on an archived job except `job.move` out of `done` is refused `conflict`, "job is archived; move it out of done first". `job.move` out of `done` moves the folder back and records `job.restored`.

## Events

`job.created`, `job.status {from, to, outcome?, waiting_on?}`, `job.updated {fields}`, `job.section {section}`, `job.log`, `job.decision`, `job.charter`, `job.archived`, `job.restored`.

## Acceptance scenarios

JOB-01. Given no job `node22`, when `job.create {id: node22, title: …}` runs, then `jobs/node22/job.md` exists with `status: todo` and the core sections, `jobs/node22/notes/` exists, and a `job.created` event is recorded.
JOB-02. Given job `node22` in `archive/2026/`, when `job.create {id: node22}` runs, then it is refused `conflict`.
JOB-03. Given an unknown type, when a job is created, then it is refused `invalid`.
JOB-04. Given an active job, when `job.move` sets `waiting` without `waiting_on`, then it is refused `invalid`.
JOB-05. Given a waiting job, when it moves to `active`, then `waiting_on` is removed.
JOB-06. Given an active job, when it moves to `done` without `outcome`, then it is refused `invalid`; with `outcome: cancelled` or `outcome: dismissed`, then `closed` is set; any other outcome is refused.
JOB-07. Given a done job, when it moves to `todo`, then `outcome` and `closed` are removed.
JOB-08. Given a done job closed 15 days ago with all sessions ended and no open action, when `core:archive` runs, then the folder is at `archive/<year>/<id>/` in one commit.
JOB-09. Given a done job closed 15 days ago with a live session, or a submitted action, or a proposed config proposal, when `core:archive` runs, then it is not moved.
JOB-10. Given an archived job, when `job.setSection` runs, then it is refused `conflict`; when `job.move {status: todo}` runs, then the folder is back in `jobs/` and `job.restored` is recorded.
JOB-11. Given a card whose `rev` changed since it was read, when `job.setSection` is called with the old `expect_rev`, then it is refused `conflict` and the file is unchanged.
JOB-12. Given 20 Decisions entries, when `job.decide` adds one, then the card holds 20 and the oldest is in `history.md` in the same commit.
JOB-13. Given a card with 10 Log entries, when an event with `card_log: yes` is recorded, then the card holds 10 and the oldest line is at the end of `## Log` in `history.md`.
JOB-14. Given `job.decide` text "2027-03-02 use Node 22", then it is refused `invalid`.
JOB-15. Given `job.setSection` on `Log` or `Sessions`, then it is refused `invalid`.
JOB-16. Given two refs with `role: primary`, when `job.setFields` runs, then it is refused `invalid`.
JOB-17. Given `job.move {before: X}` where X is in the target column, then the job sorts directly before X.
JOB-18. Given an open job `build` of type `project`, when `job.create {id: node22, project: build}` runs, then the card has `project: build`, and `job.show` and the `board.show` card carry `project: build`.
JOB-19. Given a `project` that is missing, is not of type `project`, is `done` or is archived, when `job.create` or `job.setFields` sets it, then it is refused `invalid` and nothing changes.
JOB-20. Given a job of type `project` or `review`, when `job.create` or `job.setFields` sets `project`, then it is refused `invalid`; given a task with a project, when `job.setFields` or `job.move` changes its type to `review`, then it is refused `invalid`, and `job.setFields {type: review, project: null}` succeeds.
JOB-21. Given a task with `project: build`, when `job.setFields {project: null}` runs, then the key is removed.
JOB-22. Given a task with `project: build` and `build` is moved to `done`, then the task's key stays and `job.setFields {title}` on the task succeeds.
JOB-23. Given tasks in projects `build` and `ci`, when `board.show {project: build}` runs, then only the cards with `project: build` come back.
JOB-24. Given a project with `watch: {system: jira}` and a primary Jira ref, when `project.refresh` runs, then the integration receives `refs.watch {children_of: <the primary ref>}`, `watch_cache` holds exactly the items returned (replacing earlier rows, `ok` removed), the project's refs are fetched again, and the result names the status, count and `complete`; given a `query`, the integration receives it unchanged; given neither a query nor a primary ref of the system, no call is made and the rows are cleared.
JOB-25. Given a project with two open jobs, a done job and an unrelated job, and a refreshed watch where one ticket is a ref of an open job, when `job.show` runs on the project, then the `jobs` of `in_flight` list the two open jobs in rank order with `waiting_on`, `line` and `needs_you`, `watched` lists only the other ticket with `assignee`, `blocked` and `seen`, `watch` gives the refresh time and `complete`, `items` is the `In flight` section text, and `job.show` of a task has no `in_flight`.
JOB-26. Given a project, when `project.refresh` runs by the user with no live session holding `job_orchestrator:<project>`, then no message is sent; with a live holder, one `request` with subject `job:<project>` and the project as `job` is in `role:job_orchestrator:<project>` and its id is the result's `request`; with `ask: false`, or by an agent, none is sent.
JOB-27. Given a refreshed watch, when the integration then fails, or its system has no ready integration, then `project.refresh` succeeds with `status` `failed` in its `watch` and the error, `watch_cache` is unchanged, and the refs are still fetched; given a job that is not a project it is refused `invalid`, and a missing job `not_found`.
JOB-28. Given jobs in project `build` and outside it, when `job.list {project: build}` runs, then only the jobs with that key come back.
JOB-29. Given no job `node22`, when `job.create {id: node22, title: …, status: waiting, waiting_on: "CI runner image"}` runs, then the card has `status: waiting` and `waiting_on`; given `status: waiting` without `waiting_on`, or `waiting_on` with another status, it is refused `invalid` and no job is created.
