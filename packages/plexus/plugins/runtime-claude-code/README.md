# runtime-claude-code

Claude Code as the Plexus agent runtime (`spec/plugin/runtime.md` section 6). Capabilities `{interactive: true, agent: "claude"}`.

| Method          | Mapping                                                                                                                                                                                                                                                                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `model`         | `cheap` → `haiku`, `default` → `sonnet`, `deep` → `opus`; each overridable in `models.<tier>`                                                                                                                                                                                                                                  |
| `launch`        | Interactive: `claude --bg --name <name> --model <model> <permission_argv…> -- <prompt>`. Unattended: `claude -p <prompt> --model <model> --output-format <text\|json> --permission-prompts none <permission_argv…>`. A prompt over 8 000 characters goes on `stdin` instead                                                    |
| `permissions`   | Launch form: `settings.json` with `permissions.allow/deny/ask`, plus `mcp.json` holding only the `plexus` server and `--strict-mcp-config --mcp-config` when other MCP servers are denied. Folder form: the same rules at `.claude/settings.local.json`, with `mcp__<server>` denies for the servers named in `~/.claude.json` |
| `installSkills` | Not built yet (RC-2); answers `unsupported`                                                                                                                                                                                                                                                                                    |

Config (`config.schema.json`): `claude_bin` (default `claude`) and `models`.

## Permission rules

Folder paths are root-anchored: `/Users/alice/data` becomes `//Users/alice/data` and `C:\Users\alice\data` becomes `//c/Users/alice/data`. The form depends only on the path given, not on the platform the plugin runs on.

| Policy rule         | Claude Code rule                                                                                                                      | `unmapped` note                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shell: [a, b]`     | `Bash(a b:*)`                                                                                                                         | `prefix only`                                                                                                                                                  |
| `read_secret_store` | `Bash(…:*)` for `security`, `secret-tool` and `cmdkey`                                                                                | `prefix only`                                                                                                                                                  |
| `write: <glob>`     | `Edit(<root>/<glob>)` (covers the `Write` tool too)                                                                                   | `file tools only`                                                                                                                                              |
| `read: <glob>`      | `Read(<root>/<glob>)`                                                                                                                 | `file tools only`                                                                                                                                              |
| `mcp: <name>`       | `mcp__<name>`                                                                                                                         |                                                                                                                                                                |
| `mcp: "*"`, deny    | Launch: `--strict-mcp-config`; folder: `mcp__<server>` per known server and `mcp__plugin_<plugin>_<server>` per enabled plugin server | `folder form denies only servers named in ~/.claude.json and enabled plugins; claude.ai connector servers and servers Claude Code adds itself are not covered` |
| `mcp: "*"`, ask     | Nothing; Claude Code asks                                                                                                             |                                                                                                                                                                |

Every role is allowed the Plexus CLI (`Bash(<plexus_command>:*)`), `mcp__plexus` and `mcp__plugin_plexus_plexus`. Roles `poll` and `reviewer` are also allowed `Read`, `Glob` and `Grep` (and, for `poll`, the `allow_mcp` tools), are denied `Edit(//**)`, and get no policy `allow`: such a rule is listed in `unmapped`. A rule that is both denied and allowed or asked is written only as a deny.

## Tests

`npx plexus-plugin-testkit packages/plexus/plugins/runtime-claude-code` runs the contract kit with `test/config.yaml`, `test/secrets.yaml` and `test/scenarios.yaml`. The R5 scenarios give the expected settings for every role, for Windows folder paths, and for a policy where a deny and an allow cover the same path. R7 and R8 fail until RC-2 builds `installSkills`. Unit tests are in `packages/plexus/test/plugins/runtime-claude-code/`.
