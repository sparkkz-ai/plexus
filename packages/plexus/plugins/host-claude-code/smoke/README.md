# host-claude-code live smoke test

`smoke.js` runs `host-claude-code` against the real Claude Code, the way the Plexus core would. It speaks the plugin protocol over stdio to two plugins: `runtime-claude-code` (`model`, `launch`) and `host-claude-code` (`spawn`, `send`, `list`, `release`). It then:

1. spawns a worker in a new worktree of a repository you give it,
2. sends the worker a wake-up,
3. lists it,
4. releases it, which stops it and removes the worktree.

A person runs it before each release, on macOS and on one other platform, and pastes the output into the pull request (plan item HC-2). CI never runs it against real Claude Code. The tests in `packages/plexus/test/plugins/host-claude-code/smoke.test.js` run it against a fake `claude`.

It costs two short turns on the cheap model tier (`haiku` unless you configure otherwise).

A corporate login may not offer the cheap tier (`haiku`): the session then sits at "Not logged in" and step `ready` fails. Pass `--model sonnet` instead.

## What it checks

| Step          | Checks                                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preflight`   | `claude --version` runs; `--repo` is a git repository with a commit; the branch `px-smoke-<stamp>` does not exist yet                                 |
| `start`       | Both plugins answer `describe` and `init`                                                                                                             |
| `launch`      | The runtime gives the cheap-tier model id and the `claude --bg …` argv                                                                                |
| `spawn`       | `spawn` with a `new_worktree` placement returns a ref whose `worktree` exists                                                                         |
| `ready`       | `list` reports the session `idle` after its first turn; `claude agents --json` does not show it `blocked` (not logged in)                             |
| `send`        | `send` returns `{ok:true}` and how long it took. This confirms that `writeSocket` resolves when Claude Code closes the socket (review:HC-1b#1 note 4) |
| `woke`        | The session's record goes busy and back to idle after the wake-up. Prints the last lines of `claude logs <id>`                                        |
| `list`        | `list` reports the session `running` or `idle`                                                                                                        |
| `release`     | `release` with `children: keep` and `worktree: remove` returns `{ok:true}`, and the worktree folder is gone                                           |
| `released`    | `list` reports the session `exited`. Prints its `claude agents --all --json` entry                                                                    |
| `interactive` | Assumption A3 (review:HC-1a#1): every session you opened yourself and still have open appears in `list` as live. Skipped when none is open            |

The output also gives what the HC-1 reviews asked HC-2 to record:

- the real `backgrounded` id (`ref.id` in the `spawn` result), to replace the invented H11 id `9e1d4c07`;
- the `claude agents --json` entry of an interactive session (step `interactive`), to replace the invented interactive entry in `test/fixtures/host-claude-code/exec.json`;
- on Windows, that `git worktree add` and `git worktree remove` accept the native paths the plugin passes (steps `spawn` and `release`).

Other sessions' names and folders are printed as `<redacted>`.

## Safety

- The script never runs `claude rm` and never passes `--force`. It stops only the session it started, by its own id, and never stops, messages or changes any other session.
- The worktree goes in `.px-smoke-worktrees` inside `--repo`, so it inherits the repository's trust; a worktree in the temporary folder would wait at the trust prompt. The script removes that folder when it is empty. The branch `px-smoke-<stamp>` is new. The script deletes the branch with `git branch -d` only, which refuses a branch with unmerged commits.
- Whatever happens, the script then tries to release the session through the plugin. If the plugin cannot do it, the script runs `claude stop <id>` and `git worktree remove <path>` (without `--force`) itself. Ctrl-C also runs this clean-up; press Ctrl-C a second time to quit at once.

## Prerequisites

- Node 22.13 or later and git 2.40 or later.
- A checkout of this repository with `npm ci` run in it.
- Claude Code installed and logged in (`/login`). If you use `ANTHROPIC_API_KEY` instead, approve it in `/config` ("Use custom API key"); otherwise background sessions sit at "Not logged in" and step `ready` fails (spikes/SP-3/FINDINGS.md section 5).
- A stored Claude Code login (`/login`), not an environment variable. Plexus never gives a plugin a variable whose name starts with `CLAUDE`, and a session it starts gets only `HOME`, `PATH`, `LANG` and `TMPDIR`. If your shell has `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` and no stored login, the spawned session sits at "Not logged in" (state `blocked`) and step `ready` fails. Check with `claude auth status` after `env -u CLAUDE_CODE_OAUTH_TOKEN`.
- Claude Code's background service already running, started from your normal shell. A service started for the first time by the script (with its small environment) did not see the stored login on macOS and the session was `blocked`. Run `claude --bg --name warm "hi"` in the throwaway repository from your normal shell, check `claude daemon status`, then run the script, then `claude stop <id>`.
- A throwaway git repository with one commit that Claude Code trusts. Worktrees of a trusted repository inherit its trust.
- To check A3, a Claude Code session you opened yourself (`claude` in any folder), left open in another terminal while the script runs.
- `CLAUDE_CONFIG_DIR` unset. Plugins never receive it (SCR-036), so with it set the script and the plugin look in `~/.claude` while your sessions are elsewhere.

### macOS (and Linux)

Make the throwaway repository under your home folder, not under `/tmp` or `$TMPDIR`. On macOS those are symbolic links, and Claude Code records trust under the real path.

```sh
mkdir ~/px-smoke-repo
cd ~/px-smoke-repo
git init
git commit --allow-empty -m "smoke test base"
claude
```

Accept the trust prompt, then leave Claude Code with `/exit`.

### Windows (PowerShell)

```powershell
mkdir $HOME\px-smoke-repo
cd $HOME\px-smoke-repo
git init
git commit --allow-empty -m "smoke test base"
claude
```

Accept the trust prompt, then leave Claude Code with `/exit`. Find the `claude` executable with `Get-Command claude`. The native installer puts `claude.exe` in `$HOME\.local\bin`, and `claude` works as is. An npm install has only `claude.cmd`, so give its full path with `--claude`.

## Running it

From the root of this repository:

```sh
node packages/plexus/plugins/host-claude-code/smoke/smoke.js --repo ~/px-smoke-repo
```

On Windows:

```powershell
node packages\plexus\plugins\host-claude-code\smoke\smoke.js --repo $HOME\px-smoke-repo --claude "$env:APPDATA\npm\claude.cmd"
```

Options:

| Option            | Default                  | Meaning                                                     |
| ----------------- | ------------------------ | ----------------------------------------------------------- |
| `--repo <path>`   | required                 | The throwaway repository                                    |
| `--claude <path>` | `claude`                 | The Claude Code executable                                  |
| `--model <id>`    | the runtime's cheap tier | Model id passed to `launch`                                 |
| `--base <ref>`    | the repository's `HEAD`  | Commit or branch the worktree starts from                   |
| `--timeout <s>`   | `180`                    | Seconds to wait for the session in steps `ready` and `woke` |
| `-h`, `--help`    |                          | Prints the usage                                            |

Exit status: `0` when every step passed and nothing was left behind, `1` on a failed step or an incomplete clean-up, `2` on a usage error.

## Expected output

Each step prints its number and name, then each request it sends and the result, then `ok`. Paths are shortened here.

```text
Plexus host-claude-code live smoke test
[1/11] preflight
  platform: darwin 25.1.0, node v22.13.0
  run: ["claude","--version"]
  result: exit 0, stdout "2.1.332 (Claude Code)"
  ...
  ok
[4/11] spawn
  request: spawn {"session":"smoke-mx1l3yng","role":"worker","name":"px-smoke-mx1l3yng",...,"placement":{"kind":"new_worktree",...}}
  result: {"ok":true,"ref":{"host":"claude-code","id":"30754a55","name":"px-smoke-mx1l3yng","worktree":".../px-smoke-mx1l3yng","data":{"repo":"..."}}}
  ok
...
[6/11] send
  record before: {"status":"idle","statusUpdatedAt":1795931210000}
  request: send {"ref":{...},"text":"Plexus smoke test wake-up: reply with the single word awake and do nothing else."}
  result: {"ok":true}
  took: 12 ms
  ok
...
[11/11] interactive
  claude agents --json entries not in the background: [{"pid":3412,"id":"…","cwd":"<redacted>","kind":"interactive",...}]
  request: list {}
  result: {...}
  pid 3412: idle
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

The script cleans up after itself. Each `left:` line in the clean-up names something it could not remove. To remove those by hand:

```sh
claude agents --json
claude stop <id>
git -C ~/px-smoke-repo worktree list
git -C ~/px-smoke-repo worktree remove <worktree path>
git -C ~/px-smoke-repo branch -d px-smoke-<stamp>
```

Use the `<id>` from the `spawn` result, and stop only that session. If `git worktree remove` refuses because the worker changed files, look at the changes before you delete anything.

When you no longer need it, delete the throwaway repository.
