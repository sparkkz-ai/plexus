# Host interface

A host plugin starts, wakes, lists and ends agent sessions in one agent host. Schema: `schemas/host.schema.json`. The core owns the session registry, role leases and mailboxes; the host plugin owns only the mechanics of its host.

## 1. Session references

`spawn` and `whoami` return a `SessionRef` `{host, id, name, worktree?, data?}`. The core stores it as the session's `host_ref` and passes it back unchanged in `send`, `release` and `list`. The core reads `host`, `id`, `name` and `worktree` only. `data` is opaque to the core, at most 32 keys, and is where the plugin keeps what it needs later (for example a host-side group id).

`name` must be unique among the host's live sessions. The core supplies it in `spawn` (section 5 gives the scheme); the plugin must use it as the host's display name where the host has one.

## 2. Operations

### 2.1 spawn

Params: `{session, role, name, title?, prompt, placement, runtime, folder_files?, env, keep_open, parent?, takeover_of?}`.

| Param | Rule |
|---|---|
| `session` | The core's session id, for the plugin's own records. The session itself is identified to the server by its token in `env` |
| `role` | `orchestrator`, `job_orchestrator`, `worker` or `reviewer`. The core spawns an `orchestrator` (with no `parent`) only through `session.startOrchestrator`, when the user presses Start orchestrator or New orchestrator session in the dashboard; a user may also open one by hand (2.5) |
| `prompt` | First user turn for the session. Delivered verbatim |
| `placement` | `folder {path}`, `worktree {path}` or `new_worktree {repo, branch, base?, root}` (the API spec's `Placement`, plus `root`, which the core sets as the data spec's `worktrees` table says). For `new_worktree` the plugin creates a worktree of `repo` on a new branch `branch` from `base`, at a path under `root` (advisory for `host-orca`, section 6), and returns its absolute path in `ref.worktree`. The plugin must refuse (`invalid`) if `branch` already exists. If `base` names a local branch that is strictly behind its `origin/` counterpart (no commits of its own, the remote has newer ones), a host that can tell bases the worktree on `origin/<base>` instead, so a stale local branch is not used; it does not fetch, and it uses `base` as given when the branch is current, ahead, diverged, has no `origin/` counterpart, or is already a remote ref such as `origin/main`. `host-orca` records the substitution as `ref.data.base` If the session fails to start after the plugin created the worktree, the plugin leaves the worktree and branch in place and names both in the failure reason |
| `runtime` | `{name, agent?, model, argv?, env?, stdin?}`. With `runtime_launch: argv` the plugin runs `argv` with `runtime.env` added and writes `stdin`, when present, to the process's stdin; with `agent` it starts the host's agent `agent` with model `model` |
| `folder_files` | With `runtime_launch: agent` only. The plugin writes each file, relative to the placement folder, after the folder exists and before the agent starts. The placement folder must exist; the plugin does not create it (`invalid` otherwise). An existing file is overwritten only if its SHA-256 is in `replace_if`; otherwise spawn fails with `conflict` naming the file. In a git worktree, each written path is added to the file `git rev-parse --git-path info/exclude` names (in a linked worktree this is the repository's common `info/exclude`; git does not read a per-worktree one) |
| `env` | Added to the session's environment exactly. It holds `PLEXUS_TOKEN`: the token `session.start` minted, bound to this session and its role (a reviewer token for role `reviewer`). The plugin must not write the token anywhere else, and must remove from the session's environment every variable with a session-identity prefix (README 3.2) that it did not receive in `env` |
| `keep_open` | The session stays available for the user to type into after its task ends |
| `parent` | The coordinator's ref. For sessions the server starts itself (reviewers), the ref of the orchestrator lease holder, or absent when no session holds it. Absent for an `orchestrator`, which has no coordinator. The core never routes a reviewer's mail to this parent; it is only for hosts that require one |
| `takeover_of` | The previous holder of the role, when this spawn is a takeover (section 4) |

Result by capability `spawn`:

| `spawn` | Result | Core behaviour |
|---|---|---|
| `cli` | `{ok, ref}` | Session `live` when spawn returns |
| `agent-tool` | `{ok, tool_call: {tool, input, id_from}}` | `session.start` returns the tool call (with `env` inside it) to the coordinator as `host_call`; the caller makes the call and passes the id found at JSON Pointer `id_from` in its result as `host_ref` to `session.confirm(session, host_ref)`, which stores `{host, name, ...host_ref}` |
| `user` | `{ok, user_steps}` | `session.start` returns the text for the user as `instructions`; the new session registers itself (`session.register`, which calls `whoami`) |
| `none` | `{ok:false, code:"unsupported"}` | `session.start` fails with `unsupported` |

### 2.2 send

Params `{ref, text}`. Wakes the session with one line of text from the core (at most 500 characters, no newline). The plugin must deliver `text` verbatim, as a new user turn if the session is idle, or queued for its next turn if it is running. Result `{ok:true}` means the host accepted it, not that the agent read it. The mailbox stays the record (design section 4). A host may wrap the text in its own header; the text itself must arrive unchanged.

Failures: `not_found` (the host has no such session), `unavailable` (the host is not running), `unsupported` (`wake: none`).

### 2.3 release

Params `{ref, children, worktree}`. Ends the session.

- `children: keep` (the core's default): if the host would also stop sessions this session started, the plugin must return `refused` and stop nothing.
- `worktree: remove`: after the session ends, the plugin removes `ref.worktree` with its host's own tool, never with a force option and never deleting the branch. The core sends `remove` only after its own check that Plexus created the worktree, that its real path equals the recorded path, and that it is clean and merged.
- Releasing a session that has already exited returns `{ok:true}`, and with `worktree: remove` still removes `ref.worktree` (the core's worktree sweep relies on this). Releasing an unknown session returns `not_found`.

### 2.4 list

Params `{}`. Result `{ok, sessions: [{ref, liveness}]}`, with `liveness` `running`, `idle` or `exited`. The plugin returns every session it can see in the host, whether or not Plexus started it; the core matches by `ref.id`.

### 2.5 whoami

Params `{env, pids?, takeover_of?}`. Identifies the calling session for a session the user opened (the orchestrator, or a `spawn: user` session). Such a session calls `session.register` with the agent file token. The CLI reads `whoami_env` from `host.status`, sends only the variables named there and its ancestor process ids, and the server forwards them to `whoami`. Result `{ok, ref, pid?}` or `not_found` when the caller is not in a host session. `pid` is the entry of `pids` that identified the session, returned by a plugin that identifies sessions by process. `takeover_of` has the meaning of section 4.

A session the core started whose host cannot set `env` (section 6) also calls `session.register`: when the `whoami` ref's `host` and `id` match a session the core recorded that has not ended, the core adopts that session and returns its token, minted again as for any repeat register, instead of creating a session (behaviour spec, `runs-sessions.md`).

`session.register` returns a token bound to the new session. The CLI or MCP server that called it caches the token in an owner-only file keyed by `ref.id` and finds it there on later calls from the same host session, by the `whoami_env` values or by `pid` (API `cli.md` section 2). The host plugin takes no part in this.

### 2.6 focus

Optional. Params `{ref}`. Brings the session's own view forward in the host so the user can type into it. Result `{ok:true, focused}`, where `focused` is `session` when the host selected the session's chat or terminal, or `workspace` when it could only bring forward the folder or worktree the session runs in. Failures: `not_found` (the host has no such session or workspace), `unavailable` (the host is not running or the command failed), `unsupported` (the plugin has no `focus`; the core also refuses without calling when the `focus` capability is not `true`).

## 3. Capabilities and degradation

| Capability | Values | Core behaviour |
|---|---|---|
| `spawn` | `cli`, `agent-tool`, `user`, `none` | Section 2.1 |
| `wake` | `live`, `none` | `none`: the core never calls `send`; messages wait in the mailbox, and the dashboard shows the chat panel as "read on next turn" |
| `completion_push` | boolean | Section 3.1 |
| `runtime_launch` | `argv`, `agent` | Which runtime output the core asks for (runtime.md 4) |
| `runtimes` | runtime names | The core refuses to start if the selected runtime is not listed; doctor reports it |
| `focus` | boolean, optional, default `false` | Section 2.6. `false`: the core never calls `focus` and the dashboard hides Go to session |

Any other operation the plugin lacks returns `unsupported`. `list` returning `unsupported` disables lost-session detection; doctor reports it.

### 3.1 Completion and wake

On `session.done` the core always writes `worker_done` to the coordinator's mailbox first.

- `completion_push: false`: the core then calls `send` on the coordinator.
- `completion_push: true`: the host itself tells the coordinator when the worker reports completion through the host's own mechanism (the host package's worker fragment tells the worker how). The core does not call `send` at once.
- In both cases, a message that stays unacknowledged is woken by the scheduler entry `core:delivery` on its fixed schedule: 1, 5 and 15 minutes after the message, then every 30 minutes (data spec, `config.md` section 4). That schedule applies to every message, not only `worker_done`. With `wake: none`, the core never calls `send`.

### 3.2 Liveness and lost sessions

The core calls `list` every 60 s (scheduler entry `core:sessions-reconcile`) while any session it records as `starting` or `live` is on that host, and on demand from doctor. A recorded session that called `session.done` moves to `ended` when it is absent from one successful `list` result or `exited` in one. Any other recorded session moves to `lost` when it is absent from two consecutive successful results or `exited` in one. A failed `list` changes nothing.

## 4. Role lease and takeover

Takeover is a change of role lease in the core. The host plugin is involved only to move host-side state the new session needs, such as a host's own message routing to the coordinator.

1. The core acquires the lease for the new session (`session.takeover`, or a spawn or registration that takes it).
2. It passes the previous holder's ref as `takeover_of` in `spawn`, or in `whoami` when the user opened the new session.
3. The plugin moves host-side routing from `takeover_of` to the new session, if its host has any, before returning. Failure to move it returns `{ok:true, ref}` plus a log warning: the mailbox still works.
4. The new session reads its mailbox from the acknowledged cursor.
5. The old holder keeps running and is not released. It receives a notice, and its later lease-guarded calls are refused `forbidden`. The user or the new holder can release it with `session.release`.

Changing host (`host.use`, user credential) affects new spawns only. Each recorded session keeps `ref.host`; the core routes `send`, `release` and `list` for it to that host's plugin, which keeps running while it has live sessions.

## 5. Names the core supplies

| Session | `name` |
|---|---|
| Orchestrator | `plexus` |
| Job orchestrator | `<job id>` |
| Worker | `<job>-<run>` (`node22-3`) |
| Reviewer | `review-<short action id>` |
| Poll | `poll-<package id>-<source id>` (a poll run is launched by the server, not by a host; the name is passed to `runtime.launch`) |

If the name is taken by a live session, the core adds `-2`, `-3`, and so on.

## 6. Orca mapping (`host-orca`)

Capabilities: `spawn: cli`, `wake: live`, `completion_push: true`, `runtime_launch: agent`, `runtimes: [claude-code]`. Manifest `whoami_env: [ORCA_AGENT_SESSION_ID, ORCA_TERMINAL_HANDLE]`; `env_passthrough: []`.

The plugin runs every `orca` command with `execFile`, an argument array, and the server's environment minus every variable whose name starts with `ORCA_`. Orca otherwise treats the call as coming from the session those variables name and refuses `--from` for any other session (`consumer_fenced`).

Every `orca` command in this section runs with `--json`, and the plugin reads Orca's JSON answer (`{ok, result}` or `{ok:false, error:{code, message}}`).

**Chat wakes.** Orca runs a worker as a chat or as a terminal, by the user's setting for new agent tabs. The plugin wakes a worker that runs as a chat with `orca agent send`, which delivers the text as a person's chat message: it opens no follow-up dispatch, and the idle turn after it does not make Orca escalate. Any `orca orchestration send` to the worker re-arms that escalation. A worker that runs as a terminal is woken through its dispatch.

**Follow-ups.** When a worker that has reported done is sent Orca mail, Orca starts a follow-up dispatch and `worker-show` on the original dispatch returns `handedOnTo`. Plexus wakes of a chat worker open none, so follow-ups arise from other Orca mail to the dispatch and from wakes of terminal workers. The plugin resolves a ref to its *current dispatch* by calling `worker-show --dispatch <ref.id>` and repeating on `handedOnTo` until it is absent (at most 10 steps; more is `unavailable`). `ref.id` never changes.

| Operation | Orca CLI |
|---|---|
| spawn, `folder` or `worktree` | Write `folder_files`; `orca orchestration worker-start --spec-file - --worktree path:<path> --agent <runtime.agent> --model <runtime.model> --task-title <title or name> --display-name <name> [--keep-open] --from <parent.data.handle> --json`, with `prompt` on stdin. When the receipt's `mode` is `structured` (a chat), then `orca orchestration worker-show --dispatch <dispatchId> --json --full`; its `dispatch.processIncarnation` is `structured:<Orca session id>`, and that id becomes `ref.data.chat`. A failure or any other value logs a warning, the spawn still succeeds, and the ref has no `data.chat` |
| spawn, `new_worktree` | `orca worktree create --name <name> --repo path:<repo> --base-branch <base> --branch <branch> --no-parent --setup skip --json`. Orca owns where its worktrees go, so `root` is advisory: the plugin accepts the folder Orca chose (`result.worktree.path`) and returns it as `ref.worktree`. After the branch-exists check, the plugin runs `git -C <repo> rev-list --left-right --count refs/heads/<base>...refs/remotes/origin/<base>`; when the output is `0<TAB>N` with `N > 0` (the local branch is strictly behind `origin/<base>`), `--base-branch` is `origin/<base>` and `ref.data.base` is that value. Any other output, or a git failure, leaves `<base>` as given; nothing is fetched. Then write `folder_files` and continue as above with `--worktree path:<path>` |
| spawn, no `parent`, role other than `orchestrator` | `refused` with reason "Orca needs a coordinator session". For a reviewer, the action waits for the user (`awaiting: user`) and appears in needs-you |
| spawn, role `orchestrator`, no `parent` | Orca starts a worker only from a sender, and the plugin runs without the `ORCA_` variables that name one. So: for a `folder` placement, first `orca repo add --path <folder> --kind folder --json` (idempotent; Orca starts workers only in folders it knows); then `orca terminal create --worktree path:<folder> --title "Plexus coordinator" --json` and use the terminal's handle as `--from` in the `worker-start` call of the first row. The ref's `data` has `root: "1"`, `from` (that handle) and `coordinator` (the terminal handle). A failed `repo add`, `terminal create` or `worker-start` closes the terminal. `release` closes it (`orca terminal close --terminal <handle> --json`) after releasing the worker, and releases the orchestrator as it does a spawned worker |
| spawn, `folder` placement, `worker-start` answers `selector_not_found`, the folder exists and has no `.git` | `orca repo add --path <folder> --kind folder --json`, then `worker-start` once more. Any other failure is returned as it is |
| send, ref with `data.chat` | `orca agent show --id orca_session_id:<ref.data.chat> --json`; an empty `places` list means the chat is closed: return `not_found` and send nothing. Then `orca agent send --id orca_session_id:<ref.data.chat> --text <text> --json`. Orca adds no header; `text` arrives as a chat message. If `agent show` fails, or `agent send` answers `agent_terminal_unsupported`, use the next row. Any other `agent send` failure is returned as `unavailable`. A `whoami` ref of a session the user opened never uses this row |
| send | `orca orchestration worker-show --dispatch <current> --json` first (`<current>` is the current dispatch); if `liveness` is `exited`, return `not_found` and send nothing. Otherwise `orca orchestration send --to dispatch:<current> --type status --subject Plexus --body <text> --run <ref.data.run>`, plus `--from <ref.data.from>` when the session has a parent. For a `whoami` ref, skip `worker-show` and send `--to <ref.data.handle> --from <ref.data.handle>`. Orca's `dispatch_not_found` maps to `not_found`. Orca adds a `From`/`Subject`/`Reply` header around `text`; the text itself is unchanged |
| release | Use the current dispatch in place of `<ref.id>` in every `worker-show`, `worker-stop`, `worker-release` and `worker-abandon` call below. `worker-show --dispatch <ref.id> --json`. If the original dispatch is `exited` with `terminalState` `released` and has no `handedOnTo`, return `{ok:true}`. If `state` is `succeeded`, `failed` or `stopped`: `worker-release --dispatch <ref.id>`. Otherwise: with `children: keep`, list the session's children (`worker-list --run <ref.data.run> --json --full`, rows whose `projection.parent.taskId` is this session's task id, `ref.data.task`); if any is `live`, use `worker-abandon` and return `refused` if Orca refuses it; else `worker-stop --dispatch <ref.id>` followed by `worker-release --dispatch <ref.id>`. With `children: stop`, `worker-stop` then `worker-release`. Orca's `dispatch_not_found` maps to `not_found` |
| release, `worktree: remove` | `orca worktree rm --worktree path:<ref.worktree> --json` (no `--force`, no `--delete-branch`) |
| list | `orca orchestration worker-list --json --full`, following `page.nextCursor` until it is null. One entry per worker. A row whose `resource.ownerDispatchId` is another dispatch is superseded and omitted; every other row is returned with `ref.id` = `resource.originDispatchId` (else its `dispatchId`), liveness from that row, and `data.chat` = the Orca session id in `resource.endpointIncarnation` when that is `structured:<id>`. Each returned row's `projection.liveness.verdict` `exited` → `exited`; `live` with `projection.stage.activity` `working` → `running`; any other `live` row → `idle`. `name`: the id |
| whoami | First, when `ORCA_TERMINAL_HANDLE` is set, look it up in `orca orchestration worker-list --json --full` (following `page.nextCursor`) by each row's `agentTerminalHandle`; on a match, return ref `{id: <that row's resource.originDispatchId, else its dispatchId>}`, the id `spawn` returned, with `name`: the id, and `data.chat` as in `list`. Otherwise `ORCA_AGENT_SESSION_ID` → ref `{id: <that>, data: {kind: "chat", handle}}`; else `ORCA_TERMINAL_HANDLE` → `{id: <that>, data: {kind: "terminal", handle: <that>}}`. `name`: the id |
| focus | `orca worktree activate --worktree path:<ref.worktree> --json`, then `orca window focus main --json`. Orca has no command that selects one agent chat's tab or pane (checked 2026-12-22: `agent show` only reports `places`, `terminal switch` takes terminal handles, `bot chats open` takes bot chats), so the result is `focused: "workspace"` for every session. A ref without `worktree` returns `not_found`. A failed `worktree activate` returns `not_found` for `selector_not_found` and `unavailable` otherwise; a failed `window focus` returns `unavailable` |
| takeover | `orca orchestration run-use --id <takeover_of.data.run> --from <new session's handle>`; the new ref keeps `data.run` |

`ref` from spawn: `{host: "orca", id: <receipt dispatchId>, name, worktree?: <receipt workspace after the first "::">, data: {run: <receipt runId>, task: <receipt taskId>, from: <parent's Orca handle>, handle: <receipt terminal>, chat?: <Orca session id>}}`, with `worktree` only for `new_worktree` and `chat` only for a worker that runs as a chat (spawn row above). `processIncarnation` and `endpointIncarnation` are not in Orca's `--help`; without them the plugin wakes through the dispatch. A ref's `data.handle` is what the plugin passes as `--from` when that session is the `parent` of a new spawn. For a `whoami` ref, `handle` is `orca_session_id:<ORCA_AGENT_SESSION_ID>`.

Folder files: for runtime `claude-code`, `.claude/settings.local.json` (runtime.md 6).

Orca does not pass the `worker-start` call's environment to the worker, so a session spawned on Orca starts without `PLEXUS_TOKEN`. It runs `plexus session register` first, from its own shell: `whoami` returns the spawned session's `ref.id`, and the core adopts the session it recorded (section 2.5) and returns its token. The token is never written to the worktree. The host-orca worker and coordinator fragments tell workers and job orchestrators to do this; a reviewer on Orca joins the same way.

Worker fragment: after `session.done`, the worker sends `orca orchestration send --type worker_done --outcome <succeeded|failed> --subject <job id> --body <one line>` exactly as Orca's preamble shows. A worker that ends a turn without it makes Orca mail its coordinator an `escalation` ("Worker stopped without reporting"); the coordinator treats those as noise while the Plexus session is `live`. For a chat worker, Orca sends one after the session's first turn and later only after a turn that followed Orca mail, not after a Plexus wake by `agent send`. A job orchestrator, which sends no `worker_done` while it serves the job, therefore gets one escalation per session.

## 7. Claude Code mapping (`host-claude-code`)

Capabilities: `spawn: cli`, `wake: live`, `completion_push: false`, `runtime_launch: argv`, `runtimes: [claude-code]`. Manifest `whoami_env: []`; the plugin uses `pids`.

| Operation | Mechanism |
|---|---|
| spawn | Run `runtime.argv` (from `runtime.launch` with `interactive: true`; runtime.md 6) with cwd = placement path. For `new_worktree`, the plugin first runs `git -C <repo> worktree add -b <branch> <root>/<name> <base>`. The process prints `backgrounded · <id> · <name>`, and `<id>` becomes `ref.id` |
| send | Find the session record in `~/.claude/sessions/*.json` whose `jobId` or `sessionId` equals `ref.id`, authenticate on `messagingSocketPath` with the key in `~/.claude/sessions/<pid>.*.key`, and write the user message frame carrying `text`. If the record, key or socket is absent, `not_found` |
| release | `claude stop <ref.id>`. The plugin never uses `claude rm`, which deletes the worktree; `worktree: remove` runs `git -C <repo> worktree remove <ref.worktree>` without `--force`. Sessions never own other sessions here, so `children: keep` changes nothing. A session Claude Code cannot stop (an interactive session, a record without `jobId`) is released with `refused` and no command; the core then follows section 4 step 5 |
| list | `claude agents --all --json` for background sessions (`status: "busy"` → `running`, `status: "idle"` → `idle`, whatever the `state` (`done`, `failed` and `blocked` describe the last turn or a wait for the user, such as for a login); `state: "stopped"` → `exited`; an entry with no `pid` → `exited`, except `state: "working"` with no `pid`, a session that is starting, which is `running`) plus the records in `~/.claude/sessions/`; a record whose process is gone is `exited` |
| whoami | Walk `pids` and return the first pid that has `~/.claude/sessions/<pid>.json`, with its `jobId` as `ref.id` when the record has one, else its `sessionId`, and its `name` (else the `sessionId`) as the ref's `name` |
| takeover | No host-side routing; nothing to move |

The plugin always uses Claude Code's default config folder, `~/.claude`; `CLAUDE_CONFIG_DIR` never reaches plugins (README 3.2), and the plugin has no setting for another folder. The session socket format is Claude Code's own and is not a documented interface. The plugin's contract tests run against a recorded fixture; a mismatch at run time returns `unavailable`, and the mailbox still holds the message.

## 8. Worked example: a worker on Orca

The coordinator calls `session.start({job: "node22", run: "3", role: "worker", tier: "default", placement: {kind: "worktree", path: "/w/app-node22"}})`. The core calls `runtime.model({tier:"default"})` → `sonnet`, uses the `folder` files from `runtime.permissions({role:"worker", …})`, mints the session token, then:

```json
{"jsonrpc":"2.0","id":7,"method":"spawn","params":{
 "session":"01JQ8M2Z7V5N7Q2M8W0B3D6F9H","role":"worker","name":"node22-3",
 "prompt":"Run `plexus role worker`, then do the brief at /d/jobs/node22/runs/3/brief.md",
 "placement":{"kind":"worktree","path":"/w/app-node22"},
 "runtime":{"name":"claude-code","agent":"claude","model":"sonnet"},
 "folder_files":[{"path":".claude/settings.local.json","content":"{…}","replace_if":[]}],
 "env":{"PLEXUS_TOKEN":"pxa_…"},"keep_open":false,
 "parent":{"host":"orca","id":"ctx_51a0","name":"node22","data":{"run":"run_77"}}}}
```

The parent ref above also carries `"handle":"orca_session_id:4e2c…"`, which the plugin passes as `--from`. Result: `{"ok":true,"ref":{"host":"orca","id":"ctx_9f13","name":"node22-3","data":{"run":"run_77","task":"task_3c1a","from":"orca_session_id:4e2c…","handle":"orca_session_id:b81d…"}}}`.
