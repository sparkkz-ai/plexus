# Example: host-claude-code (v1)

Behaviour: host.md 7. Capabilities `{spawn: "cli", wake: "live", completion_push: false, runtime_launch: "argv", runtimes: ["claude-code"]}`.

| Method | Mechanism |
|---|---|
| `spawn` | `git worktree add -b` (`new_worktree` only), then run `runtime.argv` (`claude --bg …`) in the placement folder; the printed id is `ref.id` |
| `send` | Write the text to the socket named in `~/.claude/sessions/<pid>.json` for `ref.id` |
| `release` | `claude stop <id>`; `git worktree remove` without `--force` |
| `list` | `claude agents --all --json` and the session records |
| `whoami` | First ancestor pid with a session record |

Contract tests that must pass: A1 to A5, P1 to P11 (P6 and P7 may report skipped), H1 to H3 and H5 to H10 (H4 skipped: `folder_files` apply only with `runtime_launch: agent`; H11 skipped: no host-side routing), M1 to M12.

Fixtures: `exec.json` with `claude --bg` output, `claude agents --json`, `claude stop`; a sessions folder fixture with two records, one whose pid is gone (H9 `exited`); a socket fixture that records written lines (H5 and the send path).
