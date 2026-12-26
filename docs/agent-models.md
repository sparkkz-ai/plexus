# Models for build agents

Coordinators map a tier to a model when starting a session. The agent runtime and model ids depend on the machine; use the table for the platform you are on. In the iteration phase the usual worker is a sub-agent (Sonnet class) started by the coordinator with a written brief, and reviews and design work use the `deep` tier.

| Tier | Use for | Avoid for |
|---|---|---|
| cheap | Small, routine changes | Any item touching credentials, approval, permission files or concurrency |
| default | Ordinary changes; documentation reviews | Reviews of code |
| deep | Large or risky changes; every code review; anything a lower tier failed twice | Routine work a lower tier passes |

## On Windows: OpenCode with OpenRouter

All three tiers run in the `opencode` agent (version 2): the coordinator starts a worker with `--agent opencode --model <model id>`. Model ids use opencode's `provider/model` form.

| Tier | Model | Cost note | Context notes |
|---|---|---|---|
| cheap | `openai/gpt-6-luna` | Lowest cost; not yet measured | Not yet measured; keep read lists short |
| default | `google/gemini-3.8-flash` | Mid cost; not yet measured | Not yet measured |
| deep | `google/gemini-4-carbon` | Highest cost; not yet measured | Not yet measured |

## On macOS: GitHub Copilot

All three tiers run in the `copilot` agent. Use low-complexity work (summaries, file analysis, search) on `claude-haiku-4.5`.

| Tier | Preferred model | Cost note | Context notes |
|---|---|---|---|
| low (summaries, analysis, search) | `claude-haiku-4.5` | Not yet measured | Not yet measured |
| cheap | `claude-sonnet-5.5` | Not yet measured | Not yet measured |
| default | `claude-sonnet-5.5` | Not yet measured | Not yet measured |
| deep | `claude-opus-5.5` | Not yet measured | Not yet measured |

### Setting the model (tested 2026-12-01)

Orca rejects `--model` for `copilot` (`worker-start` and `agent launch` both fail with "does not support launch-time model selection"). A structured worker (`worker-start --agent copilot`, the default) runs `copilot --acp`; Orca sets its model itself to `claude-opus-5.5`, effort `medium`, ignoring `~/.copilot/settings.json`. Do not use that path unless Opus is what you want.

For any other model, start a terminal-surface agent, switch its model with `/model`, then dispatch to it:

1. `orca agent launch --agent copilot --surface terminal --worktree <selector> --json` and note `outcome.handle`. It starts on the settings default, `claude-sonnet-5.5`, with `--yolo` (Orca's `agentDefaultArgs.copilot`), so there is no trust or approval prompt.
2. If the tier is not Sonnet: `orca terminal send --terminal <handle> --text "/model <model id>" --enter`. Copilot prints "Model changed from … to …"; check the footer with `orca terminal read --terminal <handle>`.
3. `orca orchestration worker-start --environment local --spec-file <spec> --terminal <handle>`. Pass no `--agent`, `--model` or `--worktree`: Orca refuses `--agent` and `--model` with `--terminal`, and without `--worktree` it uses the terminal's own workspace.

The worker then reports with `worker_done` as usual. A terminal worker is one long-lived conversation, so use a fresh terminal for each task and close it afterwards (`orca terminal close --terminal <handle>`). Do not use `launch --model`, `terminal create --command "copilot --model …"` (needs a trust answer and per-command approvals), or a `/model` message sent as task text to a structured worker (it is passed as text, not run).

The `Assisted-by:` trailer names the model the worker actually ran on; confirm it from the terminal footer or the worker's own report.

Record measured cost and context limits per tier here.
