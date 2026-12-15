# Action lifecycle and approval

An action is drafted, submitted, approved by whoever the outlet's effective mode names, and sent by the server in the same step as the approval. Any edit returns it to `draft`. A failed send waits for the user's Retry or Discard.

## States

```
                outbox.draft [V1-V3]
 (none) ------------------------------> draft --------discard--------> discarded
                                         | ^ ^
                          submit [V3]    | | | edit
                                         v | |
              +---[mode auto]------- submitted ------reject-------> rejected
              |                          |  awaiting: user | reviewer    |
              |      approve | approveFromChat [steps 1-4]               | edit -> draft
              v                          v                               | discard -> discarded
           sending <---------------------+
            |    \
        ok  |     \ not ok | timeout | crashed | interrupted
            v      v
          sent   failed ---retry (user) [steps 1-4]---> sending
                   |
                   +---discard (user)---> discarded
```

`sent` and `discarded` are terminal. `awaiting` is `user` or `reviewer` exactly while the action is `submitted`. A transition not drawn is refused `conflict`. The server discards a draft nobody submits (see "Draft clean-up").

## Commands

| Command | Effect | From | To | Notes |
|---|---|---|---|---|
| `outbox.draft {job?, integration, action, target, content, summary}` | local | — | draft | V1–V3. Records `drafted_by` = the caller's actor. |
| `outbox.edit {id, target?, content?, summary?, expect_rev?}` | local | draft, submitted, rejected | draft | V1–V3 again. Recomputes `content_sha256`; clears `approval`, `awaiting`, `review_session` and `rejection`; ends any reviewer session and revokes its token. |
| `outbox.submit {id}` | local | draft | submitted, or sending under auto | V3 again. Fixes `policy` (the mode now) on the action. |
| `outbox.approve {id, content_sha256, note?}` | review | submitted | sending | Approval step below. |
| `outbox.reject {id, note}` | review | submitted | rejected | Records `rejection {by, at, note}`; ends any reviewer session. |
| `outbox.approveFromChat {id, content_sha256, words}` | local, agent only | submitted | sending | Chat rules below. |
| `outbox.retry {id, content_sha256}` | user | failed | sending | A new approval; the old one stays in `actions_log`. |
| `outbox.discard {id, reason?}` | local; user only from `failed` | draft, submitted, rejected, failed | discarded | Ends any reviewer session. |

A failed action is retried or discarded, never edited: its outcome may be unknown (a send that timed out), so its content must not change under it.

Validation:

| # | Check | Refusal |
|---|---|---|
| V1 | The integration plugin is enabled and `ready`, and declares the action in `actions.list` | Not enabled or not ready: `unavailable`. Action not declared: `not_found`. |
| V2 | `target` and `content` validate against the action's `target_schema` and `content_schema` | `invalid`, with `details.errors` |
| V3 | The plugin's `actions.validate(draft)` returns `ok: true` | Mapped by the plugin specification's rule (README section 4.3), with `details.plugin_code` and `details.reason` |

A refused `outbox.draft` stores nothing. After V3, `actions.preview` supplies `preview`; a preview failure stores the action with `preview: null`.

## Content hash

`content_sha256` is defined by the API specification (README section 3): SHA-256 of the RFC 8785 canonical JSON of `{integration, action, target, content}`. The server computes it at draft and on every edit. Approvers send the hash of what they were shown.

## Effective mode

The mode for `(integration, action)` is `send_policy.<integration>.actions.<action>`, else `send_policy.<integration>.mode`, else `ask` (data `config.md` section 2). At submit only, when that mode is not `auto` and a rule of `send_policy.<integration>.auto_when` matches the action (data `config.md` section 2), the mode at submit is `auto` and the approval records the rule's name as `rule`. Rules are not read at approval: an action already `submitted` is not released by a rule added later. When an action stays `submitted` at submit, the `actions_log` entry of that transition records `auto_skipped`: for each rule whose `action` and `target` matched but which did not apply, `{rule, reason}`, where `reason` names the first failing test (`jobs`, `until` or a `require` condition and why it failed, for example `require plexus_worktree not met: no worktree row for branch iter/x and job plexus-dev`). Rules whose `action` or `target` did not match are not listed. `outbox.show` returns it as `auto_skipped` while the action is `submitted`, and an empty list otherwise.

`policy` on the action is the mode at submit. At every approval call the **effective mode** is the stricter of `policy` and the current mode, in the order `ask` (strictest), `review`, `auto`. A policy loosened after submit therefore never loosens a pending action; a policy tightened after submit applies at once.

| Mode at submit | Result of submit |
|---|---|
| ask | `submitted`, `awaiting: user`. A needs-you `approval` item appears. |
| review | `submitted`, `awaiting: reviewer`. The review flow starts. |
| auto | Approval `{by: policy, via: auto, content_sha256}` is recorded, with `rule: <name>` when an `auto_when` rule matched, and the send runs in the same call. The result is `sent` or `failed`. |

When the effective mode becomes `ask` while `awaiting: reviewer` (the user tightened the outlet), the server sets `awaiting: user` and ends the reviewer session in the same transaction as the policy change.

`send_policy.<integration>.chat_approval` is read from the current config at the time of the call.

## Approval step

`outbox.approve`, `outbox.approveFromChat` and `outbox.retry` share these steps. Steps 1–4 must all pass before step 5. A refusal in steps 1–4 changes nothing, except step 4.

| # | Step | Refusal |
|---|---|---|
| 1 | State is `submitted` (`failed` for retry). | `conflict` |
| 2 | Caller allowed (table below). | `forbidden` |
| 3 | `content_sha256` equals the stored hash. | `conflict`, `details.current` |
| 4 | V1 and V3 run again. | V1: `unavailable`, action unchanged. V3: the action moves to `failed` with `error {code: "invalid", reason}`; the call returns state `failed`. |
| 5 | One transaction: record `approval {by, reviewer, via, at, content_sha256, session, words, note}`, append `actions_log`, state `sending`. | — |
| 6 | Call `actions.send` with the plugin's timeout for the action. | — |
| 7 | One transaction: `sent` with `result`, or `failed` with `error {code, reason}`. Send the drafter notice below. | — |
| 8 | Reply with the final state. | — |

Who may approve:

| Caller | Allowed when |
|---|---|
| User credential (cookie or tray token) | Any effective mode. `via` is `dashboard` for the cookie, `tray` for the user token. |
| Reviewer credential | Effective mode is `review`, the action's `review_session` is the caller's session, and the action's `drafted_by` is not the caller's session. `via: review`, `by: reviewer` with the reviewer's name. |
| Agent credential, `outbox.approveFromChat` | Chat rules below. |
| Agent credential, `outbox.approve` or `outbox.retry` | Never (effect class). |

A send that times out records `error {code: "timeout", reason: "no answer within <n> s; the result is unknown, check the target before Retry"}`. A plugin crash during the send records `error {code: "crashed"}`. The server never sends a failed action again except by `outbox.retry`.

## Review flow

```
 submit [review] --> start reviewer --spawn ok--> awaiting: reviewer --approve--> sending
                          |                            |      \--reject--> rejected
                          | reviewer unknown,           |
                          | spawn fails,                | decision timeout | reviewer session ends
                          | host spawn not cli          | effective mode becomes ask
                          v                            v
                   awaiting: user <--------------------+
```

| Rule | Value |
|---|---|
| Reviewer | `send_policy.<integration>.reviewer`, naming an entry in `reviewers` (`{skill, tier}`). An unknown name is a config error (doctor `review_config`); at submit it gives `awaiting: user`. |
| Start | The server starts the session itself: role `reviewer`, the reviewer's tier, placement in the OS cache folder, `report_to: user`, through the host plugin's `spawn`. Host `spawn` other than `cli`: `awaiting: user` at once. |
| Credential | A new reviewer token (`pxr_`), passed as `PLEXUS_TOKEN`. It is bound to the session and the action (auth.md). |
| Prompt | Fixed text: run `plexus role reviewer`, then decide action `<id>`. It carries the summary, integration, action, target as JSON, the preview, the content inside `<external source="action" id="<id>">…</external>`, and `content_sha256`. |
| Timeout | `review.decision_timeout_minutes` (30) after spawn, applied by `core:timers`: `awaiting: user`. The action is not sent. |
| End | After an approve, a reject, a timeout, a user decision, an edit, a discard or the effective mode becoming `ask`, the server revokes the reviewer token and releases the session. |

A server restart does not end a review. The reviewer session keeps its token; `core:timers` applies the timeout from the recorded spawn time.

The user may approve, reject, edit or discard at any time while the action is `submitted`, in any mode.

## Chat approval

`outbox.approveFromChat {id, content_sha256, words}` passes step 2 only when all hold:

1. The caller presents a session token whose session holds the `orchestrator` lease, or the `job_orchestrator:<job>` lease for the action's job; or is a `live` `worker` session of the action's job whose run has `mode: interactive` (read from `run.json`). A worker of a standard or yolo run, a worker of another job, and an ended session do not qualify.
2. `send_policy.<integration>.chat_approval` is `true` now.
3. The effective mode is `ask`; otherwise `conflict`.
4. `words` is 1–500 characters: the user's words that approved it.

Otherwise `forbidden`. The approval records `{by: user, via: chat, words, session}`. When chat approval is off, the coordinator tells the user to approve in the dashboard or tray, where the action already appears in needs-you.

## Draft clean-up

A draft is not user-facing: no dashboard list or count shows one (UX `inbox-outbox.md` §2). `outbox.list` returns drafts to any caller that names `draft` in `state`, and to a caller that gives no `state`. The server discards a draft, actor `server`, `note` "Never submitted", in either case:

- Its drafting session ends (`done` then reconciled, `session.release`, or `lost` for longer than `sessions.lost_after`): in the same transaction that ends the session. A session that is `lost` has not ended and keeps its drafts, because it can return to `live`.
- It has not changed for longer than `outbox.draft_ttl_hours` (config.md, default 24) and its drafting session is not `starting`, `live` or `lost`. `core:retention` checks this each run. A draft whose `drafted_by` is not a session is discarded by this rule alone.

Each discard records `action.state` and an `actions_log` row, and sends the drafter `notice` below. The discarded action appears in the Closed group like one discarded by hand.

## Messages to the drafter

The **drafter box** is `session:<drafted_by>` while that session is `starting`, `live` or `lost`; otherwise the role box of the action's job (`role:job_orchestrator:<job>`) if the job has a job orchestrator lease, else `role:orchestrator`.

| Change | `notice` to the drafter box, `action` set, `data` |
|---|---|
| sent | `{state: sent, url?}` |
| failed | `{state: failed, error}` |
| rejected | `{state: rejected, note}` |
| approved with a `note` | `{state: sending, note}` |
| discarded by the server (draft clean-up) | `{state: discarded, note: "Never submitted"}` |

The snapshot `actions/<yyyy-mm>/<id>.md` is rewritten after every state change.

## Events

Every transition records one `action.state {action_id, integration, action, from, to, policy?, awaiting?, url?, error?}` event and one `actions_log` row. A change of `awaiting` alone records `action.state` with `from` equal to `to`.

## Worked example

A worker drafts a PR comment on outlet `github`, policy `{mode: ask, actions: {comment: review}, reviewer: code-reviewer}`.

1. `outbox.draft {job: node22, integration: github, action: comment, target: {repo: example-org/app, number: 412}, content: "CI passes on Node 22."}` → state `draft`, `content_sha256: "c1d2…"`.
2. `outbox.submit` → mode `review` is fixed as `policy`; the server starts reviewer session S9 with a `pxr_` token; `awaiting: reviewer`.
3. S9 calls `outbox.approve {id, content_sha256: "c1d2…"}`. Steps 1–4 pass. Approval `{by: reviewer, reviewer: code-reviewer, via: review, session: S9, content_sha256: "c1d2…"}`. Send returns a URL. State `sent`. S9 is released and its token revoked. The worker's box gets a `notice` with `data: {state: sent, url}`.

Had the user changed `github.actions.comment` to `ask` before step 3, the action would have moved to `awaiting: user`, S9 would have been released, and its approve would have been refused `forbidden`.

## Acceptance scenarios

AC-01. Given a draft whose target fails the action's `target_schema`, then `outbox.draft` is refused `invalid` and no action exists.
AC-02. Given an ask outlet, when a draft is submitted, then it is `submitted` with `awaiting: user` and `policy: ask`.
AC-03. Given a submitted ask action, when the user approves with the current hash, then `send` is called once, the state is `sent`, and the snapshot records `approval.by: user`.
AC-04. Given a submitted action, when it is edited, then it is `draft` with `approval` and `awaiting` null and a new `content_sha256`.
AC-05. Given a rejected action, when it is edited, then it is `draft` and `rejection` is null.
AC-06. Given a failed action, when `outbox.edit` is called, then it is refused `conflict`.
AC-07. Given an outlet with `chat_approval: true` and an ask action, when the orchestrator lease holder calls `outbox.approveFromChat` with the current hash and words "send it", then it is sent and the approval is `{by: user, via: chat, words: "send it", session: <caller>}`.
AC-08. Given an outlet with `chat_approval: true` and an action whose effective mode is `review`, when the lease holder calls `outbox.approveFromChat`, then it is refused `conflict`.
AC-09. Given an auto outlet, when a valid draft is submitted, then `send` is called in the same call and the approval is `{by: policy, via: auto}`.
AC-10. Given a review outlet, when an action is submitted, then a reviewer session is started with a `pxr_` token, and the prompt holds the content inside an `<external>` envelope and the hash.
AC-11. Given a reviewing action, when the reviewer approves with the current hash, then it is sent, the approval names the reviewer and its session, and afterwards the reviewer token is refused.
AC-12. Given a reviewer token for action A, when it approves action B, then it is refused `forbidden`.
AC-13. Given a reviewing action and no decision for 30 minutes, then it is `awaiting: user`, it is not sent, and the reviewer session is released.
AC-14. Given a reviewing action, when the user rejects it, then it is `rejected`, the drafter box has a `notice` with the note, and the reviewer is released.
AC-15. Given a review outlet whose host has `spawn: agent-tool`, when an action is submitted, then it is `awaiting: user` and no session is started.
AC-16. Given a reviewing action and a server restart, then after start-up the action is still `awaiting: reviewer` and the reviewer token still authenticates.
AC-17. Given a send returning `{ok: false, code: "rate_limited"}`, then the action is `failed` with that code, the drafter box has a `notice`, and no further `send` happens until the user calls `outbox.retry` with the current hash.
AC-18. Given a send that does not answer within its timeout, then the action is `failed` with code `timeout`.
AC-19. Given an action submitted under `review`, when the outlet is changed to `auto` before the reviewer decides, then the effective mode stays `review` and the reviewer may still approve.
AC-20. Given an action submitted under `review`, when the outlet is changed to `ask`, then the action is `awaiting: user`, the reviewer session is released, and its approve is refused.
AC-21. Given an action submitted under `ask`, when the outlet is changed to `auto`, then the action is not sent until the user approves.
AC-22. Given a submitted action, when the user approves with a note, then it is sent and the drafter box has a `notice` with the note.
AC-23. Given a discarded action, then every later command on it except reads is refused `conflict`.
AC-24. Given a failed action, when a session calls `outbox.discard`, then it is refused `forbidden`; when the user does, then it is `discarded`.
AC-25. Given any approval, then `actions_log` and the committed snapshot both hold the approval with its `content_sha256`.
AC-26. Given an approval where step 4's `actions.validate` fails, then the action is `failed` with code `invalid` and `send` is not called.
AC-27. Given an approval where the integration plugin is `disabled`, then the call is refused `unavailable` and the action stays `submitted`.
AC-28. Given a draft for a disabled integration, then `outbox.draft` is refused `unavailable` and no action exists.
AC-29. Given an ask outlet with an `auto_when` rule `push-own-branch` for `push` with target globs `repo: [example-org/*]`, `branch: [iter/*, fix/**]`, when a push to `example-org/app` branch `iter/x` is submitted, then `send` is called in the same call, `policy` is `auto`, and the approval is `{by: policy, via: auto, rule: push-own-branch}` in the action view, `actions_log` and the snapshot.
AC-30. Given the rule of AC-29, when a push to branch `main`, to repo `other-org/app` or to branch `iter/a/b`, or a `comment`, is submitted, then it is `submitted` with `awaiting: user` and `policy: ask`.
AC-31. Given a rule with `jobs: [plexus-dev]` and `until`, when actions of job `plexus-dev`, of another job and of no job are submitted before `until`, then only the first is sent; after `until`, an action of job `plexus-dev` is `submitted`.
AC-32. Given a rule whose `target` names a field the action's target lacks, when the action is submitted, then it is `submitted`.
AC-33. Given an outlet with `mode: auto` and a matching rule, when an action is submitted, then it is sent with the approval's `rule` null; given `mode: review` and `actions.push: ask` with a matching rule, then a push is sent as `auto` with the rule recorded.
AC-34. Given an action `submitted` under `ask`, when a matching rule is added, then the action stays `submitted` and is sent only on the user's approval, with the approval's `rule` null.
AC-35. Given an ask outlet with the rule of AC-29 and `require: [plexus_worktree]`, and a `worktrees` row of job `plexus-dev` for branch `iter/x`, when a push of job `plexus-dev` whose target `worktree` resolves to that row's path is submitted, then it is sent with the rule recorded; a push of another job, to another branch, from a removed or unknown worktree, without `worktree`, or of no job is `submitted` with `awaiting: user`.
AC-36. Given an ask outlet with a rule for the pull request action (`target: {base: [main]}`) with `require: [pushed_by_job]`, when a PR of job `plexus-dev` is submitted before any `sent` push of that job to its `repo` and `head` (none, or one only `submitted`), then it is `submitted`; after such a push is sent, it is sent with the rule recorded, while a PR of another job, another head, another repo or no job is `submitted`. A push rule with the same condition sends a later push to that branch and not a push to another branch.
AC-37. Given an ask outlet with rules that match a push's action and target but fail on `require`, on `jobs` and on `until`, and rules of another action or target, when the push is submitted, then it is `submitted` and `outbox.show` returns `auto_skipped` with one `{rule, reason}` for each of the first three, in rule order, and none for the others; a sent action, or an outlet without matching rules, has an empty `auto_skipped`.
AC-38. Given a draft by a live session, when the session is released, then the draft is `discarded` with `actor: server` and note "Never submitted", and the job's box has a `notice` with `data: {state: discarded, note: "Never submitted"}`.
AC-39. Given a draft by a session, when the session ends by `session.done` and the reconcile, or by `lost_after`, then the draft is `discarded`; given the session is `lost` and not ended, then the draft stays `draft`.
AC-40. Given a draft older than `outbox.draft_ttl_hours` by an ended session, when `core:retention` runs, then it is `discarded`; given a draft of the same age by a `live` session, or a younger draft, then it stays `draft`.
