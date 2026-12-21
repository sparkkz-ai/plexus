# Role protocols as the server sees them

Each role is a sequence of server calls at start, during work, at hand-over and at finish. This file lists those calls and the checks the server applies. The instruction text that tells agents to make them is a separate part of the specification.

## Instructions

`role.show {role, job?, run?}`, effect read, is what `plexus role <role>` prints: the protected Rules, the role text, enabled fragments for the role, the user's profile, then a footer. With `job`, it includes the job type's playbook and the charter for `job_orchestrator`. `run` (with `job`; alone it is `usage`) names a worker's run when the caller has no session, as a hand-registered session has before it registers; a caller's own session decides the run otherwise. A session token whose role differs from `role` is refused `forbidden`; the file token and the user may read any role.

For a worker whose run has `mode: yolo`, the text is instead the yolo template (instructions `core/templates/yolo`) (the environment: job, run, folder, data folder zones, `job.log`, reporting, and that it acts only on the user's chat messages), the `core/commands` fragment, the user's profile and the footer (instructions README 2.2). It has no Rules, no worker role text, no other fragment and no playbook: they hold the outbox-only rules, which do not bind a yolo session (runs-sessions.md, Yolo runs).

| Role | Footer |
|---|---|
| `orchestrator` | Session id, lease holder of `orchestrator`, unread mail count |
| `job_orchestrator` | Session id, job id, charter path, the open task ids of a `project` job, the project background path of a `project` job that has one, unread mail count |
| `worker` | Session id, job id, run id, brief path, report path, `work/` path, the project background path when the job's open project has one, and the run's `mode` when it is not `standard` |
| `reviewer` | Session id, the action id to decide, and the line `Skill: <name>` naming the reviewer's skill (`reviewers.<name>.skill`) |
| `poll` | Session id, source id, current cursor |

The footer is one line per field, in table order, `<Label>: <value>`. Labels: `Session`, `Lease`, `Job`, `Charter`, `Tasks`, `Project background`, `Unread mail`, `Run`, `Brief`, `Report`, `Work`, `Mode`, `Action`, `Skill`, `Source`, `Cursor`. `Mode` is left out for a `standard` run and when there is no run. `Tasks` is left out unless the job is of type `project`; it lists the ids of the jobs whose `project` key is that job and whose status is not `done`, comma-separated and sorted, or `none`. `Project background` is the absolute path of `jobs/<project>/notes/background.md`. A worker's line shows when its job has a `project` key naming an open `project` job and that file exists; a project's job orchestrator's line shows when the file exists on its own job. Otherwise the line is left out. The file is written and kept current by the project's job orchestrator; the worker role text tells workers to read it before the brief and to propose changes in the report's "For the card" section.

## Server-side role rules

The credential and effect class decide most calls (API README section 2). The session's role adds these limits.

| Command | worker | job_orchestrator | orchestrator | reviewer | poll |
|---|---|---|---|---|---|
| `read` commands | yes | yes | yes | yes | yes |
| `job.*`, `run.create`, `outbox.draft/edit/submit/discard`, `mail.send`, `config.propose` | yes | yes | yes | no | no |
| `session.start`, `session.release` | yes ¹ | yes ¹ | yes ¹ | no | no |
| `run.report` | own run | late report ² | late report ² | no | no |
| `session.done` | yes | yes | yes | no | yes |
| `session.takeover` | no | own job | `orchestrator` | no | no |
| `outbox.approveFromChat` | no | lease holder | lease holder | no | no |
| `outbox.approve`, `outbox.reject` | no | no | no | own action | no |
| `inbox.add`, `cursor.set` | no | no | no | no | own source |
| `inbox.accept`, `inbox.dismiss`, `inbox.restore` | no | yes | yes | no | no |
| `state.set` | no | no | lease holder | no | no |

¹ Subject to the caller rules in runs-sessions.md.

² Only the one late report of an `abandoned` run that has no report, and only for a run the session started (its `parent`) or, for the orchestrator, any such run (runs-sessions.md, Run states). Any other `run.report` from these roles is refused `forbidden`.

The static "no" cells (command not available to the role whatever the arguments) are one list in `src/core/roles`, which both the refusal at call time and the MCP `tools/list` filter (`api/mcp.md` T8) read. A "no" is refused `forbidden`. Zone 3 files are written with file tools, not commands (zones.md).

## Orchestrator

| Phase | Calls | Server checks and effects |
|---|---|---|
| Start | `plexus role orchestrator`. The user opens the session, or starts it with `session.startOrchestrator` (the dashboard's Start orchestrator button), whose first turn tells it to run `plexus role orchestrator`, register, read its mail and stay available, and names this server's data folder and its `STATE.md` as the hand-over, so that it does not take another Plexus's folder on the machine for it; it calls `session.register {role: orchestrator}` with the file token; the CLI caches the returned token for that host session (runs-sessions.md, session.register). When the user asked for a takeover (the dashboard's New orchestrator session, `session.startOrchestrator {replace: true}`): `session.takeover {role: orchestrator}` without asking again, then read `STATE.md`. Then `mail.read`. | Register takes the free lease; a held lease is `conflict` until takeover. The previous holder is shown `superseded`. |
| Each turn | `mail.read`; act; `mail.ack` up to the last message handled. Chat words approve an action only where the outlet has `chat_approval`; then `outbox.approveFromChat`. Otherwise the coordinator points the user to the dashboard or tray. | Unacknowledged mail becomes overdue after 15 min. |
| Work | `inbox.accept` or `inbox.dismiss`; `job.create`; `session.start {role: job_orchestrator}`, or `run.create` + `session.start {role: worker}`; on `worker_done`, read the report and verify before reporting done; `session.release`. | `worker_done` arrives in `role:orchestrator` for sessions it started. |
| Config change | The orchestrator has no job, so it proposes through one: it writes the proposed files under `jobs/<job>/notes/proposals/<name>/` and calls `config.propose {name, reason, job}`. | Without `job`: `usage`. proposals.md. |
| Hand-over | `state.set {text}` writes `STATE.md`. The successor calls `session.takeover`. The old session stops when it reads the takeover `notice`. | `STATE.md` never affects the board. |
| Finish | None. The role persists across sessions. | — |

## Job orchestrator

| Phase | Calls | Server checks and effects |
|---|---|---|
| Start | Started by `session.start {role: job_orchestrator, job}`. `plexus role job_orchestrator --job <id>`; read the charter and card; `mail.read`. | The lease `job_orchestrator:<id>` is taken when the session becomes live. |
| Work | As the orchestrator, scoped to its job: runs, workers, card sections, drafts, notes. For a `project` job the scope includes the jobs whose `project` key is that job, listed in the footer's `Tasks`. `job.setCharter` keeps the charter current. | Writes to another job are allowed and logged with its session as actor. |
| Hand-over | `job.setCharter` with the current state; the successor's `session.takeover {role: job_orchestrator, job}`. | The successor reads the role box from its cursor. |
| Finish | `job.move {status: done, outcome}` when the user agreed; `session.done`; then `session.release` by itself or its parent. | A `notice` goes to `report_to`; release frees the lease. |

## Worker

| Phase | Calls | Server checks and effects |
|---|---|---|
| Start | `plexus role worker`; read the brief. | Session `live`; run `running`. |
| Work | Card sections, drafts and submits for its job; deliverables in `runs/<run>/work/`; config changes by proposal from `work/proposals/`. No approvals. | Actions record `drafted_by` = the worker session. |
| Context full | Stop at a clean point; `run.report` with `result: partial`, the next step, and `fresh_recommended: true`; `session.done`. | The coordinator starts a new run from that report. |
| Finish | `run.report`; `session.done`; read and acknowledge mail if the result has a `warning`; no further calls. In an interactive run, once the user says they have finished, one `mail.send <report_to> --kind notice --run <run>` saying so. | Run status from the report; `worker_done` to `report_to`; release by the coordinator. |

## Reviewer

| Phase | Calls | Server checks and effects |
|---|---|---|
| Start | `plexus role reviewer`; read the action (`outbox.show`). | Reviewer credential, bound to one action. |
| Decide | `outbox.approve {id, content_sha256, note?}` or `outbox.reject {id, note}`, once. | actions.md. |
| Finish | None. | The server revokes the token and releases the session. |

## Poll

| Phase | Calls | Server checks and effects |
|---|---|---|
| Start | `plexus role poll`. | Headless process started by the scheduler with a session token. |
| Work | `inbox.add` and `cursor.set` for its own source. | Every other write refused. |
| Finish | Exit. | Exit ends the session; the exit code sets the run's exit. |

## Acceptance scenarios

RL-01. Given a worker session, when it calls `role.show {role: orchestrator}`, then it is refused `forbidden`; `role.show {role: worker}` returns the Rules first and a footer with the brief path.
RL-02. Given a reviewer credential, when it calls `job.setSection`, `outbox.draft` or `session.start`, then each is refused `forbidden`.
RL-03. Given a worker, when it calls `state.set`, then it is refused `forbidden`.
RL-04. Given a job orchestrator for job A, when it calls `session.takeover {role: job_orchestrator, job: B}`, then it is refused `forbidden`.
RL-05. Given an orchestrator session that lost the lease, when it calls `outbox.approveFromChat`, then it is refused `forbidden`.
RL-06. Given a job orchestrator that calls `session.done` then `session.release` on itself, then its `report_to` box has a `notice` and the job's lease is free.
RL-07. Given a worker draft, then the action's `drafted_by` is the worker session, and outcome notices go to that session while it lives, then to the job's role box.
RL-08. Given the end-to-end flow (create a job, run a worker with the fake host and runtime, the worker drafts and submits on an ask outlet, the user approves, the fake integration records the send), then the action snapshot is committed with `state: sent` and `worker_done` reached the coordinator's role box.
RL-09. Given a job orchestrator, when it calls `run.report` for a run of its job, then it is refused `forbidden`.
RL-10. Given a `project` job `cba` with open tasks `b-task` and `a-task` and a done task, when its job orchestrator calls `role.show {role: job_orchestrator, job: cba}`, then the footer has `Tasks: a-task, b-task`; for a job that is not a project there is no `Tasks` line.
RL-11. Given a worker that has called `run.report` and `session.done`, when it calls `mail.send` with a `notice` to its `report_to` box before it is released, then the message is delivered; after release the call is refused `forbidden`.
RL-12. Given a `project` job `cba` with a task `fix-ci`, when a worker of a run of `fix-ci` calls `role.show` and `cba` has `notes/background.md`, then the footer has `Project background: <data>/jobs/cba/notes/background.md`; with no such file, or for a job with no project, there is no `Project background` line.
RL-13. Given a `project` job `cba` that has `notes/background.md`, when its job orchestrator calls `role.show {role: job_orchestrator, job: cba}`, then the footer has the same `Project background` line; without the file it has none.
