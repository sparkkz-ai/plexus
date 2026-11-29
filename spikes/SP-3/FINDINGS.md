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
| **2** | **Can a process write to a session's input socket named in `~/.claude/sessions/*.json`?** | **Yes.** Every session writes `<configDir>/sessions/<pid>.json` containing `"messagingSocketPath"` (`\\.\pipe\LOCAL\cc-msg-<32hex>` on Windows; `/tmp/cc-socks-<uid>/<pid>.sock` or `$XDG_RUNTIME_DIR/cc-socks/<pid>.sock` on macOS/Linux) plus a companion `0600` auth key file `sessions/<pid>.<sha256>.key` holding `"peerToken"`. Connecting with `node:net.connect(messagingSocketPath)` and writing `{"type":"auth","token":"<peerToken>"}\n{"type":"user","message":{"role":"user","content":"<text>"}}\n` **immediately wakes an `idle` session into a new turn** and **queues for the next turn when `busy`** (even under `--permission-mode manual`). Note: `sessions/<pid>.json` stores the 8-hex id in `"jobId"` and the full UUID in `"sessionId"`, so `send` must match `rec.jobId === ref.id \|\| rec.sessionId === ref.id`. |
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
   - **macOS / Linux:** `messagingSocketPath` is a Unix domain socket at `/tmp/cc-socks-<uid>/<pid>.sock` (or `/run/user/<uid>/cc-socks/<pid>.sock` when `XDG_RUNTIME_DIR` is set on Linux), inside a `0700` directory. Sending `{"type":"auth","token":"<peerToken>"}\n` followed by `{"type":"user","message":{"role":"user","content":text}}\n` works identically on **all three platforms** via `node:net.connect(messagingSocketPath)`.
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
1. `probe-bg-and-sessions.mjs` prints `"skipped": false`, `"socketKind": "unix-domain-socket"` (`/tmp/cc-socks-<uid>/<pid>.sock` on macOS, `/run/user/<uid>/cc-socks/<pid>.sock` or `/tmp/cc-socks-<uid>/<pid>.sock` on Linux), `"wokeAndRanNextTurn": true`, `"queuedAndRanNextTurn": true`, `"worktreeLeftIntact": true`, `"cleanupVerified": true`.
2. `probe-permissions-and-skills.mjs` verifies POSIX `//Users/...` (or `//tmp/...` / `//private/var/...`) root-anchored `Read` and `Edit` rules, `Bash(<prefix>:*)` rules, and prompt-free `plexus@plexus-local` skill installation (`"cleanupVerified": true`).
3. *(Optional interactive smoke check before `HC-2`)*: In an authenticated terminal on macOS, run `claude --bg --name mac-smoke "Say ready"` and `claude stop <id>` to confirm live OAuth keychain access under `--bg`.

### Does Any macOS-Only Check Block `HC-1` or `RC-1`?
**No — once Proposed SCR-1, SCR-2, and SCR-3 are decided, nothing blocks `HC-1a`, `HC-1b`, `RC-1`, or `RC-2`:**
- `HC-1a`, `HC-1b`, `RC-1`, and `RC-2` run contract tests against recorded fixtures (`spec/plan/items.md` lines 120–123), while live multi-OS smoke execution is explicitly scheduled in `HC-2` (`spec/plan/items.md` line 124).
- Both the Unix domain socket path (`/tmp/cc-socks-<uid>/<pid>.sock`) and POSIX `//` rule resolution (`e.slice(1)`) were verified directly in Claude Code `2.1.312`'s cross-platform JS bundle and use identical `node:net.connect` JSON-lines framing.
