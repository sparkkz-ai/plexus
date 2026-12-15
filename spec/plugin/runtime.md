# Agent runtime interface

A runtime plugin knows one coding-agent harness: how to launch it, its model ids, its permission settings and how it finds skills. Schema: `schemas/runtime.schema.json`. Exactly one runtime is selected (`plexus.yaml` `runtime:`).

Capabilities: `{interactive, agent}`. `interactive` is true when `launch` can start a session that can be woken later. `agent` is the default name a host uses for this runtime (Orca's `--agent` value).

## 1. Operations

| Method | Params | Result |
|---|---|---|
| `model` | `{tier}` | `{ok, id}` |
| `launch` | `{role, prompt, model, cwd, name?, interactive, permission_argv?, output?}` | `{ok, argv, env, stdin?}` |
| `permissions` | `{role, policy, plexus_command, mcp_command?, data_dir, config_dir, cache_dir}` | `{ok, launch: {files, argv}, folder: [files], unmapped: [{rule, note}]}` |
| `installSkills` | `{skills: [{name, path}], mcp_command}` | `{ok, installed, namespace?}` |

`role` is one of `orchestrator`, `job_orchestrator`, `worker`, `poll`, `reviewer`. All four operations are pure with respect to the data and config folders. `permissions` and `launch` must have no side effects; `installSkills` may write only in `PLEXUS_PLUGIN_DIR` and run the harness's own registration commands.

## 2. Model tiers

Tiers are `cheap`, `default`, `deep` and `orchestrator`. `model({tier})` returns the id to pass to the harness or host. The user may override each tier in `plugins.<runtime plugin id>.models.<tier>`; the plugin must return the override when set. An unknown tier is `invalid`.

The `orchestrator` tier is the model of the orchestrator session (`session.startOrchestrator`). Without an override it is the `default` tier's model. A plugin may answer the `orchestrator` tier with its `default` model itself (`runtime-claude-code` does), or answer `invalid`; when the answer is not `ok`, the core asks for the `default` tier instead. `runtime-claude-code` adds `models.orchestrator` to its config schema (no default value). The API's `Tier` and the `sessions.tier` column stay `cheap`, `default` and `deep`: an orchestrator session stores no tier.

## 3. launch

Returns the argv and environment for one launch. The core uses it in two ways:

| Use | `interactive` | Who runs the argv |
|---|---|---|
| A session started through a host with `runtime_launch: argv` | true | The host plugin (`spawn` `runtime.argv`) |
| A run of an agent-run source (role `poll`) | false | The server, as a child process with cwd `cwd`, a timeout of 15 min, and stdout saved to the run's log |

Rules:

- `argv[0]` is the harness executable name or absolute path; no shell.
- `env` must not contain `PLEXUS_TOKEN`; the core adds it, a token bound to the session and its role. It may contain harness settings.
- `permission_argv` (from `permissions`) must appear in `argv` unchanged.
- When the prompt is longer than 8 000 characters, the plugin should pass it on `stdin` instead of in `argv`.
- With `interactive: true` and capability `interactive: false`, the result is `unsupported`.

## 4. Permissions

### 4.1 The core policy

The core passes the rules for one role, `{action, effect}`. Actions: `shell` (a command prefix), `mcp` (`{mcp: "*", except?}` for every MCP server except those named, or `{mcp: <server>, tool?}` for one server or one of its tools), `write` and `read` (a path glob relative to `folder`, which is `data`, `config` or `cache`, default `data`; `cache` is `cache_dir`, `<OS cache dir>/plexus`), and `read_secret_store`. Effects: `deny`, `ask` and `allow`. The runtime writes the rules in the harness's own permission format. It adds two allows of its own: the Plexus CLI (`plexus_command`) and the Plexus MCP server. A deny wins over an allow for the same call.

The v1 policy follows the three zones of the data spec (`README.md` section 2): agents read both folders, write the agent workspace, and change nothing else except through commands.

| Rule | Roles | Effect |
|---|---|---|
| `{write: "**", folder: config}` | all | deny |
| `{write: <p>}` for each server-owned path `<p>` below | all | deny |
| `{read: ".plexus/agent.token"}` | all | deny |
| `{read: "sessions/**", folder: cache}` (the session token cache, API `cli.md` section 2) | all | deny |
| `{read_secret_store: true}` | all | deny |
| `{shell: [git, push]}` | all | deny |
| `{shell: [plexus, open]}`, `{shell: [plexus, init]}`, `{shell: [plexus, restore]}`, `{shell: [plexus, uninstall]}`, `{shell: [plexus, start, --break-lock]}` | all | deny |
| `{write: <w>}` for each agent workspace path `<w>` below | orchestrator, job_orchestrator, worker | allow |
| `{mcp: "*", except: [plexus, <server>…]}`, one `<server>` for each applied `agent_mcp` grant of the role | worker, reviewer | deny |
| `{mcp: "*", except: [plexus, <server>…]}`, one `<server>` for each entry of the schedule's `mcp_read` | poll | deny |
| `{mcp: <server>, tool: <tool>}` for each tool of each `mcp_read` entry | poll | allow |
| `{mcp: "*", except: [plexus, <server>…]}`, one `<server>` for each applied `agent_mcp` grant of the role | orchestrator, job_orchestrator | ask |
| `{mcp: <server>}`, or for a read grant with `allow` `{mcp: <server>, tool: <tool>}` for each listed tool, for each applied grant | the grant's role | allow |
| `{mcp: <server>, tool: <tool>}` for each tool in a grant's `deny` | the grant's role | deny |
| `{mcp: <server>, tool: <tool>}` for each tool in a grant's `ask` | orchestrator, job_orchestrator | ask |
| Each `agent_policy` rule from active packages | as listed (default all) | `deny` or `ask` |

Server-owned paths (zone 2), relative to the data folder. `<J>` stands for both `jobs/*` and `archive/*/*`:

```
.git/**   .gitignore   .plexus/**   STATE.md   actions/**   journal/**
<J>/job.md   <J>/charter.md   <J>/history.md
<J>/runs/*/brief.md   <J>/runs/*/report.md   <J>/runs/*/run.json
```

Agent workspace paths (zone 3), relative to the data folder:

```
jobs/*/notes/**   jobs/*/runs/*/work/**   jobs/*/runs/*/attachments/**
```

A write to a data folder path in neither list gets the harness's default handling (Claude Code asks). Doctor lists such files (data spec, `README.md` section 2).

**Profile `worker-yolo`.** Besides one policy per role, the core builds a policy for the profile `worker-yolo`, the permission profile of a worker of a run with `mode: yolo` (behaviour `runs-sessions.md`, Yolo runs). It is only the `{write: <w>}` allows of the agent workspace paths: no rule of the table above, no `agent_mcp` rule and no package `agent_policy` rule. By the user's choice such a session has the same tools as the user's own sessions outside Plexus: every MCP server and tool, `git push`, code-host and tracker CLI writes, any shell command and any file. Its outward actions bypass the outbox. The core calls `permissions` with `role: worker` and this policy; the runtime writes it as it writes any policy, so the harness's own settings (for Claude Code, the user's settings files) still apply. Workers of `standard` and `interactive` runs keep the `worker` policy.

The `plexus` denies keep every path to the user credential away from agents: `open`, `init`, `restore` and `uninstall` read or create the user token (API spec, SD-11), and `start --break-lock` is for the user only. `user`-effect commands need no rule: their CLI form prints a dashboard link and calls nothing.

Packages add code-host and other CLI write subcommands through the manifest field `agent_policy: [{action, effect, roles?}]`, because the core names no external system. Package rules may only deny or ask. Example from `integration-github`: `{action: {shell: [gh, pr, create]}, effect: deny}`. A package can name one MCP tool the same way: `{action: {mcp: <server>, tool: <tool>}, effect: deny}`. The first-party integrations ship such a deny for each write tool of their system's MCP server (`integration-github`: `github`; `integration-jira`: `atlassian` and `claude_ai_Atlassian`; `integration-slack`: `plugin:slack:slack` and `slack`). The rules apply to every role, coordinators included, and the server names are those users commonly give; a rule for a name the user does not have does nothing.

The `agent_mcp` grants are those of `plexus.yaml` (data `config.md` section 2); a role without grants has only the `{mcp: "*"}` rule, with `except: [plexus]`. A read grant whose write list (the package `{mcp, tool}` denies that apply to the role, plus the grant's `deny`) is empty and that has no `allow` is not applied. Every deny sorts before every ask and allow, so a package write deny holds under any grant.

MCP server names are those the harness uses: for Claude Code, `<name>` for a user or project server and `plugin:<plugin>:<server>` for a plugin's server. A tool name is the tool's own name, without the harness's prefix.

Roles `poll` and `reviewer` only read and call Plexus. For them the runtime allows file reads, the Plexus CLI and MCP server and the `allow` rules whose action is `{mcp: <server>, tool?}` (for `poll`, those built from the source's `schedules[].mcp_read`), and must deny or leave unallowed every other tool. It writes no other `allow` rule for these roles and lists each one in `unmapped`. The server also restricts which commands these roles may call (API spec, `README.md` section 2.4).

### 4.2 Launch and folder forms

The runtime returns both forms:

- `launch`: files (by bare name) and argv flags that reference them as `{file:<name>}`. The server writes the files to `.plexus/permissions/<runtime plugin id>/<role>/<name>`, and those of the profile `worker-yolo` to `.plexus/permissions/<runtime plugin id>/worker-yolo/<name>` (for a `poll` run whose schedule's `mcp_read` is not empty, `<role>/<12 hex>/<name>`, where the 12 hex are the first 12 of the SHA-256 of the JSON list of the policy's `mcp` rules built without packages, so schedules with different lists do not share a file), substitutes the absolute paths, and passes the argv as `permission_argv`. Used with hosts whose `runtime_launch` is `argv`, and for poll runs.
- `folder`: files relative to the session's folder, passed to the host as `folder_files`. Used with `runtime_launch: agent`. The server records the SHA-256 of each written content in `plugin_state` (key `core.permissions`) and passes the earlier hashes as `replace_if`.

The core always passes `mcp_command` to `permissions`.

`plugin_state` key `core.skills` (plugin = the runtime plugin id): the sha256 of the sorted resolved skills (name and text) and `mcp_command` last passed to `installSkills`. At start-up the server calls `installSkills` only when this hash differs.

### 4.3 When the core calls it, and drift

The core calls `permissions` for every role and for the profile `worker-yolo` at `plexus init`, at each server start, after any change to installed packages, enabled plugins or `plexus.yaml` `runtime:`, after an applied proposal that changes `plexus.yaml` `agent_mcp`, and for folder files at each spawn. Doctor (check `permissions`) calls it again, for each role and for `worker-yolo`, and reports "permission files out of date" when a written file's content differs from the current result. `unmapped` entries are shown in doctor as rules the harness cannot enforce fully, each with its note.

## 5. installSkills

The server resolves every skill (layers.md) and writes each resolved skill folder to `.plexus/cache/skills/<name>/`. It then calls `installSkills` with the full list. The call is idempotent: after it, the harness lists exactly these skills under the Plexus namespace, and none that an earlier call installed but this one omits. `mcp_command` is registered with the harness as the stdio MCP server named `plexus`.

The core calls it at `plexus init`, at each server start, and after any change that alters a resolved skill. `plexus uninstall` calls it with an empty list.

## 6. Claude Code mapping (`runtime-claude-code`)

Capabilities: `{interactive: true, agent: "claude"}`.

**model.** Defaults: `cheap` → `haiku`, `default` → `sonnet`, `deep` → `opus`. These are the CLI's own aliases.

**launch.**

| `interactive` | argv |
|---|---|
| true | `claude --bg --name <name> --model <model> <permission_argv…> -- <prompt>` |
| false | `claude -p <prompt> --model <model> --output-format <text\|json> --permission-prompts none <permission_argv…>` |

With a long prompt (over 8 000 characters), `-- <prompt>` is omitted when `interactive` is true and `<prompt>` after `-p` is omitted when `interactive` is false, and the prompt goes on stdin.

**permissions.** One settings file in the harness's JSON format. `<data>`, `<config>` and `<cache>` are the root-anchored absolute folder paths: on POSIX `/Users/alice/data` becomes `//Users/alice/data` (prepend one `/`), and on Windows `C:\Users\alice\data` becomes `//c/Users/alice/data` (lowercase drive letter without `:`, `/` separators). Claude Code's `Edit(path)` rule governs both `Edit` and `Write` tools (`Write(path)` rules are ignored with a warning). For role `worker` (abridged):

```json
{"permissions": {
  "allow": ["Bash(plexus:*)", "mcp__plexus", "mcp__plugin_plexus_plexus",
            "Edit(<data>/jobs/*/notes/**)",
            "Edit(<data>/jobs/*/runs/*/work/**)",
            "Edit(<data>/jobs/*/runs/*/attachments/**)"],
  "deny":  ["Edit(<config>/**)",
            "Edit(<data>/.plexus/**)",
            "Edit(<data>/jobs/*/job.md)",
            "…one Edit rule per server-owned path…",
            "Read(<data>/.plexus/agent.token)", "Read(<cache>/sessions/**)",
            "Bash(git push:*)",
            "Bash(plexus open:*)", "Bash(plexus init:*)", "Bash(plexus restore:*)",
            "Bash(plexus uninstall:*)", "Bash(plexus start --break-lock:*)",
            "Bash(security find-generic-password:*)", "Bash(security find-internet-password:*)",
            "Bash(security dump-keychain:*)", "Bash(secret-tool lookup:*)", "Bash(cmdkey:*)"],
  "ask":   []}}
```

| Abstract rule | Claude Code rule |
|---|---|
| `shell: [a, b, …]` | `Bash(a b …:*)` |
| `write: <glob>` | `Edit(<root>/<glob>)` |
| `read: <glob>` | `Read(<root>/<glob>)` |
| `read_secret_store` | The `Bash(…)` rules for `security`, `secret-tool` and `cmdkey` shown above |
| `mcp: <server>` | `P(<server>)`, where `P(<name>)` is `mcp__<name>` and `P(plugin:<p>:<n>)` is `mcp__plugin_<p>_<n>` (each part with characters other than letters, digits, `_` and `-` replaced by `_`) |
| `mcp: <server>, tool: <tool>` | `P(<server>)__<tool>` |
| `mcp: "*"`, launch form, deny | `--strict-mcp-config --mcp-config {file:mcp.json}`. `mcp.json` holds the `plexus` server and each server in `except`, under the same key: a user or project server's definition from `~/.claude.json` (the user's first), and a plugin server's from the plugin's MCP file under the key `plugin:<p>:<n>`. Definitions are copied exactly, because Claude Code finds a stored OAuth login by the key and a hash of `type`, `url` and `headers`. In a plugin definition `${CLAUDE_PLUGIN_ROOT}` is replaced by the plugin's `installPath`, and a stdio definition also gets `env.CLAUDE_PLUGIN_ROOT` set to it, because Claude Code does not set it for a `--mcp-config` server |
| `mcp: "*"`, launch form, ask | No flag and no allow rule, so the harness asks |
| `mcp: "*"`, folder form, deny | `mcp__<server>` in `deny` for each server name found in `~/.claude.json` and `mcp__plugin_<p>_<n>` for each server of an enabled plugin, except the servers in `except` and their twins, and the file sets `"enableAllProjectMcpServers": false` so that servers in the folder's `.mcp.json` are not enabled without the user's approval; names it cannot find go in `unmapped` |
| Twins | A plugin server whose definition matches a user server in `~/.claude.json` (the same `command` and `args`, or the same `url`) loads only as the user server. Every rule for either name is written for both prefixes, and an exception for either excepts both. The launch form loads only the name in `except` |
| Roles `poll`, `reviewer` | `allow` holds `Read`, `Glob`, `Grep`, the Plexus rules and any `{mcp: <server>, tool?}` allows; `deny` adds `Edit(//**)`. Other tools are refused in a `-p` run and asked in an interactive one |

Launch form: file `settings.json` with the JSON above, `mcp.json`, and argv `--settings {file:settings.json}` plus the MCP flags. Folder form: the same JSON at `.claude/settings.local.json`.

What the harness cannot enforce, which the runtime lists in `unmapped`:

| Rule | Note |
|---|---|
| `{shell: [git, push]}` and every other `shell` rule | "prefix only": `git -C <dir> push` does not match `Bash(git push:*)` |
| Every `write` and `read` rule | "file tools only": a shell command such as `cat` or a redirect is not matched |
| `{mcp: "*", except: [plexus]}` for role `reviewer` | "asked, not denied" in an interactive session |
| `{mcp: "*", except}` deny with a server found in neither `~/.claude.json` nor an enabled plugin | "MCP server `<name>` is not in ~/.claude.json or an enabled plugin, so it is not loaded" |
| An `allow` other than `{mcp: <server>, tool?}` for role `poll` or `reviewer` | "role `<role>` only reads; allow not written" |

These are the residual risks the design states (design section 5, Residual risk). They are accepted for v1: a session's shell can read `.plexus/agent.token` and write into the config folder or a server-owned file. The server treats such a write as a hand edit (data spec, `documents.md` section 7): it validates it and commits it separately, so it shows in history, but nothing prevents it. The server-side checks still hold: approval binds the content hash, and the credential and role checks refuse commands an agent may not call.

**installSkills.** The plugin keeps a local marketplace in `PLEXUS_PLUGIN_DIR/marketplace/`:

```
marketplace/.claude-plugin/marketplace.json   {"name":"plexus-local","owner":{"name":"Plexus"},"plugins":[{"name":"plexus","source":"./plexus"}]}
marketplace/plexus/.claude-plugin/plugin.json {"name":"plexus","version":"<first 12 hex of sha256 over the skill set>"}
marketplace/plexus/.mcp.json                  {"mcpServers":{"plexus":{"command":"<mcp_command[0]>","args":[…]}}}
marketplace/plexus/skills/<name>/…            copied from each path
```

First call: `claude plugin marketplace add <dir>` and `claude plugin install plexus@plexus-local`. Later calls rewrite the folder, then `claude plugin marketplace update plexus-local` and `claude plugin update plexus@plexus-local`. Result `namespace: "plexus:"`. Empty list: `claude plugin uninstall plexus@plexus-local` and `claude plugin marketplace remove plexus-local` (treating "not found" as idempotent success). Tools of the plugin's MCP server appear to agents as `mcp__plugin_plexus_plexus__<tool>`; the permission allow list includes that form too.

The MCP server reads `PLEXUS_TOKEN` from its environment, which it inherits from the session, so the registered command carries no token.
