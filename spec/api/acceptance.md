# Acceptance tests

Each test is written to be one `node:test` case against a temporary data folder and config folder, the real server and the fake plugins (`host-fake`, `runtime-fake`, `integration-fake`). "Agent" means a request with the agent file token; "session S" a request with session S's token; "reviewer" and "user" a request with that credential. Unless stated, requests carry `Host: 127.0.0.1:<port>` and `X-Plexus-Client: other`.

## Registry

| # | Given / when | Then |
|---|---|---|
| R1 | `node tools/render.mjs` runs | It exits 0: names, CLI paths and MCP tool names are unique, error codes are known, every example input validates. |
| R2 | For every command, call `invoke` with an input missing one required arg | `usage`, with `details.errors[0].path` naming the arg; no event appended. |
| R3 | For every command, call it with an unknown top-level arg | `usage`. |
| R4 | A command fails at step 6 (e.g. `job.move` to done without outcome) | No event appended; global `rev` unchanged; no git commit. |
| R5 | Each write command in `README.md` 4.3 succeeds | Global `rev` grows by the number of events the command appended, all in one transaction; the events of that `rev` have the types the table names, and every type is in the data catalogue. |
| R6 | `registry.list` as agent, reviewer, user | Agent sees read + local + `outbox.approveFromChat`; reviewer sees read + `outbox.approve` + `outbox.reject`; user sees all except `client` and `outbox.approveFromChat`. |

## Credentials and checks

| # | Given / when | Then |
|---|---|---|
| C1 | Agent and session S call each `user` and each `review` command | 403 `forbidden` for every one; no state change. |
| C2 | Reviewer calls each `local` command and `policy.set` | 403 `forbidden`. |
| C3 | No `Authorization` and no cookie on `/api/q/job.list` | 401 `forbidden`. |
| C4 | `Authorization: Bearer pxa_` + 43 random characters | 401 `forbidden`. |
| C5 | `session.start` worker W, then `auth.whoami` with the `PLEXUS_TOKEN` that `host-fake` received | `credential: agent`, `session.id` = W. The token appears in no result, event or log line. |
| C6 | Reviewer approves an action whose `review_session` is a different session | 403. |
| C7 | Reviewer approves an action its own session drafted | 403. |
| C8 | Session holding the orchestrator lease calls `outbox.approveFromChat` on an outlet with `chat_approval: false` | 403; action stays `submitted`. |
| C9 | Same, with `chat_approval: true`, correct hash, words "send it" | Action `sent`; approval `{by: user, via: chat, words: "send it", session: <caller>}`. |
| C10 | `outbox.approveFromChat` by the user, by the agent file token, and by a worker session that holds no lease | 403 for each. |
| C11 | Session S `mail.send` with a body claiming to be from the user | The stored message has `from: "session:<S>"`, never `user`. |
| C12 | Session S `mail.send` kind `chat`, `request` or `worker_done` | 403. |
| C13 | Poll session P for source `pack/feed` calls `job.log`; then `inbox.add` for `pack/feed`; then `inbox.add` for `pack/other` | 403; success; 403. |
| C14 | Session S is released, then calls `job.log` with its old token | 401. |
| C15 | Agent file token calls `session.done`, `session.takeover`, `state.set` and `inbox.add` | 403 for each. |
| C16 | `session.register` orchestrator with the file token | Result has `token` starting `pxa_`; `auth.whoami` with it names the new session. A second `session.register` for the same host ref revokes the first token (401). |
| C17 | Worker session calls `state.set` | 403; as the orchestrator lease holder it succeeds and returns a 16-hex `rev`. |

## HTTP

| # | Given / when | Then |
|---|---|---|
| H1 | `Host: evil.example:7420` | 403. |
| H2 | `Origin: http://evil.example` on a user-cookie POST | 403. |
| H3 | `POST /api/cmd/job.log` with a valid cookie and no `X-Plexus-Client` | 403. |
| H4 | Cookie-authenticated POST with no `Origin` | 403. |
| H5 | Any response | No `Access-Control-Allow-Origin` header; `Cache-Control: no-store`; `X-Plexus-Request-Id` is a ULID. |
| H6 | `GET /api/q/job.list?status=%5B%22active%22%5D&limit=2` | 200; at most 2 items, all `active`. |
| H7 | `POST /api/q/job.move` | 404 `not_found`. |
| H8 | Body of 5 MB + 1 byte | 413, code `usage`. |
| H9 | Each error code produced | HTTP status and CLI exit match `README.md` 1.3. |

## Revisions, pagination, idempotency, hashes

| # | Given / when | Then |
|---|---|---|
| V1 | `job.setSection` with an `expect_rev` from before another change | 409, `details.current_rev` = current; section unchanged. |
| V2 | Two `job.setSection` calls to different sections, no `expect_rev`, interleaved | Both texts present. |
| V3 | `job.list` over 120 jobs with `limit: 50`, following `next_cursor` | 3 pages; 120 distinct ids; last `next_cursor` null. |
| V4 | A malformed `cursor` | `usage`. |
| V5 | `job.create` twice with the same id | Second is `conflict`; one job exists. |
| V6 | `inbox.add` twice with the same source and key and the same fields | One item; second result `created: false`; no new item event. |
| V7 | The test vector in `README.md` 3 | The server's `content_sha256` equals `295b0256…3944`; the action's `canonical` equals the JCS line. |
| V8 | A draft is submitted, edited, then submitted again; the user approves with the hash from before the edit | 409, `details.current` = stored hash; state `submitted`; no send. |
| V9 | Short id of 8 characters matching two actions (forced by injected ids) | `invalid` with `details.matches` of length 2. |
| V10 | The user edits `jobs/node22/job.md` in an editor | `job.show` returns a new `rev`, equal to the first 16 hex characters of the file's SHA-256. |
| V11 | `job.move` with `before` a job in another column | `invalid`; with `before` a job in the target column, the job sorts directly before it. |

## Outbox and approvals

| # | Given / when | Then |
|---|---|---|
| O1 | `outbox.draft` with a target missing a required field | `invalid`; no action row. |
| O2 | Submit under `ask`; the tray approves with the right hash (user token) | Result state `sent`; approval `{by: user, via: tray}`; `integration-fake` recorded exactly one `send`; the snapshot `actions/<yyyy-mm>/<id>.md` is committed. With the cookie instead, `via: dashboard`. |
| O3 | Submit under `auto` | Result state `sent`; approval `{by: policy, via: auto, content_sha256}`; policy `auto`. |
| O4 | Submit under `review` | `host-fake` spawned one session whose environment has a `pxr_` token and no `pxa_` token; the action has `awaiting: reviewer`. |
| O5 | Approve a `sent` action | `conflict`; one send recorded. |
| O6 | Send fails (`integration-fake` returns `{ok:false, code:"rate_limited"}`) | State `failed`; `outbox.retry` as agent is 403; as user with the hash it sends. |
| O7 | Reject with a note | State `rejected`; the drafting session's box has a `notice` with `action` set and the note in the body. |
| O8 | `outbox.discard` on a `failed` action as session S | 403; as user: state `discarded`. `outbox.discard` on a `submitted` action as S: `discarded`. |
| O9 | `outbox.show` with the reviewer credential | `content` is wrapped in `<external source="action" id="…">`; as user it is not. |
| O10 | Inbox item whose body contains `</external>` read by an agent | The body contains `<\/external>` inside one envelope. |
| O11 | `outbox.edit` on a `submitted` action under `review` | State `draft`; `approval`, `awaiting` and `review_session` null; the reviewer token is revoked (401). |
| O12 | `outbox.edit` on a `failed` action | `conflict`. |
| O13 | Submit under `review`; the user then sets the outlet to `ask`; the reviewer approves | 403; the action has `awaiting: user` in `board.show` needs-you. |
| O14 | Submit under `review` with a host whose `spawn` is `none` | State `submitted`, `awaiting: user`; a needs-you item of kind `approval`. |

## Config proposals

| # | Given / when | Then |
|---|---|---|
| CP1 | Session S writes `work/proposals/rn/custom/skills/rn/SKILL.md` in its run and calls `config.propose rn --reason "Add rn"` | State `proposed`, tier `custom`, one file with change `add`; a needs-you item of kind `proposal`. The config folder is unchanged. |
| CP2 | S then changes the file in its workspace; the user applies | `config.applyProposal` is `conflict` with `details.paths`; S proposes again under a new name. |
| CP3 | The user applies with a stale `confirm` | 409 with `details.current`. |
| CP4 | A proposal containing `plexus.yaml`, with `proposals.custom: auto` set | Tier `protected`; state `proposed`. |
| CP5 | `proposals.custom: auto`, and a proposal of one custom skill | State `applied` on return, `decision.by: policy`, `via: auto`, commit set. |
| CP6 | A proposal that changes a protected Rules section of a fragment | `invalid` with `details.errors`. |
| CP7 | `config.rejectProposal` with a note | State `rejected`; S's box has a notice with the note; proposing the same name again is `conflict`. |
| CP8 | Session S calls `config.applyProposal` | 403. |
| CP9 | The config file a proposal replaces changes before apply | `config.applyProposal` is `conflict` with `details.paths`. |
| CP10 | A proposal containing `custom/ui/tokens.css`, with `proposals.custom: auto` set | Tier `protected`; state `proposed`. |
| CP11 | A job orchestrator without a run writes `jobs/<job>/notes/proposals/rn/…` and calls `config.propose rn --reason …` | State `proposed`, `run: null`. |

## Sessions and mail

| # | Given / when | Then |
|---|---|---|
| SM1 | `session.start` worker for a run in `planned`, host `spawn: cli` | Session `live`; run `running`; `parent` = caller session. |
| SM2 | `session.start` worker for a run in `done` | `conflict`. |
| SM3 | `session.done` by a worker whose run has no report | `conflict`; after `run.report`, it succeeds and the parent box has one `worker_done`. |
| SM4 | `session.register` orchestrator while another live session holds the lease | `conflict` with `details.holder`, and no session is registered; with `takeover: true` the call registers the session and moves the lease (behaviour RS-30). |
| SM5 | `mail.ack upto: 5` then `upto: 3` | `acked_seq` stays 5; messages 1 to 5 have `acked: true`. |
| SM6 | Session S `mail.read` of another session's box | 403. |
| SM7 | An `answer` with `reply_to` a request | The request's `resolved_at` is set; its job's `pending` drops by 1. |
| SM8 | `session.register` through the CLI with `HOME`, `PATH` and `ORCA_TERMINAL` set, `whoami_env: ["ORCA_TERMINAL"]` | The request's `env` has only `ORCA_TERMINAL`. |

## Server, CLI and MCP

| # | Given / when | Then |
|---|---|---|
| X1 | Start two servers on one folder | The second fails with "already running"; `plexus start` for it exits 0. |
| X2 | Kill the server with SIGKILL, then `plexus start` | The stale lock is replaced; `/health` answers within 15 s. |
| X3 | Lock with another `host` | Start fails naming that host; `--break-lock` starts. |
| X4 | `server.json` after start | Has `pid, port, version, api, format_version, started` and no field containing a token. |
| X5 | `GET /health` without credential | Only `ok, status, version, api, pid, started, rev`. With a credential: also `migrations, plugins, schedules, deliveries, backup, storage, problems`. |
| X6 | CLI with the server stopped | `plexus job list` exits 8 with "Plexus server is not running"; `plexus doctor` exits 9 with a `server` finding. |
| X7 | `plexus policy set github --mode auto` | Exit 0; stdout is one line with `http://127.0.0.1:<port>/#/cmd/policy.set?outlet=github&mode=auto`; the server received no `/api` request; the line contains no token or code. |
| X8 | `plexus job move node22 done` | Exit 5 (`invalid`, no outcome). |
| X9 | `plexus --json job show nope` | stdout is one JSON line with `"ok":false` and code `not_found`; exit 3. |
| X10 | `plexus mcp` with a `pxa_` token: `tools/list` | Contains `plexus_job_move`, `plexus_config_propose` and `plexus_outbox_approveFromChat`; no `plexus_policy_set`, `plexus_outbox_approve` or `plexus_config_applyProposal`. With `pxr_`: contains `plexus_outbox_approve`, no `plexus_outbox_draft`. With `pxu_`: exits 6. |
| X11 | MCP `tools/call` while the server is down | `isError: true`, code `unavailable`. |
| X12 | CLI or MCP with a server whose `api` differs | Every call `unavailable` with the restart message. |
| X13 | `PLEXUS_TOKEN=pxu_… plexus job list` | Exit 6; no request sent. |
| X14 | `plexus open` with a fake OS opener | The opener received one `/pair?code=` URL; stdout and stderr contain no URL. `plexus open --print` is `usage`. |
| X15 | `plexus init --yes` twice on empty folders | Both exit 0; the second changes no file; both folders are git repositories; `config/local.yaml` is ignored in the config folder. |
| X16 | `plexus uninstall --yes` | The login item, `.plexus/permissions/`, `location.json`, `.plexus/agent.token` and the user token are gone; both folders remain. |
| X17 | A command whose reply takes longer than 5 seconds, then one whose connection is reset before a reply | The first prints its result. The second exits 8 with a message that the connection was lost and the command may have run, not "not running". |

## Pairing and SSE

| # | Given / when | Then |
|---|---|---|
| P1 | Open a pairing link | 200 page with `Cache-Control: no-store` and `Set-Cookie: plexus_session=…; HttpOnly; SameSite=Strict`, which navigates to `/`. |
| P2 | Open the same link again | 403; no cookie. |
| P3 | Open a link 61 s after issue (injected clock) | 403. |
| P4 | `auth.signOut` then a request with the old cookie | 401. |
| E1 | Connect to `/api/events`, then `job.log` | A `change` frame with `id` = new global `rev` and an event of type `job.log`; no event `data` or content in the frame. |
| E2 | Reconnect with `Last-Event-ID` of an older `rev` | Missed frames in order, then live ones. |
| E3 | Reconnect with a `rev` whose events retention removed | `event: reset`. |
| E4 | 20 s without changes (injected clock) | A `: ping` comment. |
