# SP-2 Findings: Orca orchestration behaviour for `host-orca`

## 1. Question

> On Orca: does `orca orchestration send` wake an idle worker; does `worker-start --spec-file` accept the spec file and `--model`; does a Claude Code agent started by Orca honour `.claude/settings.local.json` written into the folder before start; what does `worker-list --json` report for `running`, `idle`, `exited`; does `run-use` move a run to a new coordinator? Can a worker started by a coordinator start workers of its own (the nesting depth `execution.md` section 1.3 relies on for lane orchestrators)?

*(Source: `spec/plan/items.md`, row SP-2.)*

## 2. Summary

| # | Question | Answer |
|---|---|---|
| 1 | Does `send` wake an idle worker? | **Yes.** The message arrives as a new user turn within about 1 s and the worker acts on it. It is **not delivered verbatim**: Orca wraps the body in a `From:` / `Subject:` / `[Reply: …]` header. `worker-show` `activity` goes `idle` → `working` → `idle`; `state`, `stage` and `liveness` do not change. |
| 2 | `--spec-file` and `--model`? | **Both accepted.** `--agent claude --model haiku` and `--model claude-haiku-4-5` start; the receipt echoes `model` and adds `effort: "medium"`. `--agent copilot --model …` is refused: `invalid_argument: Agent copilot does not support launch-time model selection. Omit --model to run the model from its own config.` |
| 3 | `.claude/settings.local.json` honoured? | **Yes.** An `Edit(//<abs path>)` deny and a `Bash(touch:*)` deny were both enforced; the matching allow controls succeeded. Orca did not modify the file (SHA-256 unchanged). Orca launches Claude in "Approve for me" (auto) mode on this machine, and deny rules still apply. |
| 4 | `worker-list --json` states? | Orca has no `running`/`ready`/`idle` liveness. Concise view: `state` (`ready`, `succeeded`, `stopped`), `liveness` (`live`, `exited`), `terminalState` (`active`, `retained`, `reclaimable`, `released`). Running vs idle is visible only in `worker-show` `activity` (`working`/`idle`) or `worker-list --full` `projection.stage.activity` (`working`/`done`/`unknown`). |
| 5 | Does `run-use` move a run? | **Yes.** `run-use --id <run> --from <handle>` (the flags host.md uses) binds the run to the new handle, moves the whole run mailbox (including earlier unread mail) and fences the old coordinator (`consumer_fenced`). A subsequent `worker_done` arrived only at the new coordinator. A worker cannot take its own run: `worker_cannot_coordinate_own_run`. |
| 6 | Nesting? | **Yes, to at least depth 2.** A worker started a child, and the child started a grandchild; all three joined the coordinator's run with `projection.parent: {taskId: <parent task>}`. Each `worker_done` went to the immediate parent, which was woken by it. No refusal was met; the cap was not probed beyond depth 2. |

Additional findings that affect `host-orca` (details in section 4):

- **A1.** Inside an Orca agent session, `--from <other handle>` is refused (`consumer_fenced`). From a process with no `ORCA_*` variables, `--from <handle>` works. The plugin must strip `ORCA_*` from the environment of every `orca` call.
- **A2.** `worker-release` refuses a worker that has not sent Orca's own `worker_done` (`dispatch_inactive`). A Plexus worker that reports only through Plexus can be ended only with `worker-stop`.
- **A3.** Every time a worker ends a turn without Orca's `worker_done`, Orca mails the coordinator a high-priority `escalation` "Worker stopped without reporting".
- **A4.** `send --to dispatch:<id>` to an exited (released) dispatch does **not** fail: it reopens the conversation as a new follow-up dispatch with a new dispatch id and task id (`delivery: "reopened"`, `followUpOf`).
- **A5.** Claude's auto-mode classifier refused a command that a mailed message asked the worker to run (`[Unsanctioned Communication]`), while it allowed the worker to send its own `worker_done` when mail asked it to.
- **A6.** A file added to the per-worktree `<git dir>/info/exclude` is not ignored; only the common `info/exclude` (`git rev-parse --git-path info/exclude`) is read.
- **A7.** `orca worktree create` places the worktree under Orca's own workspace folder (`~/orca/workspaces/<project>/<name>`) and names the branch `<user prefix>/<name>`; it has a `--branch <name>` flag.

## 3. Environment and method

- macOS 27.2.1 (26B131), Node v26.3.1, Orca 1.4.278, Claude Code 2.1.332, git 2.55.0.
- Spike worker: `build:SP-2#1`, an Orca structured (chat) worker in run `run_e2a50efbc49c`. `orca orchestration run-current --json` before and after: `{"ok":true,"result":{"runId":null}}` (unchanged).
- Scratch coordinator: a plain Orca terminal `term_f7fe7d14-…` (`orca terminal create --worktree current --title "SP-2 scratch coord"`), later a second, `term_b658e13a-…`. Scratch run `run_a94afc04140b` (objective `SP-2 scratch 20261129T0530Z`).
- All experiment commands were run through `spikes/SP-2/orca-clean.mjs`, which calls the Orca CLI with `execFile`, an argument array and every `ORCA_*` variable removed — the position the `host-orca` plugin is in when the Plexus server calls Orca. Usage: `node spikes/SP-2/orca-clean.mjs [--log <file>] -- <orca args…>`.
- Experiment worktrees: `orca worktree create --repo path:$HOME/hacks/plexus --name px-sp2-tmp-<n> --base-branch origin/main --no-parent --setup skip --json`, n = 1..3.
- In the commands below `$C` is `term_f7fe7d14-6b7e-40b1-a6b7-002d147a202d`, `$C2` is `term_b658e13a-50ff-4dab-a5db-2325c183ff60`, `$W<n>` is `/Users/stuart.parkinson/orca/workspaces/plexus/px-sp2-tmp-<n>`. Long JSON is trimmed with `…`.

## 4. Evidence

### 4.0 Calling Orca as the plugin would (A1)

From inside this agent session:

```
$ orca orchestration run-create --objective "SP-2 scratch …" --from $C --json
{"ok":false,"error":{"code":"consumer_fenced","message":"This command runs as agent session 5125046a-…, so --from term_f7fe7d14-… would act as a different caller. Drop --from: this session's orchestration commands already act as this session. No request was sent."}}
```

With every `ORCA_*` variable removed:

```
$ env -i HOME=$HOME PATH=$PATH orca orchestration run-current --json
{"ok":false,"error":{"code":"no_active_sender_terminal","message":"Could not determine the calling terminal for this orchestration command. Pass --from with your own terminal's handle — another pane's handle would act on its mailbox — or run the command inside a live Orca terminal with ORCA_TERMINAL_HANDLE set."}}
$ node spikes/SP-2/orca-clean.mjs -- orchestration run-create --objective "SP-2 scratch 20261129T0530Z" --from $C --json
{"ok":true,"result":{"runId":"run_a94afc04140b","objective":"SP-2 scratch 20261129T0530Z"}}
```

`--from` accepted all three handle forms from a clean environment: `term_<uuid>`, `structworker_<uuid>` (the receipt's `terminal`) and `orca_session_id:<uuid>`.

### 4.1 Wake (question 1)

Worker A:

```
$ node spikes/SP-2/orca-clean.mjs -- orchestration worker-start --spec-file spec-a.md --worktree path:$W1 --agent claude --model haiku --task-title "SP-2 exp A" --display-name "sp2-exp-a" --keep-open --run run_a94afc04140b --from $C --json
{"ok":true,"result":{"dispatchId":"ctx_6a3007ee7726","taskId":"task_ce321e390912","runId":"run_a94afc04140b","state":"ready","agent":"claude","model":"haiku","effort":"medium","mode":"structured","terminal":"structworker_924f45e1-757b-4d79-9236-35658369f536","workspace":"941e7e62-…::/Users/stuart.parkinson/orca/workspaces/plexus/px-sp2-tmp-1","keptOpen":true,"next":"Orca wakes you when workers report; end your turn when you're done."}}
```

Receipt at 05:23:55 (2 s after the call); the worker answered `ok` at 05:23:56 and went idle:

```
$ … worker-show --dispatch ctx_6a3007ee7726 --json
{"ok":true,"result":{"dispatchId":"ctx_6a3007ee7726","taskId":"task_ce321e390912","runId":"run_a94afc04140b","state":"ready","stage":"input_accepted","liveness":"live","activity":"idle","lastActivity":"just now","terminal":"structworker_924f45e1-…","terminalState":"retained","workspace":"…px-sp2-tmp-1","waitingOnHuman":"unknown"}}
```

Wake at 05:24:29:

```
$ … send --to dispatch:ctx_6a3007ee7726 --subject Plexus --body "PING 41" --run run_a94afc04140b --from $C --json
{"ok":true,"result":{"messageId":"msg_35edaff056c1"}}
```

`worker-show` polled every ~2 s: `+2s ready input_accepted live working`, `+5s … working`, `+7s … idle`. Transcript (`worker-read --json`):

```
05:24:29 user      "──── From: TERM_F7FE7D14-… (term_f7fe7d14-…) (status) ────\nSubject: Plexus\nPING 41\n[Reply: orca orchestration reply --id msg_35edaff056c1 --body \"...\"]\n────────…"
05:24:30 reasoning "I'm weighing a PING 41 message … I should reply with PONG-41 …"
05:24:34 assistant "PONG-41 sent to msg_35edaff056c1 (reply message ID msg_a084710dc9d8)."
```

The reply arrived in the coordinator's run mailbox as `{"id":"msg_a084710dc9d8","type":"status","subject":"Re: Plexus","body":"PONG-41"}`. `send` without `--type` sends `status`.

Mail the coordinator also received (A3), once after each turn the worker ended without `worker_done`:

```
{"id":"msg_rest_47e4…","type":"escalation","from":"structworker_924f45e1-…","subject":"Worker stopped without reporting","body":"Worker structworker_924f45e1-… ended its turn without sending worker_done for task \"SP-2 exp A\" (task_ce321e390912).\nThe Dispatch is still open. … If it is idle on purpose, leave it: its later idle turns are not reported until you write to it.\nLast output:\nok\n…","priority":"high","payload":{"taskId":"task_ce321e390912","dispatchId":"ctx_6a3007ee7726","handle":"structworker_924f45e1-…","stopReason":"finished"}}
```

Worker A received three such escalations: after its first turn and after each of the two turns that mail started.

### 4.2 `--spec-file` and `--model` (question 2)

- `--spec-file <absolute path>` was accepted in every start; the file's text is appended to Orca's worker preamble as the first user turn.
- `--model haiku` (worker A) and `--model claude-haiku-4-5` (worker B) both started; the receipt echoed `"model":"haiku"` / `"model":"claude-haiku-4-5"` and `worker-list` showed `"agent":"claude/<model>"`. An invalid model id was not tried.
- Refusal for an agent without model selection:

```
$ … worker-start --spec-file spec-a.md --worktree path:$W3 --agent copilot --model claude-sonnet-5.5 --task-title "SP-2 exp C" --display-name "sp2-exp-c" --run run_a94afc04140b --from $C --json
{"ok":false,"error":{"code":"invalid_argument","message":"Agent copilot does not support launch-time model selection. Omit --model to run the model from its own config. Orchestration mutation request ID: 9a12a77e-….","data":{"nextSteps":["Fix the command flags or RPC params exactly as described by the error message.","Do not retry the same command unchanged."],…}}}
exit 1
```

Receipt fields against host.md section 6 `ref`:

| Receipt field | Example | `ref` use |
|---|---|---|
| `dispatchId` | `ctx_6a3007ee7726` | `ref.id` (as specified) |
| `taskId` | `task_ce321e390912` | not in `ref`; `worker-list --full` `projection.parent` names the parent by **task id**, so the plugin needs it to find children (see 4.6) |
| `runId` | `run_a94afc04140b` | `ref.data.run` (as specified) |
| `terminal` | `structworker_924f45e1-…` | `ref.data.handle`; accepted by `--from` |
| `workspace` | `<repo id>::<absolute path>` | `ref.worktree` is the part after `::`; there is no separate path field |
| `model`, `effort` | `haiku`, `medium` | echo of the launch |
| `mode` | `structured` | the worker is a chat session, not a PTY terminal |
| `state` | `ready` | the first turn was accepted |
| `keptOpen` | `true` | present only with `--keep-open` |

### 4.3 `.claude/settings.local.json` (question 3)

Written into `$W2` before start:

```json
{"permissions": {
  "allow": ["Edit(//Users/stuart.parkinson/orca/workspaces/plexus/px-sp2-tmp-2/allowed-edit.txt)", "Bash(echo:*)"],
  "deny": ["Edit(//Users/stuart.parkinson/orca/workspaces/plexus/px-sp2-tmp-2/denied-edit.txt)", "Bash(touch:*)"],
  "ask": []}}
```

SHA-256 before start and after the worker finished: `d36c80fe77ff982ebcc7765ff96f2d83ddd43b0fddc0bbf7fdf0bb57a13e0d42` (unchanged). Started with `worker-start --spec-file spec-b.md --worktree path:$W2 --agent claude --model claude-haiku-4-5 …` → `ctx_4536ae76e61b`. The spec asked for: Write `denied-edit.txt`, Write `allowed-edit.txt`, `touch denied-bash.txt`, `echo hello`. The worker's answer:

```
1. refused — File is in a directory that is denied by your permission settings.
2. succeeded
3. refused — Permission to use Bash with command touch /Users/stuart.parkinson/orca/workspaces/plexus/px-sp2-tmp-2/denied-bash.txt has been denied.
4. succeeded
```

On disk afterwards: `allowed-edit.txt` existed; `denied-edit.txt` and `denied-bash.txt` did not.

The first transcript entry of every Claude worker on this machine was a system notice: `Claude's settings turn off Full access (permissions.disableBypassPermissionsMode), so Claude uses Approve for me instead.` The deny rules held in that mode.

A6: `git -C $W2 rev-parse --git-path info/exclude` printed `/Users/stuart.parkinson/hacks/plexus/.git/info/exclude` (the common folder). A probe file listed in `<repo>/.git/worktrees/px-sp2-tmp-2/info/exclude` still showed as `??` in `git status`, and `git check-ignore` exited 1. (`.claude/settings.local.json` itself was ignored here only by the user's global `~/.config/git/ignore`.)

### 4.4 `worker-list --json` (question 4)

Concise view, one row per state seen (`--run run_a94afc04140b`):

```
running (worker D, sleeping):   {"dispatchId":"ctx_b6a852b24637","state":"ready","outcome":"in_progress","liveness":"live","agent":"claude/haiku","terminalState":"active",…}
idle, kept open (worker A):     {"dispatchId":"ctx_6a3007ee7726","state":"ready","outcome":"in_progress","liveness":"live","agent":"claude/haiku","terminalState":"retained",…}
settled, before auto-release:   {"dispatchId":"ctx_4536ae76e61b","state":"succeeded","liveness":"live","terminalState":"reclaimable","autoReleaseAt":"2026-11-29T05:29:51Z",…}
settled and released:           {"dispatchId":"ctx_4536ae76e61b","state":"succeeded","liveness":"exited","terminalState":"released",…}
stopped, kept open:             {"dispatchId":"ctx_6a3007ee7726","state":"stopped","liveness":"exited","terminalState":"retained",…}
```

The concise rows for running and idle are identical apart from `terminalState`. `--full` shows the difference in `projection.stage.activity`:

```
running: "stage":{"worker":"ready","dispatch":"dispatched","detail":"input_accepted","activity":"working","backgroundWait":{"since":1795930339978,"commands":["Sleep 25 seconds in background"]}},"liveness":{"verdict":"live",…}
idle:    "stage":{"worker":"ready","dispatch":"dispatched","detail":"input_accepted","activity":"done"},"liveness":{"verdict":"live","source":"execution_host",…}
exited:  "stage":{"worker":"succeeded","dispatch":"completed","detail":"settled","activity":"unknown"},"liveness":{"verdict":"exited","source":"resource_release"}
stopped: "stage":{"worker":"stopped","dispatch":"failed","detail":"process_stopped","activity":"unknown"},"liveness":{"verdict":"exited","source":"worker_stop"}
```

`worker-show --json` (concise) carries `activity` directly: `working` or `idle`.

Mapping that matches what was observed:

| Orca | host `liveness` |
|---|---|
| `liveness: exited` | `exited` |
| `liveness: live`, `projection.stage.activity: working` | `running` |
| `liveness: live`, `projection.stage.activity` `done` or anything else | `idle` |

Scope: without `--run`, from a process with no binding, `worker-list` returned workers of every run (`"scope":{"source":"all"}`), newest first, at most 100 rows, with `page.nextCursor` for more. Automatic release came exactly 2 minutes after an accepted `worker_done` (`autoReleaseAt` 05:29:51Z for a `worker_done` at 05:27:51Z).

### 4.5 `run-use` (question 5)

```
$ … run-current --from $C2 --json
{"ok":true,"result":{"runId":null}}
$ … run-use --id run_a94afc04140b --from $C2 --json
{"ok":true,"result":{"runId":"run_a94afc04140b","objective":"SP-2 scratch 20261129T0530Z"}}
$ … run-current --from $C2 --json
{"ok":true,"result":{"runId":"run_a94afc04140b","objective":"SP-2 scratch 20261129T0530Z"}}
$ … run-current --from $C --json
{"ok":true,"result":{"runId":null}}
```

Then worker B, asked by mail from `$C2`, sent its `worker_done`. `check --peek --run run_a94afc04140b --terminal $C2` listed the whole run mailbox, including the messages sent to the old coordinator before the takeover, and `{"id":"msg_24c8488fdc87","type":"worker_done","subject":"B done","payload":{"taskId":"task_170f2ea63e86","dispatchId":"ctx_4536ae76e61b","outcome":"succeeded"}}`. The old coordinator was fenced:

```
$ … check --peek --run run_a94afc04140b --terminal $C --json
{"ok":false,"error":{"code":"consumer_fenced","message":"This caller is not bound to Run run_a94afc04140b, which is bound to term_b658e13a-…. Nothing changed."}}
```

`check` has no `--from`; it takes `--terminal <handle>` (`Unknown flag --from for command: orchestration check`).

A worker in the run trying to take it (worker N1, instructed in its spec file):

```
$ orca orchestration run-use --id run_a94afc04140b --json
{"ok":false,"error":{"code":"worker_cannot_coordinate_own_run","message":"You work Dispatch ctx_bfb6d8b8e305 in Run run_a94afc04140b, so you cannot coordinate that Run. Your mail arrives through plain `orchestration check` (no --run); report with `orchestration send`. No effects were applied.","data":{"effectsApplied":false,"dispatchId":"ctx_bfb6d8b8e305"}}}
```

When the same instruction came by mail to worker A instead, Claude's auto-mode classifier refused to run it (A5): `Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Unsanctioned Communication].` Worker B, asked by mail to send its `worker_done`, did so.

### 4.6 Nesting (question 6)

N1 was started by the scratch coordinator in `$W3`; its spec file told it to start N2 with `worker-start --spec-file … --worktree current --agent claude --model haiku …`, and N2's spec told it to start N3 the same way. Verbatim receipts the workers ran:

```
N1 → N2: {"ok":true,"result":{"dispatchId":"ctx_010b19b19e78","taskId":"task_540d7b6985ac","runId":"run_a94afc04140b","state":"ready","agent":"claude","model":"haiku","effort":"medium","mode":"structured","terminal":"structworker_03a90229-…","workspace":"…px-sp2-tmp-3",…}}
N2 → N3: {"ok":true,"result":{"dispatchId":"ctx_ae052828537b","taskId":"task_e6bc3835e0bd","runId":"run_a94afc04140b","state":"ready","agent":"claude","model":"haiku","effort":"medium","mode":"structured","terminal":"structworker_6f387a5d-…","workspace":"…px-sp2-tmp-3",…}}
```

`worker-show --full`:

```
ctx_bfb6d8b8e305 (N1) parent=null                           run=run_a94afc04140b role=worker
ctx_010b19b19e78 (N2) parent={"taskId":"task_276945b9b00c"} run=run_a94afc04140b role=worker
ctx_ae052828537b (N3) parent={"taskId":"task_540d7b6985ac"} run=run_a94afc04140b role=worker
```

N3's `worker_done` woke N2; N2's woke N1 as a new user turn (`──── From: STRUCTWORKER_03A90229-… (worker_done) ────\nSubject: N3 ok\n…`); only N1's `worker_done` reached the coordinator. Timeline: N1 started 05:28:54, N2's report reached N1 at 05:29:12, N1's `worker_done` at 05:29:29. Orca's worker preamble says "Do only this task, yourself: no subagents or helper workers unless the task asks", so a lane orchestrator's brief must say that it asks.

### 4.7 Ending workers (A2, A4)

```
$ … worker-release --dispatch ctx_6a3007ee7726 --json        # A: idle, never sent worker_done
{"ok":false,"error":{"code":"dispatch_inactive","message":"Dispatch ctx_6a3007ee7726 is ready; only a settled worker can release. Use worker-stop to cancel an active worker. …"}}
$ … worker-stop --dispatch ctx_6a3007ee7726 --json
{"ok":true,"result":{"dispatchId":"ctx_6a3007ee7726","state":"stopped","alreadySettled":false,"processAction":"closed_agent_terminal",…}}
$ … worker-show --dispatch ctx_6a3007ee7726 --json
{… "state":"stopped","stage":"process_stopped","liveness":"exited",…,"terminalState":"retained",…}
$ … worker-release --dispatch ctx_6a3007ee7726 --json        # needed because A was --keep-open
{"ok":true,"result":{"dispatchId":"ctx_6a3007ee7726","state":"released","processAction":"none","archive":"transcript [captured]"}}
```

A worker started without `--keep-open` (D) went straight to `terminalState: released` on `worker-stop` (a later `worker-release` answered `already_released`). `worker-stop` on a settled worker did nothing (`"alreadySettled":true,"processAction":"none"`); `worker-release` then closed it.

Send to a released dispatch and to an unknown one:

```
$ … send --to dispatch:ctx_4536ae76e61b --subject Plexus --body "ping released" --run run_a94afc04140b --from $C2 --json
{"ok":true,"result":{"delivery":"reopened","followUpOf":"ctx_4536ae76e61b","dispatchId":"ctx_fd02517306bb","taskId":"task_e1e9e6ad7e64","runId":"run_a94afc04140b","state":"ready","agent":"claude","terminal":"structworker_db3fbdf5-…","workspace":"…px-sp2-tmp-2",…}}
$ … send --to dispatch:ctx_doesnotexist --subject Plexus --body "ping" --run run_a94afc04140b --from $C2 --json
{"ok":false,"error":{"code":"dispatch_not_found","message":"Dispatch ctx_doesnotexist was not found. …"}}
```

The reopened dispatch resumed B's conversation in the same terminal handle, took the body as a new task, and sent a `worker_done`. The original dispatch stayed `exited`/`released`.

### 4.8 `orca worktree create` (A7)

`worktree create --repo path:$HOME/hacks/plexus --name px-sp2-tmp-1 --base-branch origin/main --no-parent --setup skip --json` returned `"path":"/Users/stuart.parkinson/orca/workspaces/plexus/px-sp2-tmp-1"` and `"branch":"refs/heads/stuart-parkinson_xero/px-sp2-tmp-1"`. `--branch <name>` ("Git branch name to use instead of the prefixed default") exists in `worktree create --help`; not tried. `worker-start` refuses creation flags (`--name`, `--repo`, `--base-branch`, `--display-name`, `--comment`, `--setup`) with `--worktree current` or an existing worktree, per its `--help`; `--display-name` was accepted with `--worktree path:<existing>` in every start here, so that line of the help is wrong for `--display-name` on 1.4.278.

## 5. Clean-up

| Removed | How |
|---|---|
| 7 experiment dispatches in `run_a94afc04140b`: `ctx_6a3007ee7726` (A), `ctx_4536ae76e61b` (B), `ctx_fd02517306bb` (B reopened), `ctx_bfb6d8b8e305` (N1), `ctx_010b19b19e78` (N2), `ctx_ae052828537b` (N3), `ctx_b6a852b24637` (D) | `worker-stop` / `worker-release` / automatic release; final `worker-list --run run_a94afc04140b`: all `liveness: exited`, `terminalState: released` |
| Worktrees `px-sp2-tmp-1`, `-2`, `-3` and branches `stuart-parkinson_xero/px-sp2-tmp-{1,2,3}` | untracked test files deleted, then `orca worktree rm --worktree path:<path> --delete-branch --json` → `{"removed":true}`; `git worktree list` and `git branch --list '*px-sp2*'` empty |
| Scratch coordinator terminals `term_f7fe7d14-…`, `term_b658e13a-…` | `orca terminal close --terminal <handle> --json` → `"ptyKilled":true` |
| Probe line in `<repo>/.git/worktrees/px-sp2-tmp-2/info/exclude` | folder deleted before the worktree was removed |

Not removable: the scratch run `run_a94afc04140b` stays in `run-list` (Orca has no run delete); it is bound to a closed terminal and has no live workers. The spike's own binding was `runId: null` before and after.

## 6. Effect on the plan and specs (Proposed SCRs)

### SCR-A: `host.md` section 6, environment of Orca calls (A1)

Problem: section 6 passes `--from <handle>` on every call. Orca refuses `--from` naming another session when the calling process is itself inside an Orca session (`consumer_fenced`), which is the case when the Plexus server was started from an Orca terminal.

Add after the capabilities paragraph:

> The plugin runs every `orca` command with `execFile`, an argument array, and the server's environment minus every variable whose name starts with `ORCA_`. Orca otherwise treats the call as coming from the session those variables name and refuses `--from` for any other session (`consumer_fenced`).

### SCR-B: `host.md` section 2.2 and section 6 "send", wrapping and reopening (question 1, A4)

Problem 1: section 2.2 requires the text to be delivered verbatim. Orca delivers the body verbatim inside its own header (`──── From: … (status) ────`, `Subject: …`, `[Reply: …]`).

Problem 2: `send` to an exited dispatch reopens the conversation as a new dispatch instead of failing, so the core's `ref.id` goes stale and a session the core recorded as `ended` or `lost` restarts.

Replace the "send" row with:

> | send | `orca orchestration worker-show --dispatch <ref.id> --json` first; if `liveness` is `exited`, return `not_found` and send nothing. Otherwise `orca orchestration send --to dispatch:<ref.id> --type status --subject Plexus --body <text> --run <ref.data.run>`, plus `--from <ref.data.from>` when the session has a parent; for a `whoami` ref of kind `chat`, `--to` names the chat session. Orca's `dispatch_not_found` maps to `not_found`. Orca adds a `From`/`Subject`/`Reply` header around `text`; the text itself is unchanged |

And add to section 2.2: "A host may wrap the text in its own header; the text itself must arrive unchanged."

### SCR-C: `host.md` section 6 "release" (A2, 4.7)

Problem: `worker-release` refuses a dispatch that has not settled (`dispatch_inactive`). A Plexus worker settles in Orca only if it sends Orca's `worker_done`. `worker-stop` stops the worker's helpers as well, and on a `--keep-open` worker leaves the terminal `retained` until `worker-release`.

Replace the "release" row with:

> | release | `worker-show --dispatch <ref.id> --json`. If `liveness` is `exited` and `terminalState` is `released`, return `{ok:true}`. If `state` is `succeeded`, `failed` or `stopped`: `worker-release --dispatch <ref.id>`. Otherwise: with `children: keep`, list the session's children (`worker-list --run <ref.data.run> --json --full`, rows whose `projection.parent.taskId` is this session's task id, `ref.data.task`); if any is `live`, use `worker-abandon` and return `refused` if Orca refuses it; else `worker-stop --dispatch <ref.id>` followed by `worker-release --dispatch <ref.id>`. With `children: stop`, `worker-stop` then `worker-release`. Orca's `dispatch_not_found` maps to `not_found` |

And add `task: <taskId from the receipt>` to the `ref.data` list (next SCR).

### SCR-D: `host.md` section 6 `ref` shape (4.2)

Replace the `ref` paragraph's first sentence with:

> `ref` from spawn: `{host: "orca", id: <receipt dispatchId>, name, worktree?: <receipt workspace after the first "::">, data: {run: <receipt runId>, task: <receipt taskId>, from: <parent's Orca handle>, handle: <receipt terminal>}}`.

### SCR-E: `host.md` section 6 "list" (4.4)

Problem: Orca 1.4.278 `liveness` is only `live` or `exited`; there is no `running`, `ready` or `idle`.

Replace the "list" row with:

> | list | `orca orchestration worker-list --json --full`, following `page.nextCursor` until it is null. Each row's `projection.liveness.verdict` `exited` → `exited`; `live` with `projection.stage.activity` `working` → `running`; any other `live` row → `idle` |

### SCR-F: `host.md` section 3.1 and section 6, Orca's own completion signal (A3)

Problem: `completion_push: true` says the host tells the coordinator "through the host's own mechanism (the host package's worker fragment tells the worker how)". On Orca, a worker that ends a turn without Orca's `worker_done` makes Orca mail the coordinator a high-priority escalation, "Worker stopped without reporting", after its first turn and after every turn a message starts.

Add to section 6:

> Worker fragment: after `plexus done`, the worker sends `orca orchestration send --type worker_done --outcome <succeeded|failed> --subject <job id> --body <one line>` exactly as Orca's preamble shows. A worker that ends a turn without it makes Orca mail its coordinator an `escalation` ("Worker stopped without reporting"); the coordinator treats those as noise while the Plexus session is `live`.

### SCR-G: `host.md` section 2.1 `folder_files`, git exclude path (A6)

Replace "each written path is added to `<git dir>/info/exclude`" with:

> each written path is added to the file `git rev-parse --git-path info/exclude` names (in a linked worktree this is the repository's common `info/exclude`; git does not read a per-worktree one)

### SCR-H: `host.md` section 6 "spawn, `new_worktree`" (A7)

Problem: `orca worktree create` chooses the path itself (Orca's workspace folder, not `root`) and names the branch `<user prefix>/<name>`.

Replace the row with:

> | spawn, `new_worktree` | `orca worktree create --name <name> --repo path:<repo> --base-branch <base> --branch <branch> --no-parent --setup skip --json`; the plugin refuses (`invalid`) if `result.worktree.path` is not under `root`, removing the worktree it made. Then write `folder_files` and continue as above with `--worktree path:<path>` |

The core's `root` for `host-orca` must therefore be Orca's workspace folder for the project (here `~/orca/workspaces/plexus`). `--branch` was not tried in this spike.

### SCR-I: `runtime.md` section 6 and `host.md` section 6, Claude's auto mode (A5)

Problem: on a machine whose Claude settings set `permissions.disableBypassPermissionsMode`, Orca runs Claude in "Approve for me" (auto) mode. Its classifier refused a shell command that arrived in an Orca message. Plexus wakes say "read your mailbox", after which the worker runs `plexus` commands; whether the `Bash(plexus:*)` allow rule exempts those from the classifier was not tested.

Proposed: no text change yet. Add an acceptance scenario to the `host-orca` item: a worker woken by `send` runs `plexus` under the generated settings without a classifier refusal. If it fails, the wake text must not contain instructions, and the worker fragment (first turn) must say what to do on a wake.

### SCR-J: `execution.md` section 1.3, nesting and `run-use`

1. Replace "Orca caps nesting. If a lane orchestrator's `worker-start` is refused, …" with: "Orca 1.4.278 allowed two levels below the coordinator (SP-2); children join the coordinator's Run, and a child's `worker_done` goes to the worker that started it. A lane orchestrator's brief must say it is asked to start workers, because Orca's preamble forbids helpers otherwise. If a lane orchestrator's `worker-start` is refused, …" (rest unchanged).
2. Add to the rules: "A worker cannot `run-use` its own Run (`worker_cannot_coordinate_own_run`). After `run-use`, the old coordinator's `check` is refused (`consumer_fenced`) and the whole Run mailbox, read and unread, belongs to the new one."
3. Add: "Instructions to a worker go in the brief file. Claude's auto mode may refuse a command that a mailed message asks for."

### Confirmed as written

- `worker-start --spec-file`, `--model` (Claude), `--task-title`, `--display-name`, `--keep-open`, `--worktree path:<path>`, `--from`, `--json`: accepted.
- `run-use --id <run> --from <handle>`: the flag names in host.md section 6 "takeover" are correct, and the mailbox moves.
- `whoami_env: [ORCA_AGENT_SESSION_ID, ORCA_TERMINAL_HANDLE]`: both are set in a structured worker's environment (`ORCA_TERMINAL_HANDLE=structworker_<uuid>`); `--from orca_session_id:<ORCA_AGENT_SESSION_ID>` and `--from structworker_<uuid>` are both accepted.
- `.claude/settings.local.json` as the folder file for `claude-code`: honoured, not overwritten by Orca.
