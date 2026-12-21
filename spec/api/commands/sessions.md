# Commands: sessions

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `session.start` | `plexus session start` | local: agent, user | no | `role`: worker \| job_orchestrator<br>`job`: JobId<br>`run`?: RunId<br>`tier`?: Tier<br>`placement`?: Placement<br>`name`?: string<br>`keep_open`?: boolean<br>`prompt`?: string | {session, host_call, instructions} |
| `session.startOrchestrator` | `plexus session start-orchestrator` | user: user | no | `folder`?: string<br>`name`?: string<br>`prompt`?: string<br>`replace`?: boolean | {session, host_call, instructions, previous, stale_state} |
| `session.confirm` | `plexus session confirm <session>` | local: agent, user | yes | `session`: IdIn<br>`host_ref`: object | Session |
| `session.register` | `plexus session register` | local: agent, user | no | `role`: Role<br>`job`?: JobId<br>`run`?: RunId<br>`session`?: IdIn<br>`env`: object<br>`pids`?: integer[]<br>`takeover`?: boolean | {session, lease, token, environment, pid} |
| `session.done` | `plexus session done` | local: agent, user | yes | `session`?: IdIn | SessionDone |
| `session.release` | `plexus session release <session>` | local: agent, user | yes | `session`: IdIn<br>`children`?: keep \| release | Session |
| `session.focus` | `plexus session focus <session>` | local: agent, user | yes | `session`: IdIn | {session, focused} |
| `session.list` | `plexus session list` | read: agent, reviewer, user | yes | `state`?: SessionState[]<br>`role`?: Role<br>`job`?: JobId<br>`limit`?: Limit<br>`cursor`?: Cursor<br>`id`?: IdIn[]<br>`lease`?: boolean | page of Session |
| `session.takeover` | `plexus session takeover` | local: agent, user | no | `role`: orchestrator \| job_orchestrator<br>`job`?: JobId | {lease, previous, acked_seq} |
| `role.show` | `plexus role <role>` | read: agent, reviewer, user | yes | `role`: Role<br>`job`?: JobId<br>`run`?: RunId | {role, text, sha256} |
| `state.set` | `plexus state set` | local: agent, user | yes | `text`: Markdown<br>`expect_rev`?: Rev or null | {rev} |

## session.start

Start a worker or job orchestrator session through the host plugin.

The caller's session (if any) becomes parent. The server mints a session token bound to the new session and its role and passes it to the host plugin, which sets it as PLEXUS_TOKEN in the session's environment; with spawn: agent-tool it is inside host_call. The token appears in no other result, log or event. With spawn: cli the session is live on return; with agent-tool or user it is starting until session.confirm or session.register. A worker run moves to running when its session goes live. tier defaults to the run's tier. name defaults to <job>-<run> for a worker (node22-3) and <job> for a job orchestrator. Without a placement a worker or job orchestrator runs in a folder Plexus creates beside the data folder: workers or job-orchestrators. A worker of a run with mode yolo gets the worker-yolo permission profile (plugin runtime.md 4.1), the worker_yolo start prompt, and the folder workers-yolo when no placement is given.

Errors:

- `not_found`: The job or run does not exist.
- `usage`: role is worker and run is missing.
- `conflict`: role is worker and the run is not planned.
- `conflict`: role is job_orchestrator and a live session holds role:job_orchestrator:<job>.
- `invalid`: The placement path is missing, not absolute, or new_worktree lacks repo or branch; the placement is inside another Plexus data folder or in an orchestrator's folder.
- `invalid`: The run's mode is yolo and prompt is given.
- `unsupported`: The host's spawn capability is none.
- `unavailable`: The host or runtime plugin is not enabled or timed out.

Example:

```json
{ "input": { "role": "worker", "job": "node22", "run": "3", "placement": { "kind": "new_worktree", "repo": "/home/dev/src/app", "branch": "feature/node22" } }, "output": { "session": { "id": "01JQ8M2Z7V5K3N2R8T6W4Y1A9C", "role": "worker", "job": "node22", "run": "3", "name": "node22-3", "host": "host-orca", "host_ref": { "id": "w-77" }, "cwd": "/home/dev/src/app.worktrees/node22-3", "model": "model-default", "tier": "default", "state": "live", "parent": "01JQ7Y0B4K6H2M9P3R5T7V1X3Z", "report_to": "role:job_orchestrator:node22", "done_at": null, "started": "2027-03-03T10:02:40+00:00", "ended": null, "runtime": "runtime-claude-code", "keep_open": false, "action": null, "lease": null, "unacked": 0, "delivery_overdue": false }, "host_call": null, "instructions": null } }
```

## session.startOrchestrator

Start the orchestrator through the selected host and runtime, in a plain folder beside the data folder.

Like session.start for a role that has no job. The model is the runtime's orchestrator tier (the default tier's model when the runtime has none). The session has no tier, no parent and report_to user; it takes the orchestrator lease when it is live and registers itself with session.register (the host adopts it by its host ref). The start prompt tells it to run plexus role orchestrator. The session is kept open (keep_open), because the orchestrator outlives its first turn. While an orchestrator session is starting or live and replace is not set, the call returns that session and starts nothing. With replace and a live holder it asks the holder for a hand-over (waits up to 90 seconds, then sets stale_state), starts a session that does not take the lease when it goes live, and that session takes it with session.takeover; if a replacement already exists or one is in flight, the call returns it.

Errors:

- `invalid`: folder is not absolute or cannot be created.
- `unsupported`: The host's spawn capability is none.
- `unavailable`: The host or runtime plugin is not enabled, timed out or refused the start (for example Orca is not running).

Example:

```json
{ "input": {}, "output": { "session": { "id": "01JQ8M2Z7V5K3N2R8T6W4Y1A9C", "role": "orchestrator", "job": null, "run": null, "name": "plexus", "host": "host-orca", "host_ref": { "id": "w-77" }, "cwd": "/home/dev/orchestrator", "model": "model-default", "tier": null, "state": "live", "parent": null, "report_to": "user", "done_at": null, "started": "2027-03-03T10:02:40+00:00", "ended": null, "runtime": "runtime-claude-code", "keep_open": true, "action": null, "lease": "orchestrator", "unacked": 0, "delivery_overdue": false }, "host_call": null, "instructions": null } }
```

## session.confirm

Record the host_ref of a starting session after an agent-tool spawn.

Errors:

- `not_found`: The session does not exist.
- `conflict`: The session is not starting.
- `forbidden`: The caller is not the session's parent and not the user.

Example:

```json
{ "input": { "session": "6W4Y1A9C", "host_ref": { "id": "w-77" } }, "output": "(Session, state live)" }
```

## session.register

Register a session the user started by hand, or claim a starting one, using the host plugin's whoami; returns its session token, which the CLI and MCP server cache for that host session.

Called with the agent file token (.plexus/agent.token), which identifies no session. The returned token is the session's credential from then on. A hand-started session cannot change its own environment, so the CLI (or the MCP server, for plexus_session_register) writes the token to an owner-only cache file in the OS cache folder, keyed by the host session id from whoami (cli.md section 2); later CLI and MCP calls from that host session read it there, with no restart. The environment lines are an optional override. Registering orchestrator or job_orchestrator takes the free lease. With takeover it also takes a held lease, as session.takeover does: the previous holder gets the takeover notice, is shown superseded and stays live until the user closes it; an adopted coordinator session takes its lease the same way. A repeat call for the same host ref returns the same session with a new token and revokes the old one. When the whoami ref's host and id match a session the core started that has not ended, the call adopts that session (whatever its role) and returns its token, minted again; this is how a session whose host cannot set PLEXUS_TOKEN joins (plugin host.md section 6).

Errors:

- `not_found`: The job, run or claimed session does not exist.
- `usage`: role is reviewer and no session is adopted (only the server starts reviewers).
- `usage`: takeover is set and role is not orchestrator or job_orchestrator.
- `conflict`: role is orchestrator or job_orchestrator, takeover is not set, and a live session holds that lease; details.holder holds that session's id and the message names the register command with takeover.
- `unsupported`: The host plugin cannot identify the caller from env.
- `forbidden`: The caller presents a session token (it is already registered).

Example:

```json
{ "input": { "role": "orchestrator", "env": { "ORCA_AGENT_SESSION_ID": "4e2c9a17", "ORCA_TERMINAL_HANDLE": "t-1" }, "pids": [ 48210, 48177, 1022 ] }, "output": { "session": "(Session, role orchestrator, live)", "lease": { "role": "orchestrator", "session": "01JQ7Y0B4K6H2M9P3R5T7V1X3Z", "since": "2027-03-03T09:00:00+00:00" }, "token": "pxa_(43 characters)", "environment": [ "PLEXUS_TOKEN=pxa_(43 characters)" ], "pid": null } }
```

## session.done

The calling session reports that its work is finished.

Default session: the caller's, from its session token. Sets done_at. The result carries a warning when session:<id> has unacknowledged messages; the call still succeeds and the session can still read and acknowledge them. A worker's call writes a worker_done message to the session's report_to box; any other role's call writes a notice with the session set. The server then wakes the recipient where the host supports wake. The session stays live until released.

Errors:

- `not_found`: The session does not exist.
- `forbidden`: An agent names a session other than its own.
- `conflict`: A worker's run has no report yet.
- `conflict`: The session is ended or lost.

Example:

```json
{ "input": {}, "output": "(Session with done_at set)" }
```

## session.release

End a session through the host plugin.

Releasing an ended session returns it unchanged. Any lease the session holds is freed, and its session token is revoked.

Errors:

- `not_found`: The session does not exist.
- `forbidden`: The caller is an agent that is not the session's parent, not the session itself and not the orchestrator lease holder.
- `conflict`: The host plugin refuses (for example it would stop children the core keeps); details.reason holds its reason.
- `unavailable`: The host plugin is not enabled or timed out.

Example:

```json
{ "input": { "session": "6W4Y1A9C" }, "output": "(Session, state ended)" }
```

## session.focus

Bring a session's chat or workspace forward in the host.

Calls the host plugin's focus (plugin host.md 2.6) for the session's host_ref. focused is session when the host selected the session's own chat or terminal, workspace when it could only bring forward the folder or worktree the session runs in (host-orca always returns workspace). Changes nothing in Plexus and writes no event.

Errors:

- `not_found`: The session does not exist, has ended, or the host has no such session or workspace.
- `forbidden`: The caller is an agent that does not hold the orchestrator lease.
- `unsupported`: The host plugin has no focus operation or its focus capability is not true.
- `unavailable`: The host plugin is not enabled, not running or failed.

Example:

```json
{ "input": { "session": "6W4Y1A9C" }, "output": { "session": "01JQ8M2Z7V5K3N2R8T6W4Y1A9C", "focused": "workspace" } }
```

## session.list

List sessions, newest first, with leases and mail delivery status.

Errors:

- `invalid`: A short id matches more than one session; details.matches lists them.

Example:

```json
{ "input": { "state": [ "live" ] }, "output": { "items": [], "next_cursor": null } }
```

## session.takeover

Move a coordinator role lease to the calling session.

Takes a free or held lease. The previous holder gets a notice message. The server calls the host plugin's whoami with takeover_of set to the previous holder, so the host routes the role's wake-ups to the caller. Taking a lease the caller already holds changes nothing. The previous holder stays live in its host, with its token and mailbox, until the user closes it; its Session.state reads superseded meanwhile, and taking the lease back clears that.

Errors:

- `usage`: role is job_orchestrator and job is missing.
- `forbidden`: The caller presents no session token.
- `not_found`: The job does not exist.

Example:

```json
{ "input": { "role": "orchestrator" }, "output": { "lease": { "role": "orchestrator", "session": "01JQC0000000000000000000AA", "since": "2027-03-04T08:00:00+00:00" }, "previous": "01JQ7Y0B4K6H2M9P3R5T7V1X3Z", "acked_seq": 41 } }
```

## role.show

The assembled instruction text for a role: protected Rules, role text, user profile; for a worker of a yolo run, the environment text.

With job, the job type's playbook text and the charter are included for job_orchestrator. run, with job, names the worker's run when the caller has no session (a session's own run wins); without job it is usage. A worker of a run with mode yolo gets the environment text instead of the Rules, role text and fragments (behaviour roles.md). The CLI prints text only.

Errors:

- `not_found`: The job does not exist, or run is given and that run does not exist.
- `usage`: run is given without job.
- `invalid`: A protected section differs from the core after resolution (plugin layers.md L5); details: {rule: "L5"}.

Example:

```json
{ "input": { "role": "worker" }, "output": { "role": "worker", "text": "## Rules\n…", "sha256": "(64 hex)" } }
```

## state.set

Replace STATE.md, the orchestrator's hand-over text.

The user may also call it. STATE.md never affects the board.

Errors:

- `forbidden`: The caller's session does not hold the orchestrator lease.
- `conflict`: expect_rev is given and differs from the current rev; details.current_rev holds it.
- `invalid`: text is longer than 32 KiB.

Example:

```json
{ "input": { "text": "## In flight\n- node22: waiting on the runner image." }, "output": { "rev": "19c4e7a05b2d83f6" } }
```

