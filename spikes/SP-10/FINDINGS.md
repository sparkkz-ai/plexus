# SP-10 Findings: how `host-orca` tracks a woken worker

Orca 1.4.284, macOS, 2026-12-03. Raw calls: `calls.jsonl`. Workers were claude haiku/sonnet in a scratch worktree and run; all were stopped and released, and the worktree, terminal and branch removed.

## Summary

| # | Question | Answer |
|---|---|---|
| 1 | Stable id for a structured worker? | **Yes.** The `worker-start` receipt (with `--full`) and `worker-show --full` carry `effects[kind=terminal].sessionId`, which is the `orca_session_id`. It equals `agent list` `orcaSessionId`. `worker-show` also gives `dispatch.processIncarnation: structured:<sessionId>`. |
| 1b | Does the old dispatch link to its follow-up? | **Yes.** `worker-show --dispatch <old>` returns `handedOnTo: <new dispatchId>` (even in the concise view). The new dispatch has `followUpOf: <old>` and the same `agentTerminalHandle`. |
| 2 | `send --to orca_session_id:<id>` to a settled worker | Wakes it **in place**: no new dispatch, the original dispatch stays `succeeded/completed`, `liveness: live`, `agentTerminalHandle` intact. The reply took under 30 s. The result is only `{messageId}`. |
| 2b | `send --to dispatch:<id>` | Mid-task (dispatch `dispatched`, never sent `worker_done`): delivered in place, no follow-up, same dispatch stays `live`. After the worker sent `worker_done` (dispatch `completed`): a **follow-up** dispatch is created (`--full` shows `dispatchId`, `mode: terminal`, `reused_terminal`); the old dispatch becomes `unverifiable`/`exited`. |
| 3 | `agent list` / `agent show` | Lists structured workers (and every other chat) with `orcaSessionId`, `title` (the worker's task title), `state` (`working`/`done`), `lastAssistantMessage`. It has no dispatch id and no terminal handle. The session id is unchanged across a follow-up. |
| 4 | Release old vs new | `worker-release` on the **old** dispatch of a handed-on worker is a no-op: `state: retained, reason: ownership_transferred, processAction: none`. Release (after `worker-stop` when not settled) on the **new** dispatch closes the terminal; afterwards the old row also reads `exited`. |
| 5 | Settled vs mid-task | A worker that never sends `worker_done` (a haiku worker given only "reply ready") stays `dispatched` for ever, so `send` to it never forks. Only a worker that reported `worker_done` forks on the next `send` to its dispatch. |
| 6 | Does the core misbehave on a stale ref? | Not for `idle`. `core/sessions/lifecycle.js` `reconcile` treats any listed liveness other than `exited` as present. A session goes `lost` only when its ref id is absent from `list` or `exited` for 2 passes. |

## Consequences for Option A (dispatch ids)

- The reconcile risk is real but narrow. The old dispatch is `exited` once the follow-up is released, and `worker-list` may stop listing a released dispatch. A woken then released worker could therefore flip a still-`live` core session to `lost` through the stale `ref.id`. Today the stale id reads `idle` while the worker lives, so no wrong action; a `running` state is never shown.
- `release` with the stale `ref.id` silently does nothing (`ownership_transferred`), leaving the terminal and worktree open. This is a leak, and it is worse than the `list` problem.

## Options

- **A (as built).** Cheapest; leaks on release after a wake.
- **B (session id).** `ref.id = orca_session_id`. `send --to orca_session_id:` wakes in place and never forks, so the id never goes stale and no new dispatch appears. `list` can use `agent list` for live `working`/`done` state. Costs: `worker-release`, `worker-stop` and `worker-show` still need a dispatch id, and `agent list` has no dispatch link, so the plugin must keep `ref.data.dispatch` anyway. The spec change is large (identity, list, release, whoami, takeover). It also bypasses Orca's task ledger, so the task stays `succeeded` while the worker works.
- **C (follow `handedOnTo`).** Keep `ref.id` = original dispatch id and `ref.data.handle`. In `send`, `release`, `stop` and `list`, resolve the current dispatch: `worker-show` the ref id, follow `handedOnTo` until it is absent. No in-memory state and it survives restarts, because Orca holds the chain. `list` shows one row per original ref id with liveness taken from the head of the chain (`worker-list --full` rows carry `resource.originDispatchId`/`ownerDispatchId`/`priorOwnerDispatchIds`). Keeps the spec's identity rule (`ref.id` = first dispatch id), changing only how the plugin resolves it. Cost: one extra `worker-show` per call, and a plugin-only change (plus `host.md` section 6 wording).

## Recommendation

**Option C.** It fixes the leak and the `running` display with a plugin-local change, keeps the core and the stored `ref` unchanged, and uses a link Orca provides. As a side benefit, sending by `orca_session_id` could replace `dispatch:` for `send` only (in place, no fork) if the fork turns out to be unwanted; this is a separate decision. Needs an SCR (class B, owner decides) and item HO-3 at deep review.

Open for HO-3: chain depth greater than 1 (a second wake after the first fork: expected to hand on again, not run); `list` rows after the old dispatch is released and pruned; behaviour when `handedOnTo` points at a stopped dispatch.
