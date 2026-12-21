# Runs, sessions and role leases

A run is a brief in and a report out. A session is one agent conversation in a host. A role lease names the session that currently acts as a coordinator. The `sessions` table is the only record of sessions; card and charter Sessions sections are rendered from it. `run.json` is the only record of a run's state.

## Run states

```
 run.create --> planned --worker session live--> running --run.report--> done | partial | failed
                   |                               |
                   +-----------run.abandon---------+--> abandoned --one late run.report--> done | partial | failed
                                                   +--worker session released or ended before a report
```

| Command                                           | Effect | Rule                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run.create {job, brief?, series?, tier?, mode?}` | local  | Next number in the series (`<n>` or `<series>-<n>`, from 1). Writes `brief.md` and `run.json` with status `planned`. `mode` is `standard` (default), `interactive` or `yolo`; it is stored in `run.json` and shown by `run.show` and `run.list`. `brief` is required (`usage`) unless `mode` is `yolo` (Yolo runs, below). The job must not be archived (`conflict`).  |
| `run.report {job, run, result, context, body}`    | local  | Caller is the run's worker session, or the user. Run is `running`; otherwise `conflict`, except for the late report below. The body must have the six headings and its Result must agree with `result` (data `documents.md` section 6.2); otherwise `invalid`. Writes `report.md` and sets the run status from `result`. A repeat with the same input changes nothing. |
| `run.abandon {job, run, reason?}`                 | local  | From `planned` or `running`. A `running` run's worker session is released first.                                                                                                                                                                                                                                                                                       |

A run that is `abandoned` and has no `report.md` takes one late `run.report`: the run moves from `abandoned` to `done`, `partial` or `failed` by `result`. The caller is the user, the run's own session, or the run's coordinator (the session in the run's `parent` or the holder of the `orchestrator` lease), who saw the work of a worker that was released before it could report. Once `report.md` exists the run is terminal again. `session.release` still abandons a `running` run (RS-09).

A run has at most one worker session that is not `ended`. Terminal run states never change. The brief is immutable once the run leaves `planned`.

## Session states

```
            session.start | session.register | poll run | reviewer
 (none) ------------------------------------------------------------> starting --spawn ok | session.confirm | register--> live
                                                                         |                                                  |  ^
                                   spawn fails | sessions.start_timeout   |              missing from two host lists in a row v  | in a host list again
                                                                         v                                                 lost
                                                                       ended <---session.release | sessions.lost_after--------+
                                                                         ^
                                                         live --session.release--+
```

A coordinator whose lease another session took (`session.takeover`) is marked `end_reason = superseded` without a change of state: it stays `live` in its host, with its token and mailbox working, until the user closes it. Session views show such a session as `superseded` (`Session.state`; `session.list --state superseded` selects it). Taking the lease back clears the mark. `ended` replaces it.

`ended` records `end_reason`: `released`, `spawn_failed`, `start_timeout`, `lost`, `exited` (poll runs, and a done session the host no longer lists).

### session.start

`session.start {role, job?, run?, tier?, placement?, name?, keep_open?, prompt?}`, effect local. Roles `worker` and `job_orchestrator`. The server alone starts `reviewer` and `poll` sessions. An orchestrator is started by the user, from a terminal or with `session.startOrchestrator` (below), and joins with `session.register`.

| #   | Step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Refusal or failure            |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| 1   | Worker: the run exists and is `planned`. Job orchestrator: no `live` session holds `job_orchestrator:<job>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | `conflict`                    |
| 2   | Resolve the placement: `folder`, `worktree` (existing) or `new_worktree {repo, branch, base?}`. With no placement, a worker or job orchestrator runs in a folder Plexus creates beside the data folder for the role: `workers` or `job-orchestrators` (the data folder's parent holds them; `run.json` records `{kind: folder, path}`). A placement inside another Plexus data folder (an ancestor-or-self holding `.plexus/` and `jobs/` that is not this server's, such as an older prototype) is refused, and so is one equal to an orchestrator's folder (`orchestrator`, or the working folder of an orchestrator session that has not ended). | `invalid`                     |
| 3   | Runtime `model(tier)` and `permissions(role)` (plugin specification, `runtime.md`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `invalid` for an unknown tier |
| 4   | Insert the session `starting`, `parent` = the caller's session, `report_to` (below). Mint its session token (auth.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | —                             |
| 5   | Branch on the host's `spawn` capability (table below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | —                             |

| Host `spawn` | Behaviour                                                                                                                                                                                                                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cli`        | Call `spawn` with `env` holding `PLEXUS_TOKEN`. Ok: store `host_ref`; session `live`; a worker's run `running`. For `new_worktree`, record the worktree in `worktrees`. Not ok: session `ended` (`spawn_failed`), token revoked, run stays `planned`; reply mapped from the plugin's code. |
| `agent-tool` | Reply with the host call (holding the token). The caller makes it, then `session.confirm {session, host_ref}` moves the session to `live` and the run to `running`.                                                                                                                        |
| `user`       | Reply with instructions for the user. The session joins with `session.register {session}` from inside it.                                                                                                                                                                                  |
| `none`       | Refused `unsupported` before step 4.                                                                                                                                                                                                                                                       |

A session still `starting` after `sessions.start_timeout` (10 min, applied by `core:timers`) is `ended` with `start_timeout`; its run stays `planned`.

`report_to`, the box that receives news about the session: the caller's role box if the caller holds a lease (`role:orchestrator` or `role:job_orchestrator:<job>`), else `session:<caller>`; `user` for a user call and for server-started sessions.

One exception: a worker of a run whose `mode` is `interactive` or `yolo`, started by a caller that holds no lease (the user, or a session without one), reports to the job's orchestrator box (below) when a live session holds that lease. With no live holder the rule above applies unchanged, so the box is `session:<caller>` or `user`. A `standard` run is never affected.

The **orchestrator box** of a job is `role:job_orchestrator:<project>` when the job's `project` key names an open project (a live `project` job that is not `done`), else `role:job_orchestrator:<job>`. The exception above, RS-32 and the board's Ask orchestrator… (ux specification, board, section 3.2.1) use it, so a task in a project reports to its project's orchestrator. A done or archived project no longer counts: its tasks are ordinary jobs.

### Yolo runs

A run with `mode: yolo` gives the user a session with the same tools as their own sessions outside Plexus, placed in the Plexus structure: a job, a run, a folder, and a report to the job orchestrator. It is the user's choice. **A yolo session's outward actions bypass the outbox**: Plexus adds no permission rule of its own, so pushes, pull requests, tracker writes and messages go straight from the session, unreviewed and unapproved by Plexus. The user's own harness settings (for Claude Code, `~/.claude/settings.json` and its rules) still apply. The server still applies the role rules of a worker to its commands (roles.md).

- `run.create {mode: yolo}` without `brief` writes this brief:

  ```
  ---
  title: yolo session
  ---
  # Brief: <job> run <run>

  ## Goal

  None. This is a yolo session: it has no task, and the user directs it in its chat.
  ```

  A given brief is kept as written: it records why the session exists. The session is never told to act on it.

- `session.start` for a worker of a yolo run: step 3 asks for the permission profile `worker-yolo` (plugin `runtime.md` 4.1) instead of the role's; with no placement the folder is `workers-yolo` beside the data folder, so its permission files never reach other workers; the start prompt is the `worker_yolo` section of the start prompts template (instructions README 2.7), which names `role.show {role: worker, job, run}` and gives no task. A `prompt` is refused `invalid`. The session's role is `worker`.
- `role.show` for the session gives the environment text, not the worker role text (roles.md, Instructions).
- The session reports like any worker (`run.report`, then `session.done`); its report may have a section "For the card" that the job orchestrator merges.
- The card Log gets `yolo session <short> started (run <run>)` when the session is inserted and `yolo session <short> ended` when it ends (data `state.md` section 4). The `session.started` event's data has `mode: yolo`, and the `session.state` event to `ended` copies it.

YOLO-01. Given the core policy, then `worker-yolo` has only the agent workspace allows, whatever the packages and `agent_mcp`; its launch files are written under `.plexus/permissions/<runtime>/worker-yolo/` from a `permissions` call with role `worker`, the `worker` files keep every deny, and profile `worker-yolo` for another role is refused.
YOLO-02. Given a yolo run, when a worker session starts with no placement, then `permissionsFor` gets profile `worker-yolo`, the prompt is the `worker_yolo` section and the folder is `workers-yolo`; standard and interactive runs keep the worker profile, prompt and `workers`; a yolo start with `prompt` is refused `invalid` and spawns nothing.
YOLO-03. Given `run.create {mode: yolo}` without `brief`, then `brief.md` is the yolo brief; with a brief it is kept; without a brief and another mode the call is refused `usage`.
YOLO-04. Given a worker of a yolo run, when its session calls `role.show {role: worker}`, or a caller without a session calls `role.show {role: worker, job, run}`, then the text starts with the environment text, has no Rules and no worker role text, keeps `core/commands`, and its footer ends with `Mode: yolo`; a standard run's text starts with the Rules and has no `Mode`; `run` without `job` is `usage`; an unknown run is `not_found`.
YOLO-05. Given a yolo session that starts and is released, then the card Log events give `yolo session <short> started (run <run>)` and `yolo session <short> ended`; a standard worker's end adds no Log line.
YOLO-06. Given `runtime-claude-code` and the `worker-yolo` policy, then the settings file has empty `deny` and `ask` lists, the Plexus and workspace allows, no `--strict-mcp-config` and no `enableAllProjectMcpServers`; the `worker` policy still has the strict MCP config.

### session.startOrchestrator

`session.startOrchestrator {folder?, name?, prompt?, replace?}`, effect `user` (the user alone calls it; the dashboard's Start orchestrator button does). It runs the `session.start` steps for role `orchestrator`, which has no job, with these differences:

- The placement is a plain folder, `folder` or by default `orchestrator` beside the data folder, created if missing (`invalid` if it is not absolute or cannot be created). It is not a git repository.
- The model is the runtime's `orchestrator` tier (the model lookup in `data/config.md` section 4).
- The session has no `tier`, no parent and `report_to: user`; it is started with `keep_open`.
- The first turn is fixed: run `plexus role orchestrator`, register with `plexus session register --role orchestrator`, read mail and stay available. It also names this server's data folder, and `prompt` follows it.
- The host adopts the session when it registers (`session.register` step 2); it takes the lease when it goes live.

While an orchestrator session is `starting` or `live`, the call returns that session and spawns nothing, so a second click is harmless.

With `replace: true` and a live lease holder:

1. A `request` mail from the user asks the holder (its session box, with a wake at once) to write `STATE.md` with `state.set` and to answer.
2. The call waits up to 90 s for the answer or a `state.changed` event; after that it goes on with `stale_state: true` in the result.
3. It starts a new orchestrator that does not take the lease when it goes live: a session that goes live beside another live holder never takes the lease itself. Its first turn tells it, without asking the user, to register with `takeover` (`plexus session register --role orchestrator --takeover`), which moves the lease to it as `session.takeover` does, then read `STATE.md`, its mail and `board.show`.
4. The result carries `previous` (the holder) and `stale_state`. The old session gets the usual takeover notice, is shown `superseded` and is not released.

While a replacement exists (an orchestrator created after the holder's lease, holding none), or another replace call is in flight, the call returns it.

### session.register

For a session started outside the server, such as the orchestrator the user opens. `session.register {role, job?, run?, session?, env, pids?, takeover?}`, effect local, called with the agent file token.

1. The CLI (or MCP server) fills `env` with only the variables named in the host plugin's `whoami_env`, and `pids` with its ancestor process ids. The server calls `whoami(env, pids)` → `host_ref` and, for a host that identifies by process, `pid`. Not identified: `unsupported`.
2. A non-ended session whose recorded `host_ref` has the same `host` and `id` exists: adopt it. Return it with a new token, revoking the old one; its recorded `host_ref`, role and lease are unchanged. This is also how a session the server or a coordinator started joins when its host cannot set `PLEXUS_TOKEN` (plugin spec, `host.md` section 6), whatever its role, `reviewer` included.
3. `session` names a `starting` session from a `spawn: user` start: it becomes `live` with that `host_ref`.
4. Otherwise insert the session `live` with `report_to: user`.
5. For role `orchestrator` or `job_orchestrator`, take the lease if free. If a `live` session holds it and `takeover` is not set, refuse `conflict`: nothing is registered, `details.holder` names the holder and the message gives the register command with `--takeover`. With `takeover` the session is registered and takes the lease as `session.takeover` does (Role leases below), so a hand-started successor needs one call. An adopted coordinator (step 2) with `takeover` takes its lease the same way. `takeover` with any other role is `usage`.

The result holds the session id, its token (auth.md) and `pid`. The caller writes the token to the session token cache, keyed by the host session id (API `cli.md` section 2). Later CLI and MCP calls from that host session find the entry by the `whoami_env` values or by `pid` and act as the session, with no restart and no environment change. The CLI deletes the entry after `session.done`.

### session.done

`session.done {session?}`, called by the session itself (default) or the user.

| Role             | Precondition                               | Effects                                                                                   |
| ---------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------- |
| worker           | The run has a report; otherwise `conflict` | Sets `done_at`. Message `worker_done {job, run, result}` to `report_to`.                  |
| job_orchestrator | —                                          | Sets `done_at`. `notice` with `session` and `job` set to `report_to`.                     |
| others           | —                                          | Sets `done_at`. `notice` with `session` set (and `job` when there is one) to `report_to`. |

The result is the `Session`. When `session:<id>` has messages after its acknowledged position (the position `mail.read` marks as read), the result also carries `warning`, a sentence naming the count and saying to read and acknowledge them. The call still succeeds, and the session can still call `mail.read` and `mail.ack` until it is released. The count in `unacked` includes the role box of a lease holder; the warning counts the session box only. A `user` call naming another session gets the same result.

The session stays `live` until released. If the host's `completion_push` is true, the server writes the message and does not call `send`; otherwise the normal wake applies (mailbox.md).

### session.release

`session.release {session, children?}`. Allowed callers: the user; the session itself; its parent; the `orchestrator` lease holder; the server. Others: `forbidden`.

1. An ended session is returned unchanged. Otherwise the state is `starting`, `live` or `lost`.
2. Decide the worktree: `remove` only when the session's placement is a `worktrees` row and checks W1–W4 below all pass; else `keep`.
3. If the session has a `host_ref`, call `release(ref, {children: keep | release, worktree})`. A refusal is `conflict` with `details.reason`; nothing changes.
4. One transaction: session `ended` (`released`); a worker run still `running` becomes `abandoned`; leases it holds are freed; its token, or reviewer token, is revoked; a removed worktree gets `removed_at`.

Unacknowledged messages in the session's box stay there and become overdue as usual (mailbox.md).

### session.focus

`session.focus {session}`. Allowed callers: the user; the `orchestrator` lease holder. Others: `forbidden`.

1. A session that is `ended`, or has no `host_ref`, is `not_found`.
2. When the host plugin does not declare the `focus` capability, the call is `unsupported` and the plugin is not called.
3. Call `focus(ref)` with the session's `host_ref`, whose `worktree` defaults to the session's `cwd` when the ref has none. The answer `{focused}` is `session` or `workspace` (plugin `host.md` 2.6). A plugin answer `not_found` is `not_found`, `unsupported` is `unsupported`, and any other failure is `unavailable`.

Nothing in Plexus changes and no event is written.

### Reconciliation

`core:sessions-reconcile` runs every minute, and once at start-up after plugins are ready. For each host plugin that is `ready` and supports `list`:

| Registry state                                                                                     | Host `list`                                        | Result                                                                              |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------- |
| live, `session.done` called                                                                        | absent or `exited` once                            | `ended` (`exited`); no notice.                                                      |
| live, any other                                                                                    | absent from two results in a row, or `exited` once | `lost`; `notice` with `session` set to `report_to`.                                 |
| lost                                                                                               | present                                            | `live`.                                                                             |
| lost for longer than `sessions.lost_after` (24 h), measured from `last_seen_at`, else `started_at` | absent                                             | `ended` (`lost`); a `running` run becomes `abandoned`; leases freed; token revoked. |
| starting                                                                                           | —                                                  | Unchanged; `sessions.start_timeout` applies.                                        |

A host plugin that is not `ready`, or returns `unsupported` for `list`, causes no change.

## Role leases

Lease keys: `orchestrator` and `job_orchestrator:<job-id>`. Each lease has one role box, `role:<lease key>`. A lease row is `{role, session, since, previous}`.

A job in an open project never has its own `job_orchestrator` lease: `session.start {role: job_orchestrator, job}` and `session.register {role: job_orchestrator, job}` for it are refused `conflict`, with `details.project` and a message naming the project. The project's orchestrator covers the task; a complex task uses an interactive worker.

| Command                                  | Caller                                                                                                  | Rule                                                                                                                                                                                                                                                                            |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session.register`                       | a hand-started coordinator                                                                              | Takes the free lease (above); with `takeover`, also a held one, as `session.takeover`.                                                                                                                                                                                          |
| `session.startOrchestrator`              | the user                                                                                                | The new session takes the free `orchestrator` lease when it goes live. With `replace` and a live holder it does not; it takes the lease itself when it registers with `takeover` (above).                                                                                       |
| `session.start {role: job_orchestrator}` | a coordinator or the user                                                                               | The new session takes `job_orchestrator:<job>` when it becomes live, and the job's charter is created if absent.                                                                                                                                                                |
| `session.takeover {role, job?}`          | a session of that role (`orchestrator`, or `job_orchestrator` of that job) presenting its session token | Takes the lease whether free or held. The previous holder gets a `notice` with `session` set. The server calls the host plugin's `whoami` with `takeover_of` = the previous holder, so the host routes wake-ups to the caller. Taking a lease the caller holds changes nothing. |

A session of another role is refused `forbidden`. A session that goes live while another live session holds its lease never takes the lease itself. A lease has no expiry; it ends when its holder ends or is taken over. While a session does not hold a lease it must not read that role box (`forbidden`) and must not call `outbox.approveFromChat` or `state.set` for it. The previous holder stops when it reads the takeover notice (roles.md).

## Worktree removal

Applied at release, by the core. Every check must pass; otherwise the host is told `worktree: keep` and the failed checks are written to the server log. They are not part of the reply, because `session.release` returns a `Session`. The release itself still succeeds.

| #   | Check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W1  | The placement has a `worktrees` row (Plexus created it) without `removed_at`.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| W2  | The worktree's real path equals the path recorded in the `worktrees` row.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| W3  | `git status --porcelain` in the worktree is empty.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| W4  | The branch is merged: `git merge-base --is-ancestor <branch> <base>`; or the job has a `pr` ref whose cached state is `merged`; or the newest sent pr.create action of the worktree's job, sent after the worktree was created and whose target `head` is the branch, has an `external_id` in its result naming a pull request that the integration reports as merged (its `refs` `get` returns `state_label` `merged`). The last test covers squash and rebase merges, where the branch is never an ancestor of the base. |

The host plugin removes a worktree without `--force` and never deletes a branch (plugin `host.md`). The core deletes the local branch afterwards only if it created it, with `git branch -d`, which keeps a branch that git does not consider merged (a squash-merged branch stays).

### Worktree sweep

A session is usually released before its pull request merges, so W4 fails at release. The scheduler entry `core:worktree-sweep` (every 15 minutes) removes such a worktree later. For each `worktrees` row without `removed_at`:

1. Skip it unless at least one session records the worktree (as the `worktree` of its `host_ref`, else its `cwd`) and every such session is `ended`. A worktree used by a `starting`, `live` or `lost` session, or by no session, is never touched.
2. Run W2 to W4 as above. Any failure leaves the row for the next run.
3. Call the host's `release` for the newest such session with `children: keep` and `worktree: remove` (plugin `host.md` 2.3: releasing an ended session still removes the worktree). A refusal is written to the server log and leaves the row.
4. On success set `removed_at` and delete the branch as `session.release` does.

The sweep never forces and never deletes a branch git considers unmerged. It writes no event. It does not run on a merged-pull-request event; a merge is seen at the next scheduled run.

## Events

`run.created`, `run.status {from, to}`, `session.started {role, host, name, mode?}`, `session.state {from, to, reason?, mode?}`, `session.done`, `lease.changed {role, from_session, to_session}`, `message.created` for each message above.

## Worked example

1. Job orchestrator J (holds `job_orchestrator:node22`) calls `run.create {job: node22, brief}` → run `3`, `planned`.
2. J calls `session.start {role: worker, job: node22, run: 3, placement: {kind: new_worktree, repo: ~/src/app, branch: feature/node22, base: main}}`. Host `spawn: cli`; spawn succeeds; worker W is `live` with `report_to: role:job_orchestrator:node22`; run `running`.
3. W calls `run.report` (run `done`), then `session.done`; `worker_done` goes to `role:job_orchestrator:node22`.
4. J2 takes over from J with `session.takeover {role: job_orchestrator, job: node22}` before J reads it. J gets a takeover notice. J2 reads the role box from its cursor and gets `worker_done`.
5. J2 verifies the work and calls `session.release {session: W}`. W3 fails because of an untracked file: the host is told `worktree: keep`; W ends; the server log names W3.

## Acceptance scenarios

RS-01. Given a planned run and a `cli` host, when `session.start {role: worker}` succeeds, then the session is `live`, `host_ref` is stored, the run is `running`, and the spawn env holds `PLEXUS_TOKEN`.
RS-02. Given a running run, when another worker session is started for it, then it is refused `conflict`.
RS-03. Given a spawn that fails, then the session is `ended` (`spawn_failed`), its token is refused, and the run is `planned`.
RS-04. Given an `agent-tool` host, when `session.start` runs, then it returns a host call and the session is `starting`; after `session.confirm` it is `live`; without confirm for 10 minutes it is `ended` (`start_timeout`).
RS-05. Given a `none` host, then `session.start` is refused `unsupported` and no session row exists.
RS-06. Given a worker whose run has no report, when it calls `session.done`, then it is refused `conflict`.
RS-07. Given a worker with a `partial` report, when it calls `session.done`, then the run is `partial`, `worker_done` is in its `report_to` box, `done_at` is set, and the session is still `live`.
RS-08. Given a host with `completion_push: true`, when a worker calls `session.done`, then `worker_done` is written and `send` is not called.
RS-09. Given a live worker with a running run, when it is released, then the run is `abandoned` and the session `ended`.
RS-10. Given a host plugin that refuses `release`, then `session.release` is refused `conflict` and the session stays `live`.
RS-11. Given a live session absent from two consecutive host lists, then it is `lost` and `report_to` has a `notice`; absent from only one, it stays `live`; when it reappears, it is `live`.
RS-12. Given a session lost for 25 hours, when reconciliation runs, then it is `ended` (`lost`) and its leases are freed.
RS-13. Given a disabled host plugin, when reconciliation runs, then no session changes state.
RS-14. Given `job_orchestrator:node22` held by live session A, when B, a job orchestrator of node22, calls `session.takeover`, then B holds the lease, A's box has a `notice`, and `whoami` received `takeover_of` = A.
RS-15. Given A lost the lease to B, when A reads `role:job_orchestrator:node22`, then it is refused `forbidden`.
RS-16. Given a worker session, when it calls `session.takeover {role: orchestrator}`, then it is refused `forbidden`.
RS-17. Given `session.register` with env the host recognises, when called twice, then both calls return the same session id.
RS-18. Given `session.register {role: orchestrator}` while a live session holds the lease, then it is refused `conflict`.
RS-19. Given a release of a session whose worktree Plexus did not create, then the host is told `worktree: keep` and the server log names W1.
RS-20. Given a clean, merged, Plexus-created worktree, when its session is released, then the host is told `worktree: remove` and the row has `removed_at`.
RS-21. Given a done run, when `run.report` is called with a different body, then it is refused `conflict`.
RS-22. Given a `spawn: user` start, when the user's session calls `session.register {session}`, then that session becomes `live`.
RS-23. Given a hand-started orchestrator that ran `plexus session register --role orchestrator` with `PLEXUS_TOKEN` unset, when a later CLI call and an MCP tool call come from the same host session, then both act as that session (`auth.whoami` names it), the cache entry is owner-only, and a CLI call from another host session falls back to the file token.
RS-24. Given an ended session whose Plexus-created worktree is clean and whose branch is not an ancestor of its base, when the newest sent pr.create action for that branch names a pull request the integration reports as merged, then `core:worktree-sweep` calls the host `release` with `worktree: remove` and sets `removed_at`.
RS-25. Given the same worktree with a pull request that is open, or with no sent pr.create action, then the sweep removes nothing.
RS-26. Given a worktree that a `live` session records, then the sweep removes nothing even when its branch is merged.
RS-27. Given a merged worktree that is dirty (W3), then the sweep removes nothing.
RS-28. Given a live worker with a report and two unacknowledged messages in its own box, when it calls `session.done`, then the call succeeds and the result has a `warning` naming 2 unread messages; after `mail.ack` to the last of them, another `session.done` result has no `warning`.
RS-29. Given a worker whose own box is empty or fully acknowledged, when it calls `session.done`, then the result has no `warning`.
RS-30. Given a live orchestrator O holding the lease, when a hand-started session registers `{role: orchestrator}`, then it is refused `conflict` with `details.holder` O, a message naming `--takeover`, and no session; when it registers again with `takeover: true`, then it gets a token and holds the lease, O is `superseded` and has the takeover `notice`, and the new token can call `session.takeover`, `mail.read --box role:orchestrator` and `state.set`.
RS-31. Given a live job orchestrator J holding `job_orchestrator:<job>`, when a hand-started session registers `{role: job_orchestrator, job, takeover: true}`, then it holds that lease, J is `superseded` and has the takeover `notice`; `takeover` with role `worker` is refused `usage`.
RS-32. Given an `interactive` or `yolo` run and a live `job_orchestrator:node22`, when the user starts its worker, then the worker's `report_to` is `role:job_orchestrator:node22`; with no live holder it is `user`; for a `standard` run it is `user`; when the starting caller holds a lease, it is that caller's role box.
RS-33. Given an `interactive` or `yolo` run of task `fix-ci` whose `project` is the open project `cba`, and a live `job_orchestrator:cba`, when the user starts its worker, then `report_to` is `role:job_orchestrator:cba`; with no live holder it is `user`; when `cba` is `done`, the task is an ordinary job and the box is `role:job_orchestrator:fix-ci`.
RS-34. Given task `fix-ci` in open project `cba`, when `session.start {role: job_orchestrator, job: fix-ci}` or `session.register {role: job_orchestrator, job: fix-ci}` is called, then it is refused `conflict` with `details.project` `cba`; with `cba` `done`, it is allowed.
RS-35. Given a live session in a host with the `focus` capability, when the user calls `session.focus`, then the plugin gets its `host_ref` (with `worktree` set to the session's `cwd` when the ref has none) and the result is `{session, focused}`.
RS-36. Given a live worker W and the orchestrator O, when O calls `session.focus` on W it succeeds, and when W calls it, it is refused `forbidden`.
RS-37. Given a host without the `focus` capability, when `session.focus` is called, then it is refused `unsupported` and the plugin is not called.
RS-38. Given a host whose `focus` answers `not_found` or `unavailable`, or an ended session, then `session.focus` is refused `not_found`, `unavailable` and `not_found`.
