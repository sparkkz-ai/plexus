# Example: host-orca (v1)

Behaviour: host.md 6. Files: `plexus-extension.yaml`, `config.schema.json`, `fragments/worker.md` (the worker's completion step, which `completion_push: true` relies on), and `src/index.js` (not shown; every command goes through `ctx.exec`).

`describe` capabilities: `{spawn: "cli", wake: "live", completion_push: true, runtime_launch: "agent", runtimes: ["claude-code"]}`.

| Method | Orca commands (host.md 6) |
|---|---|
| `spawn` | `orca worktree create … --no-parent` (`new_worktree` only), write `folder_files`, `orca orchestration worker-start … --json`, `run-use` when `takeover_of` |
| `send` | `orca agent show` and `orca agent send --id orca_session_id:<data.chat>` for a chat worker; otherwise, or when Orca refuses a terminal agent, `orca orchestration send --to dispatch:<id>` |
| `release` | `worker-list`, then `worker-release`, or `worker-abandon` when children must be kept; `orca worktree rm` without `--force` |
| `list` | `orca orchestration worker-list --json` |
| `whoami` | `ORCA_AGENT_SESSION_ID`, `ORCA_TERMINAL_HANDLE` |

Contract tests that must pass: A1 to A5, P1 to P11, H1 to H11, M1 to M12.

Fixtures (`test/fixtures/host-orca/exec.json`): a `worker-start --json` receipt; `worker-list` with one running session, one exited, and one parent with a live child (H7); `orca worktree create` output; `send` success and an unknown-dispatch error (H5). Scenario for H11: `takeover_of` with `data.run: run_77` expects `run-use --id run_77`.
