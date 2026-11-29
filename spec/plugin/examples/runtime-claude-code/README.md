# Example: runtime-claude-code (v1)

Behaviour: runtime.md 6. Capabilities `{interactive: true, agent: "claude"}`.

| Method | Mapping |
|---|---|
| `model` | `haiku`, `sonnet`, `opus`, overridable in `models` |
| `launch` | `claude --bg --name … -- …` (interactive) or `claude -p … --output-format … --permission-prompts none`; prompt on stdin above 8 000 characters |
| `permissions` | `settings.json` with `permissions.allow/deny/ask` (workspace allows, config-folder and server-owned denies, `agent.token` read deny, `plexus` client-command denies), `mcp.json`, `--settings`, `--strict-mcp-config`; folder form `.claude/settings.local.json` |
| `installSkills` | Local marketplace `plexus-local` with plugin `plexus` in `PLEXUS_PLUGIN_DIR`, registered with `claude plugin marketplace add` and `claude plugin install` |

Contract tests that must pass: A1 to A5, P1 to P11, R1 to R8, M1 to M12.

Scenarios: the expected Claude Code rule for each v1 policy rule and each role (R5), with every `shell` rule also expected in `unmapped` ("prefix only") and every `write` and `read` rule in `unmapped` ("file tools only"); `exec.json` with the `claude plugin` commands for a first install, an update with one skill removed (R7) and an uninstall (R8).
