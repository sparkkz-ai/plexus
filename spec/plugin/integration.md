# Integration interface

An integration plugin connects one external system: a tracker, a code host, chat or mail. Schema: `schemas/integration.schema.json`. Each of the three groups, `refs`, `poll` and `actions`, is optional and declared in capabilities `{refs, poll, actions, ref_kinds?, poll_interval?, poll_min_interval_s?}`. A method of an undeclared group must return `unsupported`.

The integration's name (README 1) is `ref.system`, the action's `integration` and the `send_policy` key.

## 1. Configuration and secrets

- Settings live under `plugins.<plugin id>` and are validated by the package's config schema before `init` (layers.md 4).
- Polling runs as the scheduler entry `poll:<plugin id>`. Its default interval is the capability `poll_interval` (default `15m`); the user overrides it with the setting `schedules.poll:<plugin id>` (data spec, `config.md` sections 3 and 4). The scheduler never runs it more often than `poll_min_interval_s`.
- Secrets are named in the manifest and arrive in `init.secrets`. A plugin must not read secrets from its environment or files.
- `init` should check credentials with one cheap call and return `unauthorized` if they are rejected; it must not fail for `unavailable`, so a network outage at start-up does not disable the plugin.

## 2. refs

| Method | Params | Result |
|---|---|---|
| `refs.parse` | `{text}` | `{ok, refs: [{system, kind, id}]}`, at most 100, in order of first appearance, no duplicates |
| `refs.get` | `{refs}` (1 to 50, all with this `system`) | `{ok, items: [refInfo]}`, one per input ref, in input order |

`refInfo` is `{ref, ok, title, state, state_label?, url, parent?, attention?}` or `{ref, ok:false, code}`. A failure for one ref must not fail the call.

| Field | Rule |
|---|---|
| `state` | `open` (not started or waiting), `active` (in progress or in review), `closed` (done, merged, cancelled) |
| `state_label` | The system's own word, shown on the chip |
| `parent` | The containing object (an epic, a repository's project), as a ref |
| `attention` | Present only when the user should act; `reason` is a short phrase ("review requested", "CI failed") |

The core stores results in `ref_cache` and calls `refs.get` for refs on open jobs at most once per 10 minutes per ref, in batches of 50, and on demand when a card opens. `refs.parse` is called on text the user or an agent enters as a ref; the core sets `role` (default `related`).

Ref ids must be stable and canonical: two different texts naming the same object must parse to the same id.

## 3. poll

Params `{config, cursor, jobs}`. Result `{ok, items, cursor, sets?, more?}`.

| Rule | |
|---|---|
| PL1 | `cursor` is the string the plugin returned last time, or null on the first poll. The core stores it only when the result is `ok` |
| PL2 | First poll (null cursor): the plugin must return no historical events. It returns current members of its sets and a cursor positioned at "now" |
| PL3 | `items` holds new or changed things since the cursor. Each `key` is stable for the external thing; the core upserts inbox rows by the source (the scheduler entry id) and `key`. Returning the same item twice is harmless |
| PL4 | `event` describes what changed (`{type, text, by?}`) and is appended to the item's event list. Events caused by the user's own account should be omitted |
| PL5 | `sets` maps a set name to the complete list of keys now in it. A key that was in the previous result for that set and is absent now leaves the inbox (data spec, `state.md` section 2.2, `left_set`). A set not returned keeps its last membership |
| PL6 | `more: true` asks the scheduler to call again at once with the new cursor, at most 10 times in a row |
| PL7 | `jobs` lists open jobs with their `tracked` refs. The plugin should report changes to those refs as items with `refs` naming them, so the core can route them to the job |
| PL8 | `rate_limited` with `retry_after_s` makes the scheduler skip the entry until then |

`body`, `summary`, `title` and `event.text` are external content. The core stores them with the source and shows them to agents only inside the external-content envelope.

## 4. actions

### 4.1 list

`actions.list({})` returns `[{name, summary?, target_schema, content_schema?, timeout_ms?}]`. The core calls it after `init` and caches it until the plugin restarts. `target_schema` is a JSON Schema 2020-12 object schema. Without `content_schema`, content is a string of at most 65 536 characters. The action's full name in the outbox is `<integration>` plus `name` (`github` `pr.create`).

### 4.2 The draft path

| Step | Caller | Plugin method | Rule |
|---|---|---|---|
| 1 | `outbox.draft` | none | The server validates `target` and `content` against the cached schemas. Failure: command error `invalid` |
| 2 | `outbox.draft` | `actions.validate(draft)` | Checks that need the external system (the channel exists, the branch is ahead). May return a normalised `target`, which replaces the draft's |
| 3 | `outbox.draft` | `actions.preview(draft)` | Returns `{title, target_label, url?, lines?, warnings?}` for the approver. No side effects |
| 4 | `outbox.submit`, and again before any send | `actions.validate` | A draft that no longer validates, or whose normalised target now differs from the stored one, is not sent. At `outbox.submit` the command fails `invalid` and the action stays `draft`. At approval or retry the action moves to `failed` with `error {code: "invalid", reason}` (behaviour `actions.md`, approval step 4) |
| 5 | Approval and send, one server step | `actions.send(action)` | Section 4.3 |

`validate` and `preview` must be deterministic for the same draft and external state, must not change external state, and must not change `content`.

### 4.3 send

Params `{id, action, target, content, job?}`. Result `{ok, url?, external_id?, already_existed?}`.

- Only the server calls `send`, only after the policy check, and only once per approval.
- The plugin must send `content` exactly. It must not add markers, signatures or footers.
- Where the system can tell, the plugin should not create a duplicate: for a create action, it should first look for an object the same action would have created (same target, same content) and return it with `already_existed: true`.
- Failure codes: `conflict` (state changed), `unauthorized`, `rate_limited`, `unavailable`, `invalid`, `internal`. Every failure leaves the action `failed`; the user retries (`outbox.retry`) or discards it (design section 4).

### 4.4 Errors and timeouts on send

A `timeout` or `crashed` result means the outcome is unknown. The action becomes `failed`. After a `timeout` the reason is the text in behaviour `actions.md` (approval step); after `crashed` it is `outcome unknown`. The dashboard shows the target's URL (from `preview.url`) so the user can check before pressing Retry.

## 5. Worked example: GitHub (`integration-github`, v1)

Secret `github_token`. Config: `{repos: [owner/name], me: <login>, api_url?, allow_default_branch_push?}`. Capabilities `{refs, poll, actions: true, ref_kinds: [pr, issue]}`. Timeouts: `poll` 120 s, `actions.send` 300 s.

**refs.** `parse` recognises `https://github.com/<o>/<r>/pull/<n>`, `…/issues/<n>` and `<o>/<r>#<n>`; ids are `<o>/<r>#<n>`, kind `pr` or `issue`. `get` maps PR state: draft or open without review → `open`; open with reviews or checks running → `active`; merged or closed → `closed`, `state_label` `merged` or `closed`. `attention` is "review requested" when the user is a requested reviewer, "changes requested" or "CI failed" on the user's own PRs.

**poll.** Cursor `{"since": <ISO time>}`. Reads the open members of the sets `review_requested` (`review-requested:<me>`) and `assigned` (issues and PRs with `assignee:<me>`) in full on every poll, with no time filter, as PL5 requires. Reads `author:<me>` PRs updated since `since` minus 2 minutes, plus each tracked ref. Events come only from things updated since `since` minus 2 minutes. Searches are limited to the configured `repos`; tracked refs are read wherever they are. Items: key `<o>/<r>#<n>`, kind `pr` or `issue`, event types `opened`, `review_requested`, `commented`, `reviewed`, `checks_failed`, `merged`, `closed`. Sets: `review_requested`, `assigned`.

**actions.**

| Action | Target schema (required) | Content | validate | send |
|---|---|---|---|---|
| `pr.create` | `{repo, head, base}` | PR body; first line `# <title>` | `head` exists on the remote, differs from `base`, no open PR for `head` | `POST /repos/{repo}/pulls`; an existing open PR for `head`→`base` returns `already_existed` |
| `comment` | `{repo, number}` | Comment text | Issue or PR exists and is not locked | `POST /repos/{repo}/issues/{number}/comments` |
| `review` | `{repo, number, event}` with `event` `COMMENT`, `APPROVE` or `REQUEST_CHANGES` | Review body | PR open; head unchanged since draft (`target.head_sha`, optional in the draft and set by normalisation) | `POST /repos/{repo}/pulls/{number}/reviews` |
| `push` | `{repo, branch, worktree}`; `validate` sets `head` | Empty string | Section 5.1 | Section 5.1 |

### 5.1 push

The server runs pushes so that agent sessions need no push rights.

- `target.worktree` is an absolute path to a git worktree; `target.head` is a full commit SHA. The agent's draft may omit `head`; `validate` sets it to the worktree's current `HEAD`, so the approval binds to exact commits.
- `validate` must check: the worktree exists and has a remote whose URL names `target.repo`; the current branch is `target.branch`; `HEAD` equals `target.head`; `branch` is not the repository's default branch unless `plugins.integration-github.allow_default_branch_push` is true; and the push is a fast-forward of the remote branch, or the remote branch does not exist. Failure codes: `invalid` or `conflict`.
- `preview` lists `git log --oneline <remote branch or base>..<head>` (at most 50 lines) and the changed-files count, with title "Push <n> commits to <branch>".
- `send` runs `git -C <worktree> push https://github.com/<repo>.git <head>:refs/heads/<branch>`, never with `--force` or a `+` refspec, then returns the branch URL. The auth header passes through the environment, never in argv: `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.extraheader` and `GIT_CONFIG_VALUE_0=Authorization: basic <base64 of x-access-token:<token>>`. Nothing secret appears in the process list, and a recorded fixture carries only the env key names. The header value is redacted from logs.

Example draft, after `validate` has set `head`:

```yaml
integration: github
action: push
target: {repo: example-org/app, branch: feature/node22, worktree: /w/app-node22, head: 3f9c2a1e…}
content: ""
```

## 6. Worked example: a Jira-like tracker (`integration-jira`, next)

Secret `tracker_token`. Requests authenticate with `tracker_token`. A value of the form `<email>:<api token>` is sent as `Authorization: Basic <base64 of the value>` (Jira Cloud). Any other value is sent as `Authorization: Bearer <value>` (a Data Center personal access token). The header is redacted from logs. Config: `{base_url, me, projects: [KEY], assigned_query?}`. Capabilities `{refs, poll, actions: true, ref_kinds: [issue]}`.

- **refs.** `parse` recognises `<base_url>/browse/<KEY>-<n>` and bare `<KEY>-<n>` for configured project keys only (so `UTF-8` is not a ref). Id `ABC-123`. `get` maps the status category: To Do → `open`, In Progress → `active`, Done → `closed`; `state_label` is the status name; `parent` is the epic or parent issue.
- **poll.** Cursor `{"updated": <ISO time>}`. Runs the assigned query (default `assignee = currentUser() AND statusCategory != Done`) plus `key in (<tracked refs>)`, filtered `updated >= cursor − 2 min`. Items keyed by issue key; events `assigned`, `status_changed`, `commented`, excluding the user's own changes. Set `assigned`.
- **actions.**

| Action | Target | Content | validate | send |
|---|---|---|---|---|
| `comment.add` | `{key}` | Comment (Markdown, converted to the system's format) | Issue exists | Add comment |
| `issue.transition` | `{key, to}` | Optional comment | `to` is an available transition name now | Apply transition by id |
| `issue.edit` | `{key, field}`; `field` is the field id or its display name, and send resolves a name to the id | New field value | Field is editable on the issue | Set the field |
| `issue.create` | `{project, type, parent?}` | Description; first line `# <summary>` | Project and type exist | Create; no duplicate check (`already_existed` never set) |

A failed validate check returns `invalid` with `field` at the target property it names (`/target/key`, `/target/to`, `/target/field`, `/target/project` or `/target/type`).

## 7. Worked example: Slack (`integration-slack`, next)

The design gives the actions, poll keys, refs and validation. This unit adds:

- Config schema: `{member_id: string, channels: [channel id]}`; secret `slack_token`.
- **poll.** Cursor: `{"<channel id>": "<latest ts>", "mentions": "<ts>"}`. Mentions come from the search API for `<@member_id>`; channel messages from each channel's history since its ts. Set: none. Items keyed `<channel>:<ts>`, kind `message`, title = first line (at most 120 characters). Events: `posted` (a new message in a watched channel) and `mentioned` (a message that mentions `member_id`); `by` is the author's member id; a message that is both is `mentioned`.
- **refs.** Kind `message`, id `<channel>:<ts>`; `get` returns state `open` always.
- **actions.** `message.post {channel}` and `message.reply {channel, thread_ts}`; content is message text in the system's markup. `validate` fails with `invalid` (field `/target/channel`) if the user is not a member. `send` returns the permalink.
- `agent_policy`: none; the chat MCP tools are covered by the core rule on MCP tools.

A user without a token uses an agent-run source instead: a package `chat-pack` with `schedules: [{id: chat-poll, role: poll, skill: chat-poll, prompt: "Poll the chat channels.", interval: 15m, mcp_read: [{server: chat, tools: [search, read_channel, read_thread]}]}]`. Its scheduler entry is `source:chat-pack/chat-poll`; each run writes with `inbox.add` and `cursor.set` for source `chat-pack/chat-poll`, which the server accepts only from that source's poll session (API spec, `README.md` section 2.4).
