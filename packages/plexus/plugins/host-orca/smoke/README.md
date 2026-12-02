# host-orca live smoke test

`smoke.js` runs `host-orca` against the real Orca, the way the Plexus core would. It speaks the plugin protocol over stdio to two plugins: `runtime-claude-code` (`model`) and `host-orca` (`spawn`, `send`, `list`, `whoami`, `release`). It then:

1. spawns a worker as a child of the coordinator session you name, in a new worktree of a throwaway repository (or in its folder),
2. sends the worker a wake-up,
3. lists it and asks `whoami` who it is,
4. releases it with `children: keep`, which stops it and removes the worktree.

A person runs it before each release, on macOS and on one other platform, and pastes the output into the pull request (plan item HO-2). CI never runs it against real Orca. The tests in `packages/plexus/test/plugins/host-orca/smoke.test.js` run it against a fake `orca`.

## Cost

The worker is a real Claude Code agent that Orca starts: two short turns (the first prompt and the wake-up) on the cheap model tier (`haiku` unless you configure otherwise). Pass `--model <id>` if your login does not offer it.

The worker never sends `worker_done`, so Orca mails your coordinator session an `escalation` ("Worker stopped without reporting") for it. Ignore it; it is the smoke worker's.

## What it checks

| Step        | Checks                                                                                                                                                                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preflight` | `orca orchestration worker-list --json` answers (Orca is running); `--repo` is a git repository with a commit; the branch `px-smoke-<stamp>` does not exist yet                                                                               |
| `start`     | Both plugins answer `describe` and `init`                                                                                                                                                                                                     |
| `model`     | The runtime gives the cheap-tier model id                                                                                                                                                                                                     |
| `spawn`     | `spawn` returns a `ref` of host `orca` with `data.run`, `data.task`, `data.from` (your handle) and `data.handle`; for `new_worktree`, `ref.worktree` exists                                                                                   |
| `ready`     | `list` reports the worker `idle` (a worker may show `exited` for up to 10 s after it starts; that is waited out)                                                                                                                              |
| `send`      | `send` returns `{ok:true}`                                                                                                                                                                                                                    |
| `woke`      | After `send`, the wake-up turn ran: `list` shows the worker, or the follow-up dispatch Orca made for it (same terminal handle), `running` and then `idle`. Prints the follow-up dispatch id and what `list` returns for the original `ref.id` |
| `list`      | `list` reports the worker `running` or `idle`                                                                                                                                                                                                 |
| `whoami`    | `whoami` with the worker's terminal handle returns the same `ref.id` that `spawn` returned                                                                                                                                                    |
| `release`   | `release` with `children: keep` and `worktree: remove` returns `{ok:true}`, and the worktree folder is gone                                                                                                                                   |
| `released`  | `list` reports the worker `exited` (or no longer lists it), and git no longer lists the worktree                                                                                                                                              |

Other sessions' names and folders are printed as `<redacted>`.

## Safety

- The script never passes `--force`, never deletes a branch with `-D` and never uses `--delete-branch`. It acts only on the worker and the worktree it created, by their own ids and paths; it never stops, messages or changes any other Orca session or worktree.
- Whatever happens, the script then tries to release the worker through the plugin. If the plugin cannot do it, the script runs `orca orchestration worker-stop` and `worker-release` for that dispatch itself, then `orca worktree rm` (without `--force`, retried for up to 10 s because a stopped worker can still hold its folder on Windows) and `git branch -d` (which refuses an unmerged branch) for the branch it checked was new. Ctrl-C also runs this clean-up; press Ctrl-C a second time to quit at once.
- `orca` calls the script makes itself run without any `ORCA_` variable, as the plugin's do; Orca would otherwise refuse `--from`.
- With `--placement folder` the worker runs in `--repo` itself and no worktree or branch is made.

## Prerequisites

- Node 22.13 or later and git 2.40 or later.
- A checkout of this repository with `npm ci` run in it.
- Orca running, with the `orca` CLI on `PATH` (or give `--orca <path>`; on Windows `orca` may be an `.exe`, a `.cmd` or a shim, and a path with spaces is fine).
- Run the script inside an Orca terminal, so `ORCA_TERMINAL_HANDLE` is set: that Orca terminal handle (for example `term_…`) is the worker's parent. Or give another Orca terminal handle with `--parent-handle`. `host-orca` refuses a spawn with no parent, and a value that is not an Orca terminal handle is refused by Orca.
- Claude Code installed and logged in, so the worker can run its turns.
- A throwaway git repository with one commit that Claude Code and Orca can open:

  ```sh
  mkdir ~/px-smoke-repo
  git -C ~/px-smoke-repo init
  git -C ~/px-smoke-repo commit --allow-empty -m "smoke test base"
  ```

  On Windows (PowerShell): `mkdir $HOME\px-smoke-repo`, then the same two `git -C` commands with `$HOME\px-smoke-repo`.
- The repository registered in Orca as a project, before the run: `orca repo add --path ~/px-smoke-repo`. Without it, `spawn` fails with `orca worktree create: repo_not_found`. When you are done, remove the project again with `orca repo rm` (see `orca repo --help` for the selector); that does not delete the folder.

## Running it

From the root of this repository, in an Orca terminal:

```sh
node packages/plexus/plugins/host-orca/smoke/smoke.js --repo ~/px-smoke-repo
```

On Windows (PowerShell):

```powershell
node packages\plexus\plugins\host-orca\smoke\smoke.js --repo $HOME\px-smoke-repo --orca "C:\path\to\orca.cmd"
```

Options:

| Option                     | Default                  | Meaning                                                                           |
| -------------------------- | ------------------------ | --------------------------------------------------------------------------------- |
| `--repo <path>`            | required                 | The throwaway repository                                                          |
| `--parent-handle <handle>` | `ORCA_TERMINAL_HANDLE`   | The coordinator session the worker is a child of                                  |
| `--orca <path>`            | `orca`                   | The Orca CLI executable                                                           |
| `--placement <kind>`       | `new_worktree`           | `new_worktree` (a worktree of the repository) or `folder` (the repository itself) |
| `--model <id>`             | the runtime's cheap tier | Model id passed to `spawn`                                                        |
| `--base <ref>`             | the repository's `HEAD`  | Commit or branch a new worktree starts from                                       |
| `--timeout <s>`            | `180`                    | Seconds to wait for the worker in steps `ready` and `woke`                        |
| `-h`, `--help`             |                          | Prints the usage                                                                  |

Run it once with the default placement and once with `--placement folder`. Exit status: `0` when every step passed and nothing was left behind, `1` on a failed step or an incomplete clean-up, `2` on a usage error.

## Expected output (a PASS)

Each step prints its number and name, then each request it sends and the result, then `ok`. Paths are shortened here.

```text
Plexus host-orca live smoke test
[1/11] preflight
  platform: darwin 25.1.0, node v22.13.0
  parent: orca_session_id:4e2c…
  run: ["orca","orchestration","worker-list","--json"]
  result: exit 0
  ...
  ok
[4/11] spawn
  request: spawn {"session":"smoke-mx1l3yng","role":"worker","name":"px-smoke-mx1l3yng",...,"placement":{"kind":"new_worktree",...}}
  result: {"ok":true,"ref":{"host":"orca","id":"ctx_9f13…","name":"px-smoke-mx1l3yng","worktree":".../px-smoke-mx1l3yng","data":{"run":"run_…","task":"task_…","from":"orca_session_id:4e2c…","handle":"structworker_…"}}}
  ok
[5/11] ready
  request: list {} (repeatedly)
  waiting: running
  result: {"ok":true,"sessions":[{"ref":{...},"liveness":"idle"},{"ref":{"host":"orca","id":"ctx_…","name":"<redacted>"},"liveness":"idle"}]}
  ok
...
[10/11] release
  request: release {"ref":{...},"children":"keep","worktree":"remove"}
  result: {"ok":true}
  ok
[11/11] released
  ...
  ok
clean-up
  run: ["git","-C",".../px-smoke-repo","branch","-d","px-smoke-mx1l3yng"]
  result: exit 0, stdout "Deleted branch px-smoke-mx1l3yng (was 1a2b3c4)."
  plugins: stopped
  result: nothing left behind
PASS: 11 steps passed and everything was cleaned up
```

A failure prints `FAIL at <step>: <reason>`, then the last lines of each plugin's stderr, then the clean-up.

## Cleaning up

The script cleans up after itself. Each `left:` line in the clean-up names something it could not remove, with the command for it. To do it by hand, using the dispatch id from the `spawn` result and the worktree path from `ref.worktree`:

```sh
orca orchestration worker-stop --dispatch <id> --json
orca orchestration worker-release --dispatch <id> --json
orca worktree rm --worktree path:<worktree path> --json
git -C ~/px-smoke-repo branch -d px-smoke-<stamp>
```

Touch only that worker and that worktree. If `orca worktree rm` refuses because the worker changed files, look at the changes before you delete anything. When you no longer need it, delete the throwaway repository.
