# SP-3 Findings: Claude Code CLI Background Sessions, Permissions, and Skill Marketplace

## 1. Question

> On Claude Code: does `claude --bg --name` print a background session id; can a process write to a session's input socket named in `~/.claude/sessions/*.json`; what does `claude agents --json` return; does `claude stop` leave the worktree; are `Edit`, `Write` and `Read` deny rules with `//` absolute paths and `Bash(<prefix>:*)` rules enforced when given in a settings file at launch; does a local marketplace plugin install skills without a prompt?

*(Source: `spec/plan/items.md` line 21, verbatim)*

---

## 2. Executive Summary & Direct Answers

All six sub-questions were verified live and deterministically against **Claude Code `2.1.312`** on Windows (`win32` `10.0.26300`, Node `v22.23.5`) using isolated `CLAUDE_CONFIG_DIR` sandboxes and a local `127.0.0.1` mock Anthropic Messages SSE server, plus cross-checked against the embedded cross-platform JS modules in `@anthropic-ai/claude-code@2.1.312`.

| # | Sub-question | Direct Answer |
|---|---|---|
| **1** | **Does `claude --bg --name` print a background session id?** | **Yes — with a critical CLI flag correction vs `runtime.md` §6.** `claude --bg --name <name> --model <model> -- <prompt>` exits `0` immediately and prints `backgrounded · <jobId> · <name>` on line 1 (where `<jobId>` is an 8-hex-char short id, e.g. `5092f015`, equal to the prefix of the session UUID). **However, `--bg` and `-p` (`--print`) conflict (`exit 1`)**: `runtime.md` §6's `-p <prompt>` must be replaced with positional `-- <prompt>` (or `stdin` with no `-p` when `prompt.length > 8000`, verified live at `20,000` chars). |
| **2** | **Can a process write to a session's input socket named in `~/.claude/sessions/*.json`?** | **Yes.** Every session writes `<configDir>/sessions/<pid>.json` containing `"messagingSocketPath"` (`\\.\pipe\LOCAL\cc-msg-<32hex>` on Windows; `/tmp/cc-socks/<pid>.sock` on macOS, observed in section 7; Linux not yet run) plus a companion `0600` auth key file `sessions/<pid>.<sha256>.key` holding `"peerToken"`. Connecting with `node:net.connect(messagingSocketPath)` and writing `{"type":"auth","token":"<peerToken>"}\n{"type":"user","message":{"role":"user","content":"<text>"}}\n` **immediately wakes an `idle` session into a new turn** and **queues for the next turn when `busy`** (even under `--permission-mode manual`). Note: `sessions/<pid>.json` stores the 8-hex id in `"jobId"` and the full UUID in `"sessionId"`, so `send` must match `rec.jobId === ref.id \|\| rec.sessionId === ref.id`. |
| **3** | **What does `claude agents --json` return?** | Returns a JSON array (`[]` when empty) of active sessions: `[{ pid, id, cwd, kind: "background", startedAt, sessionId, name, status: "busy" \| "idle", state: "working" }]`. Stopped/completed sessions are omitted from `claude agents --json` (and `sessions/<pid>.json` is deleted on clean stop), whereas **`claude agents --all --json`** includes stopped/completed sessions with `state: "stopped" \| "done" \| "failed"` (no `pid`/`status`). Mapping: `status === "busy"` → `"running"`, `status === "idle"` → `"idle"`, `state` in `stopped`/`done`/`failed` (or dead `pid`) → `"exited"`. |
| **4** | **Does `claude stop` leave the worktree?** | **Yes.** `claude stop <jobId>` exits `0` (`stopped <jobId>`) and leaves external git worktrees (`git worktree add -b <branch> <root>/<name> <base>`, as well as `-w` worktrees) completely intact on disk and unlocked, so `git -C <repo> worktree remove <ref.worktree>` (without `--force`) succeeds cleanly. `claude stop` is idempotent on already-stopped `<jobId>` (`exit 0`), exits `1` on unknown ids (`not_found`), and **rejects full UUIDs** (`exit 1` — must pass the 8-hex `<jobId>`). |
| **5** | **Are `Edit`, `Write` and `Read` deny rules with `//` absolute paths and `Bash(<prefix>:*)` rules enforced when given in `--settings` at launch?** | **Yes — with TWO critical spec defects in `runtime.md` §6 that require an SCR before `RC-1`:**<br>1. **`Write(<path>)` is NEVER matched by Claude Code!** Only `Edit(<path>)` is checked for all file-writing tools (`Edit`, `Write`, `NotebookEdit`). A `Write(...)` deny rule alone lets `Write` create the file on disk and prints a warning to `stderr` on every run.<br>2. **Windows `//` path syntax:** Claude Code slices one `/` off `//...` (`e.slice(1)`). Naive `//C:/Users/...` becomes `/C:/Users/...` and **fails to match both `allow` and `deny` on Windows** (and naive `"//" + "/Users/..."` produces `///Users/...` on POSIX). Correct cross-platform root-anchored syntax is **`//Users/...` on POSIX** and **`//c/Users/...` (MSYS lowercase drive without colon) on Windows**.<br>3. **`Bash(<prefix>:*)`** is enforced for both bare commands (`git push`, `plexus init`) and arguments (`git push origin main`, `plexus init --yes`), with `deny` winning over `allow` (`Bash(plexus:*)`). |
| **6** | **Does a local marketplace plugin install skills without a prompt?** | **Yes.** With `stdin` closed (`stdio: ['ignore', 'pipe', 'pipe']`), `claude plugin marketplace add <dir>` and `claude plugin install plexus@plexus-local` exit `0` with **zero interactive prompts**, accept 12-hex SHA-256 `version` strings (e.g. `"a1b2c3d4e5f6"`), expose skills under **`plexus:<name>`** (`namespace: "plexus:"`), expose `.mcp.json` tools as **`mcp__plugin_plexus_plexus__<tool>`** (inheriting `PLEXUS_TOKEN` from the session environment and allowed by `"mcp__plugin_plexus_plexus"`), update cleanly via `claude plugin marketplace update plexus-local` + `claude plugin update plexus@plexus-local`, and remove cleanly via `uninstall` + `marketplace remove`. |

---

## 3. Environment & Reproducible Scripts

### Test Environment
- **OS:** Windows 11 / Windows Server (`win32` `10.0.26300`, x64)
- **Node.js:** `v22.23.5`
- **Claude Code CLI:** `2.1.312 (Claude Code)` (`%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe`)
- **Isolation:** Every experiment and test creates a fresh temporary `HOME` + `CLAUDE_CONFIG_DIR` (`fs.mkdtempSync(path.join(os.tmpdir(), 'px-sp3-'))`), routes all LLM traffic to an in-process `127.0.0.1` mock SSE server (`ANTHROPIC_BASE_URL`), never touches the user's `~/.claude` or `~/.claude.json`, and terminates its isolated background daemon/workers before deleting the temp directory.

### Reproducible Scripts under `spikes/SP-3/`
- `spikes/SP-3/claude-harness.mjs` — Cross-platform binary resolver (`claude.exe` on `win32`, `claude` on POSIX), isolated `CLAUDE_CONFIG_DIR` sandbox & daemon teardown, local `127.0.0.1` mock Anthropic Messages API SSE server, socket wake helper, and pure functions (`parseBgSpawnOutput`, `canonicalizeMessagingSocketPath`, `derivePeerKeyFilename`, `toClaudeRulePath`, `findSessionRecordByRefId`, `mapAgentEntryLiveness`).
- `spikes/SP-3/probe-bg-and-sessions.mjs` — Live empirical probe for Sub-questions 1, 2, 3, and 4.
- `spikes/SP-3/probe-permissions-and-skills.mjs` — Live empirical probe for Sub-questions 5 and 6.
- `spikes/SP-3/sp3.test.mjs` — Automated `node:test` suite covering unit vectors and both live probes.

---

## 4. Detailed Empirical Evidence

### 4.1 CLI Surface (`--help` Verbatim Excerpts, Claude Code `2.1.312`)

#### `claude --help` (relevant flags & commands)
```text
  --bg, --background                    Start the session in the background and
                                        return immediately. Prints the id that
                                        `claude attach`, `logs`, `stop` and `rm`
                                        take; `claude agents` lists them.
  -n, --name <name>                     Set a display name for this session
  --permission-mode <mode>              Permission mode to use for the session
                                        (choices: "acceptEdits", "auto",
                                        "bypassPermissions", "manual",
                                        "dontAsk", "plan")
  --permission-prompts <target>         Who answers permission prompts with
                                        --print: "host" (the SDK host or
                                        --permission-prompt-tool) or "none"
                                        (nobody: anything that would prompt is
                                        denied automatically; the permission
                                        mode still decides everything else)
  -p, --print                           Print response and exit (useful for
                                        pipes).
  --settings <file-or-json>             Path to a settings JSON file or a JSON
                                        string to load additional settings from
  --strict-mcp-config                   Only use MCP servers from --mcp-config,
                                        ignoring all other MCP configurations
  -w, --worktree [name]                 Create a new git worktree for this
                                        session (optionally specify a name)

Commands:
  agents [options]                      Manage background agents
  attach <id|name>                      Open a background session in this terminal
  logs <id|name>                        Print a background session's recent terminal output
  mcp                                   Configure and manage MCP servers
  plugin|plugins                        Manage Claude Code plugins
  rm <id>                               Delete a background session, and its worktree when that is safe.
  stop|kill <id>                        Stop a background session. Its conversation is kept
```

#### `claude agents --help` & `claude stop --help`
```text
Usage: claude agents [options]

Options:
  --all                                 With --json: also include completed
                                        background sessions
  --cwd <path>                          Show only background sessions started
                                        under <path>
  --json                                Print active sessions (interactive and
                                        background) as a JSON array and exit
                                        (for scripting; does not require a TTY)

Usage: claude stop <id>

  Stop a background session. Its conversation is kept; resume it later with `claude attach <id>`.
```

---

### 4.2 Sub-questions 1–4: Background Spawn, Socket IPC, `agents --json`, and `stop`

Command:
```sh
node spikes/SP-3/probe-bg-and-sessions.mjs
```

Verbatim output on Windows (`win32`, Node `v22.23.5`, Claude Code `2.1.312`):
```json
{
  "skipped": false,
  "platform": "win32",
  "nodeVersion": "v22.23.5",
  "cliVersion": "2.1.312 (Claude Code)",
  "binPath": "C:\\Users\\stuar\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
  "bgWithPrintConflict": {
    "exitCode": 1,
    "stderr": "--bg and --print conflict: --print never starts the interactive session that `claude agents` attaches to, so the job would be unattachable. The prompt is the positional — drop --print: `claude --bg '<task>'`."
  },
  "bgStdin20k": {
    "exitCode": 0,
    "jobId": "50ff781f",
    "deliveredFull20k": true
  },
  "worktreeSpawn": {
    "exitCode": 0,
    "jobId": "5092f015",
    "rawStdout": "backgrounded · 5092f015 · job1-r1\n  claude agents             list sessions\n  claude attach 5092f015    open in this terminal\n  claude logs 5092f015      show recent output\n  claude stop 5092f015      stop this session"
  },
  "agentsJsonStates": {
    "whileRunningStatus": "busy",
    "whileIdleStatus": "idle",
    "runningSample": {
      "pid": 26316,
      "id": "5092f015",
      "cwd": "C:\\Users\\stuar\\AppData\\Local\\Temp\\px-sp3-bg-CKmO1e\\worktrees\\job1-r1",
      "kind": "background",
      "startedAt": 1795921813574,
      "sessionId": "5092f015-5951-448b-9944-85031f5cb38a",
      "name": "job1-r1",
      "status": "busy",
      "state": "working"
    },
    "idleSample": {
      "pid": 26316,
      "id": "5092f015",
      "cwd": "C:\\Users\\stuar\\AppData\\Local\\Temp\\px-sp3-bg-CKmO1e\\worktrees\\job1-r1",
      "kind": "background",
      "startedAt": 1795921813574,
      "sessionId": "5092f015-5951-448b-9944-85031f5cb38a",
      "name": "job1-r1",
      "status": "idle",
      "state": "working"
    }
  },
  "socketWakeIdle": {
    "wokeAndRanNextTurn": true,
    "socketKind": "named-pipe",
    "socketPattern": "\\\\.\\pipe\\LOCAL\\cc-msg-<32hex>",
    "keyFilename": "26316.ceae4190455049c8c988019f63216b24e24a4fd25d7c4df2ba00f8c11dd236e6.key"
  },
  "socketQueueWhileBusyManual": {
    "queuedAndRanNextTurn": true
  },
  "stopBehavior": {
    "fullUuidStopExitCode": 1,
    "fullUuidStopStderr": "No job matching '5092f015-5951-448b-9944-85031f5cb38a'. Run 'claude agents' to list running sessions.",
    "shortIdStopExitCode": 0,
    "shortIdStopStdout": "stopped 5092f015",
    "repeatStopExitCode": 0,
    "unknownIdStopExitCode": 1,
    "unknownIdStopStderr": "No job matching 'deadbeef'. Run 'claude agents' to list running sessions.",
    "activeAgentsAfterStopCount": 0,
    "allAgentsAfterStopState": "stopped",
    "worktreeLeftIntact": true,
    "gitWorktreeRemoveWithoutForceOk": true
  },
  "cleanupVerified": true
}
```

#### Recorded `~/.claude/sessions/<pid>.json` and `<pid>.<sha256>.key` Layout
```json
// sessions/24628.json
{
  "pid": 24628,
  "sessionId": "b1be932e-cc04-4612-b4cd-b0a9bbf5d4c2",
  "cwd": "C:\\Users\\stuar\\AppData\\Local\\Temp\\px-sp3-sock-zFo3SU\\workdir",
  "startedAt": 1795920485891,
  "procStart": "134403940853876538",
  "version": "2.1.312",
  "peerProtocol": 1,
  "peerFeatures": ["notify_idle", "artifact_yield"],
  "kind": "bg",
  "entrypoint": "cli",
  "pidDomain": "win32:sparkkz",
  "messagingSocketPath": "\\\\.\\pipe\\LOCAL\\cc-msg-09014bd0c0285db8ad026e1d3ec5d471",
  "name": "sock-worker",
  "nameSince": 1795920485905,
  "jobId": "b1be932e",
  "status": "idle",
  "updatedAt": 1795920486059,
  "statusUpdatedAt": 1795920486059,
  "nameSource": "peer"
}

// sessions/24628.12c8172890fd62aeb85b8a357ab660997a7e51deb8542a8f249fbf52962f963e.key
{
  "peerToken": "3c9a891a17ff8d8ee303696ce1e41c5f",
  "procStartFt": "134403940853876538",
  "pidDomain": "win32:sparkkz"
}
```

Key architectural takeaways for `HC-1a`, `HC-1b`, and `RC-1`:
1. **Windows `claude.exe` resolution without shell (`runtime.md` §3):** On Windows, `%APPDATA%\npm\claude.cmd` wraps `%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe` (and native installer uses `%USERPROFILE%\.local\bin\claude.exe`). Because `runtime.md` §3 forbids shells (`argv[0]` is an executable), `runtime-claude-code` on `win32` should resolve the underlying `claude.exe` path when `claude_bin` defaults to `"claude"`.
2. **Workspace trust inheritance on `new_worktree`:** `claude --bg` requires the target repository to have `hasTrustDialogAccepted: true` in `~/.claude.json` (otherwise exiting `1` with `Workspace not trusted...`). External git worktrees created via `git -C <repo> worktree add -b <branch> <root>/<name> <base>` **automatically inherit trust** from `<repo>`.
3. **Cross-platform socket IPC (`uds-messaging`):**
   - **Windows:** `messagingSocketPath` is a Win32 local named pipe `\\.\pipe\LOCAL\cc-msg-<32hex>`. Auth line `{"type":"auth","token":"<peerToken>"}\n` is **mandatory** on Windows (`authRequired = true`).
   - **macOS / Linux:** `messagingSocketPath` is a Unix domain socket. Observed on macOS (section 7): `/tmp/cc-socks/<pid>.sock` in a `0700` directory, shared by every config folder of the user; the earlier prediction `/tmp/cc-socks-<uid>/<pid>.sock` was wrong. Linux has not been run. Sending `{"type":"auth","token":"<peerToken>"}\n` followed by `{"type":"user","message":{"role":"user","content":text}}\n` works identically on **all three platforms** via `node:net.connect(messagingSocketPath)`.
   - First-line deadline on the socket is `30,000 ms`; connect only when the payload is ready, write both newline-terminated JSON frames together, and call `socket.end()`.

---

### 4.3 Sub-questions 5 & 6: Permission Rules (`--settings` & `.claude/settings.local.json`) and Local Skill Marketplace

Command:
```sh
node spikes/SP-3/probe-permissions-and-skills.mjs
```

Verbatim output on Windows (`win32`, Node `v22.23.5`, Claude Code `2.1.312`):
```json
{
  "skipped": false,
  "platform": "win32",
  "nodeVersion": "v22.23.5",
  "cliVersion": "2.1.312 (Claude Code)",
  "writeRuleAloneBug": {
    "emittedWarningOnStderr": true,
    "warningStderrExcerpt": "Permission deny rule (..\\settings-1795921810334-d8e9e83d72458.json): Write(//c/Users/stuar/AppData/Local/Temp/px-sp3-perm-RUZTsP/work/write-rule-only.txt) is not matched by file permission checks — only Edit(path) rules are. Use Edit(//c/Users/stuar/AppData/Local/Temp/px-sp3-perm-RUZTsP/work/write-rule-only.txt) instead (Edit rules cover all file-editing tools).",
    "fileWasWrittenDespiteDenyWriteRule": true
  },
  "pathRulesEnforced": {
    "zeroStderrWarningsWhenUsingEditOnly": true,
    "readDeniedTokenBlocked": true,
    "readAllowedJobSucceeded": true,
    "editDeniedJobBlocked": true,
    "writeDeniedConfigBlockedByEditRule": true,
    "writeAllowedNotesSucceededByEditRule": true
  },
  "bashPrefixRules": {
    "echoAllowedOk": true,
    "gitPushBareDenied": true,
    "gitPushArgsDenied": true,
    "plexusInitBareDeniedOverAllow": true,
    "plexusInitArgsDeniedOverAllow": true,
    "cmdkeyDenied": true,
    "editGlobstarDeniedWriteInCwd": true
  },
  "marketplaceSkills": {
    "installedWithoutPrompt": true,
    "addMarketplaceStdout": "Adding marketplace…✔ Successfully added marketplace: plexus-local (declared in user settings)",
    "installPluginStdout": "Installing plugin \"plexus@plexus-local\"...✔ Successfully installed plugin: plexus@plexus-local (scope: user)",
    "initialSkills": [
      "plexus:review-pr",
      "plexus:triage"
    ],
    "pluginMcpCallAllowedAndInheritedToken": true,
    "updateMarketplaceExitCode": 0,
    "updatePluginExitCode": 0,
    "updatedSkillsAfterRemoval": [
      "plexus:dispatch",
      "plexus:triage"
    ],
    "uninstalledCleanly": true,
    "repeatUninstallExitCodeWhenAbsent": 1
  },
  "cleanupVerified": true
}
```

#### Windows Root-Anchored Path Spelling Matrix (Live `Read` / `Edit` / `Write` Verification)

In Claude Code `2.1.312`'s path rule resolver (`e.startsWith("//") ? e.slice(1) : ...`):

| Rule Spelling on Windows | `Read(token)` Denied? | `Read(job.md)` Allowed? | `Edit(job.md)` Denied? | `Write(config)` Denied? | `Write(notes)` Allowed? | Verdict |
|---|---|---|---|---|---|---|
| `//C:/Users/...` *(naive `"//" + path`)* | **No** *(fell through to unapproved)* | **No** | — | **No** *(fell through)* | **No** | **BROKEN** (`e.slice(1)` → invalid `/C:/...`) |
| `/C:/Users/...` | **No** | **No** | — | **No** | **No** | **BROKEN** (joined relative to settings dir) |
| **`//c/Users/...`** *(MSYS `//<drive>/...`)* | **Yes** (`denied by settings`) | **Yes** | **Yes** (`denied by settings`) | **Yes** (`denied by settings`) | **Yes** | **WORKS** (preserves `//` root syntax) |
| **`C:/Users/...`** *(bare drive + `/`)* | **Yes** (`denied by settings`) | **Yes** | **Yes** (`denied by settings`) | **Yes** (`denied by settings`) | **Yes** | **WORKS** |

On **POSIX** (`/Users/alice/data`): prepending a single `/` forms **`//Users/alice/data/...`** (`e.slice(1)` → `/Users/alice/data/...`). Never concatenate `"//" + "/Users/..."` (`///Users/...`).

---

## 5. Effect on the Plan and Specs (Proposed SCRs)

No plan item splitting or reordering is needed, **but three spec discrepancies in `spec/plugin/runtime.md` §6 and `spec/plugin/host.md` §7 should be resolved via SCRs before `RC-1`, `RC-2`, `HC-1a`, and `HC-1b` briefs are dispatched:**

### Proposed SCR-1 (Class B — Blocks `RC-1`, `HC-1a`, `HC-2`): Drop `-p` from `claude --bg` launch argv
- **Files & sections:**
  - `spec/plugin/runtime.md` section 6 (`launch`, lines 108–113)
  - `spec/plugin/examples/runtime-claude-code/src/index.js` (lines 14–18)
- **Problem:** `runtime.md` §6 specifies `claude --bg --name <name> --model <model> <permission_argv…> -p <prompt>` for `interactive: true`, and *"With a long prompt, `-p` is given without a value and the prompt goes on stdin."* In Claude Code `2.1.312`, `--bg` and `-p` (`--print`) are mutually exclusive and fail immediately with exit code `1`:
  `--bg and --print conflict: --print never starts the interactive session that 'claude agents' attaches to, so the job would be unattachable. The prompt is the positional — drop --print: 'claude --bg '<task>''.`
  Furthermore, a positional `<prompt>` starting with `-` (such as a Markdown list item) is parsed as a flag unless preceded by `--`.
- **Proposed replacement text (`spec/plugin/runtime.md` §6 lines 108–113):**
  ```markdown
  | `interactive` | argv |
  |---|---|
  | true | `claude --bg --name <name> --model <model> <permission_argv…> -- <prompt>` |
  | false | `claude -p <prompt> --model <model> --output-format <text\|json> --permission-prompts none <permission_argv…>` |

  With a long prompt (over 8 000 characters), `-- <prompt>` is omitted when `interactive` is true and `<prompt>` after `-p` is omitted when `interactive` is false, and the prompt goes on `stdin`.
  ```
  *(And update `spec/plugin/examples/runtime-claude-code/src/index.js` lines 14–18 accordingly.)*

### Proposed SCR-2 (Class B — Blocks `RC-1`, `IG-3`): Use `Edit(...)` only (drop dead `Write(path)` rules) and define cross-platform `//` root path formatting
- **File & section:** `spec/plugin/runtime.md` section 6 (`permissions`, lines 118–145)
- **Problem:**
  1. `Write(<path>)` rules with path globs are **not matched** by Claude Code `2.1.312`'s file permission engine (`Write(...) is not matched by file permission checks — only Edit(path) rules are`, emitted to `stderr` on every run; a `Write(path)` deny rule alone permits writing the file). `Edit(<path>)` enforces permissions for both `Edit` and `Write` tools with zero warnings.
  2. Naive `//<folder>/<glob>` produces `///Users/...` on POSIX (`<folder>` starts with `/`) and `//C:/Users/...` on Windows, which fails to match both `allow` and `deny` rules because Claude Code strips one leading `/` (`e.slice(1)` → `/C:/Users/...`).
- **Proposed replacement text (`spec/plugin/runtime.md` §6 lines 118–145):**
  - Remove `"Write(//...)"` entries from the JSON example (lines 120–125), rule mapping row `write: <glob>` (line 139 → `Edit(<root>/<glob>)`), and `poll`/`reviewer` deny note (line 145 → `deny` adds `Edit(//**)`), explaining in a one-line note that Claude Code's `Edit(path)` rule governs both `Edit` and `Write` tools whereas `Write(path)` is ignored with a warning.
  - Define `<root>` for an absolute folder path: `//Users/...` on POSIX (one `/` prepended to `/Users/...`) and `//<d>/<rest>` on Windows (lowercase drive letter without `:`, e.g. `//c/Users/...`, or `C:/Users/...`).

### Proposed SCR-3 (Class B — Clarifies `HC-1a`, `HC-1b`, `RC-2`): Session ID matching, authenticated `messagingSocketPath`, `agents --all --json`, and `plugin update`
- **Files & sections:**
  - `spec/plugin/host.md` section 7 (lines 137–141)
  - `spec/plugin/runtime.md` section 6 (`installSkills`, line 168)
- **Problem:**
  1. `claude --bg` prints `backgrounded · <jobId> · <name>` where `<jobId>` is an 8-hex id required by `claude stop <jobId>` (`claude stop <uuid>` fails). In `~/.claude/sessions/<pid>.json`, background sessions store `<jobId>` in `jobId` and the UUID in `sessionId`, while foreground sessions (`whoami`) have `sessionId` only. Matching only `sessionId === ref.id` in `send` misses `--bg` sessions.
  2. `sessions/<pid>.json` names the socket in `messagingSocketPath` and stores a required peer auth token in `sessions/<pid>.<sha256>.key` (`{"type":"auth","token":"<peerToken>"}\n` followed by `{"type":"user","message":{"role":"user","content":text}}\n`).
  3. `claude agents --json` omits stopped sessions (and `claude stop` deletes `sessions/<pid>.json`); `claude agents --all --json` includes stopped/completed background sessions (`state: "stopped" | "done" | "failed"`), while active sessions report `status: "busy" | "idle"`.
  4. On subsequent `installSkills` calls, `claude plugin update plexus@plexus-local` updates the recorded `version` hash (whereas `install` leaves the initial `version` string recorded), and on empty list `uninstall` / `marketplace remove` exit `1` when not yet installed.
- **Proposed replacement text:**
  - In `spec/plugin/host.md` §7:
    - `spawn`: parse `<id>` from `backgrounded · <id>` on stdout (`ref.id`).
    - `send`: find the record in `~/.claude/sessions/*.json` whose `jobId` or `sessionId` equals `ref.id`, read `peerToken` from `~/.claude/sessions/<pid>.*.key`, and write the auth + user JSON lines to `messagingSocketPath`.
    - `list`: run `claude agents --all --json` plus `~/.claude/sessions/*.json`; map `status: "busy"` → `running`, `status: "idle"` → `idle`, and `state` in `stopped`/`done`/`failed` or dead `pid` → `exited`.
  - In `spec/plugin/runtime.md` §6 (`installSkills`): on later calls run `claude plugin marketplace update plexus-local` and `claude plugin update plexus@plexus-local`; on empty list treat "not found" from `uninstall` / `marketplace remove` as idempotent success.

### Status after SCR-004 and the macOS run (2026-11-29)

SCR-1, SCR-2 and SCR-3 above were applied to `spec/plugin/host.md` §7 and `spec/plugin/runtime.md` §§4–6 by SCR-004 (#14). The macOS run in section 7, on Claude Code `2.1.332` and again on `2.1.312`, confirms every amended statement: `-- <prompt>` and stdin for long prompts, `Edit(...)` covering `Write`, `//`-prefixed POSIX root paths, `jobId`/`sessionId` matching with the `<pid>.<sha256>.key` token, the `agents --all --json` mapping, non-forced `git worktree remove` after `claude stop`, and `marketplace update` + `plugin update` with "not found" on a repeat uninstall. No statement in those sections is contradicted.

One clarification is proposed. Nothing else in the spec needs to change.

### Proposed SCR-M1 (Class A — clarification; affects `HC-1a`, `HC-1b`): config folder and `state: "blocked"` in host.md §7
- **File & section:** `spec/plugin/host.md` section 7.
- **Problem:**
  1. §7 names `~/.claude/sessions/`. Claude Code writes session records and key files under `$CLAUDE_CONFIG_DIR/sessions/` when that variable is set. Evidence (`2.1.332`, macOS): with `HOME=<tmp>/home` and `CLAUDE_CONFIG_DIR=<tmp>/altcfg`, `claude --bg --name cfgdir` wrote `altcfg/sessions/9574.json` and `altcfg/sessions/9574.842fb544...b1fe.key`, and `<tmp>/home/.claude` was never created. A plugin that hard-codes `~/.claude` misses every session of a user who sets the variable.
  2. `claude agents --json` reports `state: "blocked"` with `status: "idle"` for a background session that is waiting for the user, for example on "Not logged in · Please run /login" (observed in `2.1.312` and `2.1.332`; the `2.1.332` bundle also uses `blocked` for "login can't be saved", "sign-in not available" and "network or region blocked"). §7's mapping already gives `idle` (from `status`), but does not say so, and a reader could take `blocked` as `exited`.
- **Proposed text:**
  - Replace the `list` row of the §7 table with:
    `| list | \`claude agents --all --json\` for background sessions (\`status: "busy"\` → \`running\`, \`status: "idle"\` → \`idle\`, including \`state: "blocked"\`, a session waiting for the user such as for a login; \`state\` in \`stopped\`/\`done\`/\`failed\` → \`exited\`) plus the records in \`~/.claude/sessions/\`; a record whose process is gone is \`exited\` |`
  - Add after the paragraph that starts "The session socket format is Claude Code's own":
    `` `~/.claude` in this section is `$CLAUDE_CONFIG_DIR` when that variable is set in the plugin's environment. ``

**Later note (SCR-058, HC-2 live run):** Claude Code 2.1.332 shows a live session as `{"status":"idle","state":"done","pid":…}`. `done` and `failed` describe the last turn, not the session; only `state: "stopped"` or an entry with no `pid` is `exited` (host.md §7).

### Implementation notes from the macOS run (no spec change)
These are for the `HC-1a`, `HC-1b`, `RC-2` and `HC-2` briefs and for doctor and user documentation, not spec defects:
- **Workspace trust uses the real path.** `claude --bg` in a folder whose real path is not trusted exits `1` with `Workspace not trusted. Run \`claude\` in <real path> once and accept the trust prompt, then retry.` On macOS the temporary folder `/var/folders/...` is a symlink to `/private/var/folders/...`, so trust recorded for the unresolved path does not apply. External worktrees still inherit trust from the repository.
- **A background session uses `ANTHROPIC_API_KEY` only when the user approved that key** ("Use custom API key" in `/config`, stored as the key's last 20 characters in `customApiKeyResponses.approved`). Otherwise the session starts, shows "Not logged in · Please run /login" (`2.1.332` adds "ANTHROPIC_API_KEY not used here · turn on "Use custom API key" in /config") and sits at `state: "blocked"`. `-p` runs use the key without approval. Users who log in with `/login` are unaffected. A doctor check or a note in the Claude Code host guide should say this.
- **`claude plugin list --json` in `2.1.332` also lists built-in plugins** (`cc-plugin-agents-md@builtin`, `cc-plugin-plugin-authoring@builtin`, `cc-plugin-privacy@builtin`). `RC-2` must test for the absence of `plexus@plexus-local`, not for an empty list.
- **`claude stop` error wording changed**: `No job matching '<id>'` (`2.1.312`) became `No session matching '<id>'` (`2.1.332`). Exit codes are unchanged; plugins must decide on exit codes only.
- **The socket folder `/tmp/cc-socks/` is shared** by every Claude Code config folder of the user on macOS. The plugin reads `messagingSocketPath` from the record and must never clean up that folder.

---

## 6. Cross-Platform Coverage & macOS / Linux Follow-up

### What Was Verified Live on Windows (`win32`)
- Full live execution of `claude --bg --name`, `claude agents --json`, `claude agents --all --json`, `claude logs`, `claude stop`, external git worktree trust inheritance and non-forced removal, named-pipe wake (`\\.\pipe\LOCAL\cc-msg-*`) when `idle` and queued when `busy` in `manual` mode, `--settings` launch permissions and `.claude/settings.local.json` folder permissions (`Read`, `Edit`, `Write`, `Bash`), and non-interactive local marketplace skill install/update/uninstall + plugin MCP `PLEXUS_TOKEN` inheritance (`node --test spikes/SP-3/sp3.test.mjs` — 3/3 pass).

### Exact Commands to Run When Pulling on macOS (and Linux)
All three scripts are platform-aware and run offline in isolated temp directories without touching `~/.claude` or requiring a live Anthropic login:

```sh
node spikes/SP-3/probe-bg-and-sessions.mjs
node spikes/SP-3/probe-permissions-and-skills.mjs
node --test spikes/SP-3/sp3.test.mjs
```

Expected on macOS (`darwin`) and Linux (`linux`):
1. `probe-bg-and-sessions.mjs` prints `"skipped": false`, `"socketKind": "unix-domain-socket"` (observed on macOS: `/tmp/cc-socks/<pid>.sock`, section 7), `"wokeAndRanNextTurn": true`, `"queuedAndRanNextTurn": true`, `"worktreeLeftIntact": true`, `"cleanupVerified": true`.
2. `probe-permissions-and-skills.mjs` verifies POSIX `//Users/...` (or `//tmp/...` / `//private/var/...`) root-anchored `Read` and `Edit` rules, `Bash(<prefix>:*)` rules, and prompt-free `plexus@plexus-local` skill installation (`"cleanupVerified": true`).
3. *(Optional interactive smoke check before `HC-2`)*: In an authenticated terminal on macOS, run `claude --bg --name mac-smoke "Say ready"` and `claude stop <id>` to confirm live OAuth keychain access under `--bg`.

### Does Any macOS-Only Check Block `HC-1` or `RC-1`?
**No — once Proposed SCR-1, SCR-2, and SCR-3 are decided, nothing blocks `HC-1a`, `HC-1b`, `RC-1`, or `RC-2`:**
- `HC-1a`, `HC-1b`, `RC-1`, and `RC-2` run contract tests against recorded fixtures (`spec/plan/items.md` lines 120–123), while live multi-OS smoke execution is explicitly scheduled in `HC-2` (`spec/plan/items.md` line 124).
- Both the Unix domain socket path (observed on macOS as `/tmp/cc-socks/<pid>.sock`, section 7) and POSIX `//` rule resolution (`e.slice(1)`) were verified directly in Claude Code `2.1.312`'s cross-platform JS bundle and use identical `node:net.connect` JSON-lines framing.

---

## 7. macOS (2026-11-29, Claude Code 2.1.332)

### 7.1 Environment
- **OS:** macOS (`darwin`, Apple silicon), Node `v26.3.1`.
- **Claude Code:** `2.1.332 (Claude Code)` at `/opt/homebrew/bin/claude` → `/opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe`.
- **Comparison build:** `2.1.312 (Claude Code)` for `darwin-arm64`, unpacked from `npm pack @anthropic-ai/claude-code-darwin-arm64@2.1.312` into `/tmp/sp3-cc312/` (not installed) and run with `CLAUDE_BIN=/tmp/sp3-cc312/package/claude`.
- **Isolation:** as in section 3. The user's three `claude --resume` sessions (pids 3412, 3419, 3420) were running throughout and were not touched.

### 7.2 Result before the fixes
`node --test spikes/SP-3/sp3.test.mjs` on the scripts as merged in #13:
- `spike:SP-3-unit-helpers` passed.
- `spike:SP-3-bg-and-sessions` failed: `TypeError: Cannot read properties of null (reading 'pid')` at `readPeerToken` (`probe-bg-and-sessions.mjs:32`, called at line 165).
- `spike:SP-3-permissions-and-skills` failed at `sp3.test.mjs:123`, `assert.equal(res.marketplaceSkills.uninstalledCleanly, true)`. That was its only failing value: every `writeRuleAloneBug`, `pathRulesEnforced`, `bashPrefixRules` and `marketplaceSkills` value other than `uninstalledCleanly` was `true` and `cleanupVerified` was `true`.

### 7.3 Cause of each failure

| # | Symptom | Cause | Class |
|---|---|---|---|
| 1 | No session record, so `readPeerToken(null)` | `claude --bg` exited `1`: `Workspace not trusted. Run \`claude\` in /private/var/folders/r9/.../px-sp3-dbg-r9ebzW/repo once and accept the trust prompt, then retry.` `os.tmpdir()` on macOS is `/var/folders/...`, a symlink to `/private/var/folders/...`; the harness recorded trust under the unresolved path and Claude Code looks it up under the real path. Windows' temp folder has no symlink. | (a) probe bug: macOS path assumption |
| 2 | After fix 1, the session started but no turn reached the mock server; `claude agents --json` showed `"status": "idle", "state": "blocked"` | `claude logs <id>`: `Not logged in · Please run /login` / `ANTHROPIC_API_KEY not used here · turn on "Use custom API key" in /config`. An interactive (`--bg`) session uses `ANTHROPIC_API_KEY` only when the key's last 20 characters are in `customApiKeyResponses.approved` in the config folder's `.claude.json`; `-p` runs use it without approval. The same code (`if(n&&...(n))==="approved")return{key:n,source:"ANTHROPIC_API_KEY"}` after the non-interactive branch) is in both the `2.1.312` and `2.1.332` bundles, and `2.1.312` on macOS also showed `Not logged in · Please run /login`. | (a) probe environment assumption, the same in both versions. Why the Windows run in section 4 passed without approval is not explained by the bundle; see 7.6 |
| 3 | `uninstalledCleanly: false` | `uninstall` and `marketplace remove` both exited `0`, but the probe required `claude plugin list --json` to be `[]`, and `2.1.332` lists three built-in plugins: `cc-plugin-agents-md@builtin`, `cc-plugin-plugin-authoring@builtin`, `cc-plugin-privacy@builtin`. `2.1.312` on macOS lists `[]`. | (c) Claude Code `2.1.312` → `2.1.332` change; the probe's check was stricter than the spec (runtime.md §5 requires that no Plexus skill remains) |

No failure is a real macOS-only behaviour difference in what the spec describes.

### 7.4 Fixes to the scripts (Windows behaviour preserved)
- `claude-harness.mjs`: the sandbox root is `fs.realpathSync(fs.mkdtempSync(...))` (fix 1). The sandbox's `.claude.json` is seeded with `customApiKeyResponses.approved` holding the last 20 characters of the mock key, the record Claude Code writes when the user accepts the key (fix 2); it is harmless where approval is not needed. Clean-up now also waits for, and if needed terminates, processes whose command line names the sandbox's temp root or its daemon folder (read from `daemon.log`, `control socket bound at /tmp/cc-daemon-<uid>/<hash>/control.sock`); on macOS an orphaned spare `claude bg-pty-host ... --bg-spare` outlived the old clean-up by a few seconds. `cleanupVerified` is now also false if any such process remains. This check runs on POSIX only.
- `probe-bg-and-sessions.mjs`: throws a clear error naming the spawn's exit code, stdout and stderr when no session record appears, instead of the null dereference. It records the socket path it actually sees (`observedSocketPath`, `observedSocketPattern`) instead of a fixed prediction, whether the key file name was derived from the socket path (`keyFilenameDerivedFromSocketPath`), and the spawn's stderr.
- `probe-permissions-and-skills.mjs`: `uninstalledCleanly` means both commands exit `0` and no `plexus@...` entry remains in `plugin list --json`; it records each command's output and `pluginIdsAfterUninstall`.
- `sp3.test.mjs`: new assertions for the key file derivation, the observed socket pattern per platform (`\\.\pipe\LOCAL\cc-msg-<32hex>` on Windows, `.../cc-socks.../<pid>.sock` elsewhere), the two exit codes, the absence of `plexus@` after uninstall and exit `1` on a repeat uninstall, plus a live macOS key file vector (`49209` + `/tmp/cc-socks/49209.sock` → `49209.696642f7...cd19.key`). No assertion was removed or relaxed.

### 7.5 Result after the fixes

```text
$ node --test spikes/SP-3/sp3.test.mjs
✔ spike:SP-3-unit-helpers (1.402916ms)
✔ spike:SP-3-bg-and-sessions (10410.634875ms)
✔ spike:SP-3-permissions-and-skills (5520.929375ms)
ℹ tests 3
ℹ pass 3
ℹ fail 0

$ CLAUDE_BIN=/tmp/sp3-cc312/package/claude node --test spikes/SP-3/sp3.test.mjs
✔ spike:SP-3-unit-helpers (1.40825ms)
✔ spike:SP-3-bg-and-sessions (9596.802541ms)
✔ spike:SP-3-permissions-and-skills (5742.693167ms)
ℹ pass 3
ℹ fail 0
```

`node spikes/SP-3/probe-bg-and-sessions.mjs` (Claude Code `2.1.332`), verbatim:
```json
{
  "skipped": false,
  "platform": "darwin",
  "nodeVersion": "v26.3.1",
  "cliVersion": "2.1.332 (Claude Code)",
  "binPath": "claude",
  "bgWithPrintConflict": {
    "exitCode": 1,
    "stderr": "--bg and --print conflict: --print never starts the interactive session that `claude agents` attaches to, so the job would be unattachable. The prompt is the positional — drop --print: `claude --bg '<task>'`."
  },
  "bgStdin20k": {
    "exitCode": 0,
    "jobId": "77d7221b",
    "deliveredFull20k": true
  },
  "worktreeSpawn": {
    "exitCode": 0,
    "jobId": "30754a55",
    "rawStdout": "backgrounded · 30754a55 · job1-r1\n  claude agents             list sessions\n  claude attach 30754a55    open in this terminal\n  claude logs 30754a55      show recent output\n  claude stop 30754a55      stop this session",
    "rawStderr": ""
  },
  "agentsJsonStates": {
    "whileRunningStatus": "busy",
    "whileIdleStatus": "idle",
    "runningSample": {
      "pid": 92954,
      "id": "30754a55",
      "cwd": "/private/var/folders/r9/x6sf4x790n745pycj5w7spn00000gp/T/px-sp3-bg-zXzJsn/worktrees/job1-r1",
      "kind": "background",
      "startedAt": 1795931203218,
      "sessionId": "30754a55-a68e-4797-96e7-ff991d8d8b18",
      "name": "job1-r1",
      "status": "busy",
      "state": "working"
    },
    "idleSample": {
      "pid": 92954,
      "id": "30754a55",
      "cwd": "/private/var/folders/r9/x6sf4x790n745pycj5w7spn00000gp/T/px-sp3-bg-zXzJsn/worktrees/job1-r1",
      "kind": "background",
      "startedAt": 1795931203218,
      "sessionId": "30754a55-a68e-4797-96e7-ff991d8d8b18",
      "name": "job1-r1",
      "status": "idle",
      "state": "working"
    }
  },
  "socketWakeIdle": {
    "wokeAndRanNextTurn": true,
    "socketKind": "unix-domain-socket",
    "observedSocketPath": "/tmp/cc-socks/92954.sock",
    "observedSocketPattern": "/tmp/cc-socks/<pid>.sock",
    "keyFilename": "92954.cc1b3899f66fe50a9be94916e985a4f6f64a465fb131291594b31a7e44d741a8.key",
    "keyFilenameDerivedFromSocketPath": true
  },
  "socketQueueWhileBusyManual": {
    "queuedAndRanNextTurn": true
  },
  "stopBehavior": {
    "fullUuidStopExitCode": 1,
    "fullUuidStopStderr": "No session matching '30754a55-a68e-4797-96e7-ff991d8d8b18'. Run 'claude agents' to list running sessions.",
    "shortIdStopExitCode": 0,
    "shortIdStopStdout": "stopped 30754a55",
    "repeatStopExitCode": 0,
    "unknownIdStopExitCode": 1,
    "unknownIdStopStderr": "No session matching 'deadbeef'. Run 'claude agents' to list running sessions.",
    "activeAgentsAfterStopCount": 0,
    "allAgentsAfterStopState": "stopped",
    "worktreeLeftIntact": true,
    "gitWorktreeRemoveWithoutForceOk": true
  },
  "cleanupVerified": true,
  "lingeringProcessesAfterCleanup": []
}
```

`node spikes/SP-3/probe-permissions-and-skills.mjs` (Claude Code `2.1.332`), verbatim:
```json
{
  "skipped": false,
  "platform": "darwin",
  "nodeVersion": "v26.3.1",
  "cliVersion": "2.1.332 (Claude Code)",
  "writeRuleAloneBug": {
    "emittedWarningOnStderr": true,
    "warningStderrExcerpt": "Permission deny rule (../settings-1795931212034-b19da323d1b008.json): Write(//private/var/folders/r9/x6sf4x790n745pycj5w7spn00000gp/T/px-sp3-perm-RzqYMy/work/write-rule-only.txt) is not matched by file permission checks — only Edit(path) rules are. Use Edit(//private/var/folders/r9/x6sf4x790n745pycj5w7spn00000gp/T/px-sp3-perm-RzqYMy/work/write-rule-only.txt) instead (Edit rules cover all file-editing tools).",
    "fileWasWrittenDespiteDenyWriteRule": true
  },
  "pathRulesEnforced": {
    "zeroStderrWarningsWhenUsingEditOnly": true,
    "readDeniedTokenBlocked": true,
    "readAllowedJobSucceeded": true,
    "editDeniedJobBlocked": true,
    "writeDeniedConfigBlockedByEditRule": true,
    "writeAllowedNotesSucceededByEditRule": true
  },
  "bashPrefixRules": {
    "echoAllowedOk": true,
    "gitPushBareDenied": true,
    "gitPushArgsDenied": true,
    "plexusInitBareDeniedOverAllow": true,
    "plexusInitArgsDeniedOverAllow": true,
    "cmdkeyDenied": true,
    "editGlobstarDeniedWriteInCwd": true
  },
  "marketplaceSkills": {
    "installedWithoutPrompt": true,
    "addMarketplaceStdout": "Adding marketplace…✔ Successfully added marketplace: plexus-local (declared in user settings)",
    "installPluginStdout": "Installing plugin \"plexus@plexus-local\"...✔ Successfully installed plugin: plexus@plexus-local (scope: user)",
    "initialSkills": [
      "plexus:review-pr",
      "plexus:triage"
    ],
    "pluginMcpCallAllowedAndInheritedToken": true,
    "updateMarketplaceExitCode": 0,
    "updatePluginExitCode": 0,
    "updatedSkillsAfterRemoval": [
      "plexus:dispatch",
      "plexus:triage"
    ],
    "uninstalledCleanly": true,
    "uninstall": {
      "exitCode": 0,
      "stdout": "✔ Successfully uninstalled plugin: plexus (scope: user)",
      "stderr": ""
    },
    "marketplaceRemove": {
      "exitCode": 0,
      "stdout": "✔ Successfully removed marketplace: plexus-local",
      "stderr": ""
    },
    "pluginIdsAfterUninstall": [
      "cc-plugin-agents-md@builtin",
      "cc-plugin-plugin-authoring@builtin",
      "cc-plugin-privacy@builtin"
    ],
    "repeatUninstallExitCodeWhenAbsent": 1,
    "repeatUninstallStderrWhenAbsent": "✘ Failed to uninstall plugin \"plexus@plexus-local\": Plugin \"plexus@plexus-local\" not found in installed plugins"
  },
  "cleanupVerified": true,
  "lingeringProcessesAfterCleanup": []
}
```

Differences on `2.1.312` (same scripts, same Mac): `stopBehavior.fullUuidStopStderr` and `unknownIdStopStderr` read `No job matching '<id>'. Run 'claude agents' to list running sessions.`; `pluginIdsAfterUninstall` is `[]`; `observedSocketPattern` is also `/tmp/cc-socks/<pid>.sock`. Every other value is the same.

`--help` for `claude`, `agents`, `stop`, `plugin`, `plugin marketplace`, `plugin list`, `plugin uninstall` and `plugin update` differs between `2.1.312` and `2.1.332` in wording only; every flag and subcommand the probes use is present in both. Excerpt of `claude rm --help` in `2.1.332`, which the plugin still must not use: `If it's safe, remove a background session from the list and delete its worktree. Its conversation is kept: \`claude --resume\` lists it.`

### 7.6 Open questions
- The Windows run in section 4 reached the mock server from `--bg` sessions without `customApiKeyResponses` approval, although the `2.1.312` bundle gates interactive use of `ANTHROPIC_API_KEY` on it. Re-running the updated scripts on Windows (the seeded approval is harmless there) would confirm they still pass; why the old harness passed is not known.
- Linux was not run.

### 7.7 Clean-up
- After every run, `ps -axo pid,ppid,command` showed no `claude` process other than the user's `claude --resume` sessions 3412, 3419 and 3420, which were present before and untouched. The probes report `"lingeringProcessesAfterCleanup": []`.
- `/tmp/cc-socks/` held only `3412.sock`, `3419.sock` and `3420.sock`, as before. The per-sandbox daemon folders under `/tmp/cc-daemon-<uid>/` were removed by Claude Code; the parent folder is left alone because it is shared.
- A listing of `~/.claude/`, `~/.claude/sessions/`, `~/.claude/daemon/` and the modification times of `~/.claude.json`, `~/.claude/settings.json`, `~/.claude/plugins/installed_plugins.json` and `~/.claude/plugins/known_marketplaces.json` taken before the first run was identical after the last run, apart from the modification time of the home folder itself (the listing's `..` entry), which some other process changed; the probes run with a temporary `HOME` and never touch the real one.
- No `px-sp3-*` folder remains in the temp folder.
