# Integration interface

An integration plugin connects one external system: a tracker, a code host, chat or mail. Schema: `schemas/integration.schema.json`. Each of the three groups, `refs`, `poll` and `actions`, is optional and declared in capabilities `{refs, poll, actions, watch?, ref_kinds?, poll_interval?, poll_min_interval_s?}`. A method of an undeclared group must return `unsupported`. `watch` is a fourth, optional group holding `refs.watch` (section 2); unlike the other three it is off unless declared `true`, so a plugin that omits it must return `unsupported` for `refs.watch`.

The integration's name (README 1) is `ref.system`, the action's `integration` and the `send_policy` key.

## 1. Configuration and secrets

- Settings live under `plugins.<plugin id>` and are validated by the package's config schema before `init` (layers.md 4).
- Polling runs as the scheduler entry `poll:<plugin id>`, which exists for every integration, including one enabled or recovered after the server started. A run for a plugin whose `describe` declares `capabilities.poll: false` ends `ok` without calling the plugin. Its default interval is the capability `poll_interval` (default `15m`); the user overrides it with the setting `schedules.poll:<plugin id>` (data spec, `config.md` sections 3 and 4). The scheduler never runs it more often than `poll_min_interval_s`.
- Secrets are named in the manifest and arrive in `init.secrets`. A plugin must not read secrets from its environment or files.
- `init` should check credentials with one cheap call and return `unauthorized` if they are rejected; it must not fail for `unavailable`, so a network outage at start-up does not disable the plugin.

## 2. refs

| Method | Params | Result |
|---|---|---|
| `refs.parse` | `{text}` | `{ok, refs: [{system, kind, id}]}`, at most 100, in order of first appearance, no duplicates |
| `refs.get` | `{refs}` (1 to 50, all with this `system`) | `{ok, items: [refInfo]}`, one per input ref, in input order |
| `refs.watch` | `{watch, max?}`; `watch` is `{children_of: ref}` or `{query: string}`; `max` 1 to 500, default 200. Needs capability `watch: true` | `{ok, items: [refInfo], complete}`. `items` holds at most `max` entries and only `ok: true` refInfos |

`refInfo` is `{ref, ok, title, state, state_label?, url, parent?, attention?, assignee?, blocked?, detail?}` or `{ref, ok:false, code}`. A failure for one ref must not fail the call.

| Field | Rule |
|---|---|
| `state` | `open` (not started or waiting), `active` (in progress or in review), `closed` (done, merged, cancelled) |
| `state_label` | The system's own word, shown on the chip |
| `parent` | The containing object (an epic, a repository's project), as a ref |
| `attention` | Present only when the user should act; `reason` is a short phrase ("review requested", "CI failed") |
| `assignee` | Display name of the person the ref is assigned to. Omitted when it is unassigned or the system does not say |
| `blocked` | `true` when the system marks the ref as blocked (how is in the integration's section). Omitted, not `false`, when the system does not say |
| `detail` | Optional object of the integration's own extra fields for the ref. The core stores it as JSON in `ref_cache.detail` and returns it from `ref.get` unchanged; it reads no field of it. Integrations that have none omit it. The fields of an integration's `detail` are listed in its section |

The core stores results in `ref_cache` and calls `refs.get` for refs on open jobs at most once per 10 minutes per ref, in batches of 50, and on demand when a card opens. `refs.parse` is called on text the user or an agent enters as a ref; the core sets `role` (default `related`).

**`refs.watch`** lists the refs of a set the system itself defines, so a project can follow other people's work without a card for each item. It needs `refs: true` as well as `watch: true`.

- `{children_of: ref}` returns every descendant of `ref`, at any depth (a tracker: an epic's children and their sub-tasks), not `ref` itself. A `ref` whose `system` is not this integration's, or one that does not exist, fails `invalid` at `/watch/children_of`.
- `{query: string}` returns the refs the system's own query language selects (JQL for Jira). A query the system rejects fails `invalid` at `/watch/query`. The core passes the text unchanged.
- Items come in the order the system returns them. Each is a full refInfo, as `refs.get` would give; a ref the user cannot read is left out.
- `complete` is `false` when the set holds more refs than `max` or the plugin stopped reading before the end; `items` then holds the first ones. A plugin never returns more than `max` items.
- The call is read-only. The core calls it only on a project refresh (the project's `fields.watch`), never from the poll, and stores the result itself; the plugin keeps no state.

Ref ids must be stable and canonical: two different texts naming the same object must parse to the same id.

## 3. poll

Params `{config, cursor, jobs}`. Result `{ok, items, cursor, sets?, more?}`.

| Rule | |
|---|---|
| PL1 | `cursor` is the string the plugin returned last time, or null on the first poll. The core stores it only when the result is `ok` |
| PL2 | First poll (null cursor): the plugin must return no historical events, unless its config asks for a backfill (Slack: `backfill_hours`, section 7); the first poll then returns the history since that time, with events. Otherwise it returns current members of its sets and a cursor positioned at "now" |
| PL3 | `items` holds new or changed things since the cursor. Each `key` is stable for the external thing; the core upserts inbox rows by the source (the scheduler entry id) and `key`. Returning the same item twice is harmless |
| PL4 | `event` describes what changed (`{type, text, by?}`) and is appended to the item's event list. Events caused by the user's own account should be omitted |
| PL5 | `sets` maps a set name to the complete list of keys now in it. A key that was in the previous result for that set and is absent now leaves the inbox (data spec, `state.md` section 2.2, `left_set`). A set not returned keeps its last membership |
| PL6 | `more: true` asks the scheduler to call again at once with the new cursor, at most 10 times in a row |
| PL7 | `jobs` lists open jobs with their `tracked` refs. The plugin should report changes to those refs as items with `refs` naming them, so the core can route them to the job |
| PL8 | `rate_limited` with `retry_after_s` makes the scheduler skip the entry until then |

The scheduler calls `poll` through the entry `poll:<plugin id>`. Disabling the plugin (`plugin.disable`) deletes its stored cursor, so a later enable is a first poll again. `plugin.enable`, and a completed browser sign-in (plugin README 3.7), run the entry at once, as `schedule.run` does, instead of waiting for the next slot; they never overlap a poll that is running, and a conflict or a missing entry is ignored.

`body`, `summary`, `title` and `event.text` are external content. The core stores them with the source and shows them to agents only inside the external-content envelope.

## 4. actions

### 4.1 list

`actions.list({})` returns `[{name, summary?, target_schema, content_schema?, timeout_ms?}]`. The core calls it after `init` and caches it until the plugin restarts. `target_schema` is a JSON Schema 2020-12 object schema. Without `content_schema`, content is a string of at most 65 536 characters. The action's full name in the outbox is `<integration>` plus `name` (`github` `pr.create`).

### 4.2 The draft path

| Step | Caller | Plugin method | Rule |
|---|---|---|---|
| 1 | `outbox.draft` | none | The server validates `target` and `content` against the cached schemas. Failure: command error `invalid` |
| 2 | `outbox.draft` | `actions.validate(draft)` | Checks that need the external system (the channel exists, the branch is ahead). May return a normalised `target`, which replaces the draft's |
| 3 | `outbox.draft` | `actions.preview(draft)` | Returns `{title, target_label, url?, lines?, text?, warnings?}` for the approver. `text` (Markdown, at most 65 536 characters) is what the action will publish, given when the stored content is in another form (an ADF document) or reads differently once sent; the approval view renders it in place of the content (ux `inbox-outbox.md` §3.3). No side effects |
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

Secrets `github_token`, `github_token_2` and `github_token_3`, each optional in the manifest. Config: `{me: <login> | accounts: [{me, owners?, token_secret}], repos?: [owner/name], watch?, ignore_authors?, own_pr_events?, api_url?, allow_default_branch_push?}`; exactly one of `me` and `accounts` is set.

**Accounts.** Without `accounts` there is one account: login `me`, token `github_token`. `accounts` is an ordered list of at most 3; each has its own login `me`, `owners` (repository owner patterns, exact or with `*`, compared case-insensitively) and `token_secret`, one of the three secret names (`"x-secret-name": true`, `layers.md` rule M8). A repository belongs to the first account whose `owners` match its owner (the part of `<o>/<r>` before `/`); a repository no account matches belongs to the first account. `refs.get`, every action, `push` and the poll's reads of one repository use the token of the repository's account, and "the user" below (`isMe`, `attention`, own actions left out of events) means that account's `me`. `init` returns `unauthorized` when an account's secret (in the single form, `github_token`) is missing, checks each account's token with `GET /user` (401 → `unauthorized`), and, with `accounts`, returns `invalid` at `/config/accounts/<i>/me` when the token's login differs from that account's `me`. Capabilities `{refs, poll, actions: true, ref_kinds: [pr, issue]}`. Timeouts: `poll` 120 s, `actions.send` 300 s.

**refs.** `parse` recognises `https://github.com/<o>/<r>/pull/<n>`, `…/issues/<n>` and `<o>/<r>#<n>`; ids are `<o>/<r>#<n>`, kind `pr` or `issue`. `get` maps PR state: draft or open without review → `open`; open with reviews or checks running → `active`; merged or closed → `closed`, `state_label` `merged` or `closed`. `attention` is "review requested" when the user is a requested reviewer, "changes requested" or "CI failed" on the user's own PRs. For an open or draft PR `get` also returns `detail` `{checks, head_sha, mergeable}`; merged and closed PRs and issues have none. `checks` summarises the check runs of the head commit: `failing` if any run concluded `failure`, `timed_out`, `cancelled` or `action_required` (or completed with any other conclusion except `success`, `neutral` or `skipped`), else `running` if any run is not completed, else `passing`; `none` when the commit has no check runs. `head_sha` is the head commit the summary is for. `mergeable` is GitHub's `mergeable` and `mergeable_state` as one word: `conflicting` (`dirty`, or `mergeable` false), `behind`, `blocked` (`blocked`, `unstable` or `draft`), `clean` (`mergeable` true and `mergeable_state` is `clean` or `has_hooks`), otherwise `unknown`, which includes the time GitHub is still computing it.

**poll.** Cursor `{"since": <ISO time>}`. Reads the open members of the sets `review_requested` (`review-requested:<me>`) and `assigned` (issues and PRs with `assignee:<me>`) in full on every poll, with no time filter, as PL5 requires. Reads `author:<me>` PRs updated since `since` minus 2 minutes, plus each tracked ref. Events come only from things updated since `since` minus 2 minutes. Searches are limited to the configured `repos`; when `repos` is unset they cover every repository the token can see. The `assigned` set takes two searches, one with `is:issue` and one with `is:pr`. A search GitHub rejects (422) is logged and its set is not returned; the account's other searches still count, unless GitHub rejects all of them. The searches run once per account, with that account's `me` and token. When `repos` is set, each account searches only the entries that belong to it, and an account with none is not searched. Items found by two accounts merge by key, and a set is the union of the accounts' members. An account whose searches fail is skipped: no set is returned that poll (so no membership is dropped wrongly), the error is written to the plugin log, its repositories' tracked refs and events are left out, and the other accounts' items still count; when every searched account fails, the poll fails with the first failure. Tracked refs are read wherever they are. Items: key `<o>/<r>#<n>`, kind `pr` or `issue`, event types `opened`, `review_requested`, `commented`, `reviewed`, `checks_failed`, `merged`, `closed`. Sets: `review_requested`, `assigned`, as far as they are watched.

Three options shape the poll:

- `watch` (any of `own_prs`, `review_requested`, `assigned`; default all three) chooses which searches run: `own_prs` is the `author:<me>` search and its events. A search that is off is not run and its set is not reported, so members it added to the inbox earlier keep their membership (PL5). `sets` lists only the watched sets.
- `ignore_authors` (login patterns, exact or with `*`, compared case-insensitively) drops what a matching author wrote. A found PR or issue whose author matches is not an item and raises no event; it is not in `sets`, so it leaves the inbox if it was there. A `commented` or `reviewed` event whose author matches is not raised. Tracked refs are never filtered by author.
- `own_pr_events` (a subset of the event types) restricts the events reported for pull requests the user authored to those types; the item still updates. Unset reports all.

**actions.**

| Action | Target schema (required) | Content | validate | send |
|---|---|---|---|---|
| `pr.create` | `{repo, head, base}` | PR body; first line `# <title>` | `head` exists on the remote, differs from `base`, no open PR for `head` | `POST /repos/{repo}/pulls`; an existing open PR for `head`→`base` returns `already_existed` |
| `comment` | `{repo, number}` | Comment text | Issue or PR exists and is not locked; a 404 is `invalid` at `/target/number`, "was not found, or the token cannot see the repository" | `POST /repos/{repo}/issues/{number}/comments` |
| `review` | `{repo, number, event}` with `event` `COMMENT`, `APPROVE` or `REQUEST_CHANGES` | Review body | PR exists (a 404 is `invalid` as for `comment`), is open; head unchanged since draft (`target.head_sha`, optional in the draft and set by normalisation) | `POST /repos/{repo}/pulls/{number}/reviews` |
| `push` | `{repo, branch, worktree}`; `validate` sets `head` | Empty string | Section 5.1 | Section 5.1 |
| `pr.merge` | `{repo, number, base, head_sha}`; optional `method` and `delete_branch`, set by `validate` | Empty string | Section 5.2 | Section 5.2 |
| `ci.rerun` | `{repo, run_id, branch}` | One-line reason (1 to 200 characters, no line break) | Section 5.3 | Section 5.3 |

### 5.1 push

The server runs pushes so that agent sessions need no push rights.

- `target.worktree` is an absolute path to a git worktree; `target.head` is a full commit SHA. The agent's draft may omit `head`; `validate` sets it to the worktree's current `HEAD`, so the approval binds to exact commits.
- `validate` must check: the worktree exists and has a remote whose URL names `target.repo`; the current branch is `target.branch`; `HEAD` equals `target.head`; `branch` is not the repository's default branch unless `plugins.integration-github.allow_default_branch_push` is true (a protected setting: a config proposal that turns it on always needs the user, documents.md, section 13); and the push is a fast-forward of the remote branch, or the remote branch does not exist. Failure codes: `invalid` or `conflict`.
- `preview` lists `git log --oneline <remote branch or base>..<head>` (at most 50 lines) and the changed-files count, with title "Push <n> commits to <branch>".
- `send` runs `git -C <worktree> push https://github.com/<repo>.git <head>:refs/heads/<branch>`, never with `--force` or a `+` refspec, then returns the branch URL. The token is that of `repo`'s account (section 5). The auth header passes through the environment, never in argv: `GIT_CONFIG_COUNT=1`, `GIT_CONFIG_KEY_0=http.extraheader` and `GIT_CONFIG_VALUE_0=Authorization: basic <base64 of x-access-token:<token>>`. Nothing secret appears in the process list, and a recorded fixture carries only the env key names. The header value is redacted from logs.

Example draft, after `validate` has set `head`:

```yaml
integration: github
action: push
target: {repo: example-org/app, branch: feature/node22, worktree: /w/app-node22, head: 3f9c2a1e…}
content: ""
```

### 5.2 pr.merge

The server merges a pull request only when it is safe to, so that an approval, or an `auto_when` rule, never merges a red or moved pull request.

- Target: `repo`, `number`, `base` (the branch the pull request merges into), `head_sha` (the full SHA of the head the agent saw pass), `method` (`squash`, `merge` or `rebase`; default `squash`) and `delete_branch` (boolean, default `false`) and `head` (the pull request's head branch name). `validate` sets `method` and `delete_branch` to their defaults when the draft omits them, and sets `head` to the pull request's head branch when that branch is in `repo`, so the approval and any `auto_when` rule see them. `head` lets a rule with `require: [pushed_by_job]` match a merge of a branch the job pushed; the draft's own `head` is only checked, never trusted. `base` is in the target so that a rule can match it by glob. Content is the empty string: GitHub writes the merge commit message.
- `validate` reads the pull request, its check runs and its combined commit status, and refuses unless all of these hold:

  | Condition | Failure |
  |---|---|
  | The pull request exists | `invalid` at `/target/number`: "was not found, or the token cannot see the repository" (GitHub answers 404 for both) |
  | It is open, not merged and not a draft | `conflict` |
  | Its base branch is `target.base` | `invalid` at `/target/base` |
  | Its head SHA is `target.head_sha` | `conflict`: "has new commits since the draft" |
  | `target.head`, when the draft has it, is the pull request's head branch and that branch is in `repo` | `invalid` at `/target/head`. A pull request from another repository gets no `head` |
  | GitHub has computed mergeability: `mergeable` is not null and `mergeable_state` is not `unknown` | `unavailable`, with a reason that says to try again |
  | Every check run for the head (all pages) is `completed` with conclusion `success`, `neutral` or `skipped`, and every commit status is `success` | `conflict`, naming at most 10 checks that have not passed or are still running |
  | `mergeable_state` is `clean` and `mergeable` is true | `conflict`, saying why (`dirty`: conflicts with the base; `behind`: merge the base into the branch; `blocked`: branch protection) |

- `preview` reads the pull request. Title "<Squash-merge | Merge | Rebase-merge> <repo>#<number>: <PR title>", label `<repo>#<number>: <head branch> → <base>`, URL the pull request, lines the PR title, the commit and changed-file counts and the head SHA, and "Deletes <branch> after the merge" when `delete_branch` is true. When the head branch is in another repository, `preview` warns that it is kept.
- `send` reads the pull request again. If it is already merged at `head_sha`, `send` returns the merge commit with `already_existed: true`; merged at another head is `conflict`. Otherwise it calls `PUT /repos/{repo}/pulls/{number}/merge` with `{sha: head_sha, merge_method: method}`, so GitHub refuses if the head moved (409) or the pull request cannot be merged (405); both are `conflict`. Then, when `delete_branch` is true and the head branch is in `repo`, it deletes the branch with `DELETE /repos/{repo}/git/refs/heads/{branch}`; a failed delete does not fail the action. The result is `url` `https://github.com/<repo>/commit/<merge sha>` and `external_id` the merge commit SHA.
- GitHub's branch protection still applies: a merge it refuses fails the action.
- Agents have no other merge route: `gh pr merge` and the GitHub MCP server's merge tool are denied by the package's `agent_policy`.

Example draft, after `validate`:

```yaml
integration: github
action: pr.merge
target: {repo: example-org/app, number: 433, base: main, head_sha: 7e6d5c4b…, head: feature/node22, method: squash, delete_branch: false}
content: ""
```

### 5.3 ci.rerun

An agent cannot rerun a flaky CI job with `gh`, which is denied. `ci.rerun` reruns the failed jobs of one GitHub Actions workflow run through the outbox.

- Target: `repo`, `run_id` (the integer id of the workflow run) and `branch` (the run's head branch). `branch` is in the target so that an `auto_when` rule with `require: [pushed_by_job]` can match it (`target.branch`, data/config.md section on `auto_when`) and allow reruns only on branches the job pushed. Content is a one-line reason, shown in the preview.
- `validate` reads `GET /repos/{repo}/actions/runs/{run_id}` and refuses unless all of these hold:

  | Condition | Failure |
  |---|---|
  | The run exists | `invalid` at `/target/run_id`: "was not found, or the token cannot see the repository" |
  | Its `head_branch` is `target.branch` | `invalid` at `/target/branch` |
  | Its `status` is `completed` | `conflict`: "has not finished" |
  | Its `conclusion` is not `success` | `conflict`: "succeeded; there is nothing to rerun" |

  Because a rerun makes the run `queued`, a second `ci.rerun` for the same run is refused until the rerun has finished.
- `preview`: title "Rerun failed jobs of <repo> run <run_id> on <branch>", label `<repo>: <branch>`, URL the run, lines the reason, `<workflow name>: <conclusion>` and `Head <head sha>`.
- `send` calls `POST /repos/{repo}/actions/runs/{run_id}/rerun-failed-jobs` with no body. The result is `url` `https://github.com/<repo>/actions/runs/<run_id>` and `external_id` the run id. A 403 is `unauthorized`, 404 and 422 are `invalid`, 409 is `conflict`.
- The token needs the fine-grained permission Actions: read and write, in addition to those of section 5.

Example draft:

```yaml
integration: github
action: ci.rerun
target: {repo: example-org/app, run_id: 9001, branch: feature/node22}
content: "macOS unit job hung to its time limit"
```

## 6. Worked example: a Jira-like tracker (`integration-jira`, next)

Secret `tracker_token`. Requests authenticate with `tracker_token` and the config key `auth` (`basic`, the default, or `bearer`). With `basic` (Jira Cloud) the header is `Authorization: Basic <base64 of "<me>:<tracker_token>">`, and `me` must be an email address, otherwise `init` fails `invalid` at `/config/me`. A `tracker_token` that already contains `:` (the form `<email>:<api token>`) is accepted and used unchanged, and then `me` is not checked. With `bearer` (a Jira Data Center personal access token) the header is `Authorization: Bearer <tracker_token>` and `me` may be any identifier. An `auth` other than `basic` or `bearer` fails `invalid` at `/config/auth`. The header is redacted from logs. Config: `{base_url, me, auth?, projects: [KEY], assigned_query?}`. Capabilities `{refs, poll, actions, watch: true, ref_kinds: [issue]}`.

- **refs.** `parse` recognises `<base_url>/browse/<KEY>-<n>` and bare `<KEY>-<n>` for configured project keys only (so `UTF-8` is not a ref). Id `ABC-123`. `get` maps the status category: To Do → `open`, In Progress → `active`, Done → `closed`; `state_label` is the status name; `parent` is the epic or parent issue. `assignee` is the assignee's display name, omitted when unassigned. `blocked` is `true` when the status name contains "Blocked" (case-insensitive), otherwise omitted.
- **refs.watch.** Both forms read with the search of the poll (`/search/jql` for `auth: basic`, `/search` for `auth: bearer`), asking for the fields `get` uses, and return the issues as refInfos of kind `issue`. `{query}` runs the text as JQL unchanged. `{children_of}` takes an issue ref of this system (else `invalid` at `/watch/children_of`) and reads its descendants level by level: the first search is `parent = <KEY>`, each further search is `parent in (<keys of the previous level>)`, at most 100 keys per search and 5 levels, until a level is empty or `max` items are collected. On `auth: bearer` (Data Center, where an epic's children are not its `parent` children) each search is `parent in (…) OR "Epic Link" in (…)` over the same keys. A search of up to `max` items fetches no more pages than needed; `complete` is `false` when `max` was reached with more results pending, or when the depth limit was reached with the last level not empty. A 400 from the search is `invalid` at `/watch/query` (`/watch/children_of` for the descendants form).
- **poll.** Cursor `{"updated": <ISO time>}`. Runs the assigned query (default `assignee = currentUser() AND statusCategory != Done`) plus `key in (<tracked refs>)`, filtered `updated >= cursor − 2 min`. Items keyed by issue key; events `assigned`, `status_changed`, `commented`, excluding the user's own changes. Set `assigned`. The assigned query is read in full on every poll (PL5) and without time filter; tracked refs not in it are read by key and kept when updated at or after `cursor − 2 min`, and their items carry `refs`. Events come only after the first poll (PL2), from the changelog and comments at or after that time, and the newest change by someone else gives the event: `assigned` (to the user), `status_changed` (text `Status: <from> → <to>`) or `commented` (the comment text); `by` is the author's display name. A change is the user's own when its author's account id, email, name or key is `me` or what `GET /myself` returned at `init`. The search is `GET /rest/api/2/search/jql` for `auth: basic` (Jira Cloud, page tokens) and `GET /rest/api/2/search` for `auth: bearer` (Data Center, offsets), at most 10 pages of 100. The cursor is the tracker's `Date` header at the first search. The plugin declares the timeout `poll` 120 s.
- **actions.** Reads use `/rest/api/2`. Writes use `/rest/api/3` with `auth: basic` (Jira Cloud), because only version 3 takes ADF (Atlassian Document Format) for descriptions and comments, and `/rest/api/2` with `auth: bearer` (Data Center, which has no version 3). A *body* is Markdown text or an ADF document (an object with `type: "doc"`, `version: 1` and `content`). A body string that parses as a JSON object with `type: "doc"` is an ADF document, not text: an agent passing a document through `outbox.draft --content` sends it as a string. Such a string is checked as a document (a wrong `version` or a missing `content` fails `invalid` at its path, for example `/content/version`, with a reason saying the string holds an ADF document) and sent as the parsed document. Any other string is Markdown. On Jira Cloud Markdown is converted to ADF before sending: a bullet list whose every item starts `[ ] ` or `[x] ` and holds one paragraph becomes a `taskList` (ids numbered in document order, so the same text gives the same document), and an ADF document is sent unchanged. On Data Center a body must be text and is sent unchanged; an ADF body fails `invalid` at its content path (`/content` or `/content/description`).

| Action | Target (required) | Content | validate | send |
|---|---|---|---|---|
| `comment.add` | `{key}` | A body, not empty | Issue exists | `POST /issue/{key}/comment`; `url` the issue with `focusedCommentId`, `external_id` the comment id |
| `issue.transition` | `{key, to}`; `to` is a transition name | A body, the comment added with the transition; empty for none | `to` is an available transition name now | Reads the transitions again and applies the one named `to` by id with `POST /issue/{key}/transitions`; a name no longer available is `conflict` |
| `issue.edit` | `{key}` | Issue fields (below), at least one, plus `parent` (an issue key) | Issue exists; each named field and each custom field id is in the issue's `editmeta`, else `invalid` at `/content/<field>` or `/content/fields/<id>`; `parent` exists | `PUT /issue/{key}` with only the named fields |
| `issue.create` | `{project, type, parent?}`; `type` is an issue type name | Issue fields (below); `summary` required | Project and type exist; `parent` exists | Reads the project for the type's id, then `POST /issue`; `external_id` the new key. No duplicate check (`already_existed` never set) |
| `issue.link` | `{type, inward, outward}`; `type` is a link type name, `inward` and `outward` issue keys | Empty string | `inward` differs from `outward`; `type` is a name in `GET /issueLinkType`; both issues exist | `POST /issueLink` with `{type: {name}, inwardIssue: {key: inward}, outwardIssue: {key: outward}}`; `external_id` the link id from the `Location` header |

Issue fields, the content of `issue.edit` and `issue.create`: `summary` (one line, 1 to 255 characters), `description` (a body), `labels` (up to 50 distinct strings without spaces), `assignee` (an account id on Jira Cloud, sent as `{accountId}`; a user name on Data Center, sent as `{name}`) and `fields`, an object of up to 50 custom fields by id (`customfield_<n>`) whose values are sent unchanged and may not be `null`. A select field such as Taxonomy of Demand takes `{"id": "<option id>"}`; a Team field takes the team id as a string. Fields left out are not sent.

`preview` reads the issue for a `<key>: <summary>` label (`comment.add`, `issue.transition`, `issue.edit`, and both issues of `issue.link`, and a `parent`), the transitions (`issue.transition`), the link types (`issue.link`), and, when the content sets custom fields, the issue's `editmeta` (`issue.edit`) or the field list `GET /field` (`issue.create`) for their names. Titles: `Comment on <key>`, `Transition <key>: <to>`, `Edit <key>: <field names>`, `Create <type> in <project>: <summary>`, `Link <inward> and <outward>: <type>`. Lines list the fields set, each as `<Name>: <value>`: for `issue.create` first `Project: <project>`, `Issue type: <type>` and `Parent: <key>: <summary>` when there is one; a description as `Description: <n> lines, shown as the text`; a parent as its label; a custom field under its name from `editmeta` or `GET /field`, with an option given as `{"id"}` shown by its value from the field's `allowedValues` in `editmeta`, an object with `value`, `name` or `key` shown as that, and any other value as its JSON. When a read fails or has no entry for a field, the line uses the field id and the JSON value. A Team field is found by its schema (`schema.custom` is `com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team` in `editmeta` or `GET /field`), not by its id, and its value shows as the team's name: the preview reads, for the team id, a JQL search (`GET /search/jql` on Jira Cloud, `GET /search` on Data Center) with `cf[<n>] = "<id>"`, `fields=<field id>` and `maxResults=1`, and takes the name from that issue's Team field, because neither field metadata nor a team-id read with the plugin's credentials returns it; for `issue.edit` it also reads `GET /issue/{key}?fields=<team field ids>` and shows `from <current name> to <new name>` (`none` when the issue has no team), or just the name when the id is the current one. When a read fails or no issue has the team, the line shows the team id; for `issue.transition`, `Status: <current status> → <the transition's target status> (transition "<to>")` and whether a comment is added; for `issue.link`, `Inward issue <key>: <summary>`, `Outward issue <key>: <summary>` and the type's inward and outward descriptions. `text` is the comment (`comment.add`, `issue.transition` with a comment) or the description (`issue.create`, `issue.edit` that set one) as it will read once sent, as Markdown: on Jira Cloud the body is converted to ADF as for sending and back to Markdown, so Markdown that does not survive the conversion shows as Jira will show it; on Data Center the text unchanged. ADF nodes Markdown has no form for show their text, or `[<node type>]` (for example `[media]`). URL: the issue, the parent or project for `issue.create`, the inward issue for `issue.link`.

Send failures: 400 and 404 are `invalid` with Jira's error messages in the reason (at most 300 characters), 401 and 403 `unauthorized`, 409 `conflict`, 429 `rate_limited`, 5xx and an unreachable tracker `unavailable` (the outcome is unknown).

A failed validate check returns `invalid` with `field` at the property it names (`/target/key`, `/target/to`, `/target/project`, `/target/type`, `/target/parent`, `/target/inward`, `/target/outward`, `/content/<field>` or `/content/fields/<id>`).

## 7. Worked example: Slack (`integration-slack`, next)

The design gives the actions, poll keys, refs and validation. This unit adds:

- Config schema: `{member_id?: string, channels: [channel id], backfill_hours?: number, oauth_client_id?: string, oauth_scopes?: [string]}`. `member_id` is optional: unset, it is the member id Slack's authentication test returns for the token, or the id of the user who signed in. `backfill_hours` is 0 to 168 (default 0); a value outside the range or not a number is `invalid`. `oauth_client_id` and `oauth_scopes` configure the browser sign-in (plugin README 2.2.1).
- Secrets: `slack_token`, the only secret the plugin receives, set by the sign-in or by hand; `slack_refresh_token` and `slack_client_secret`, package secrets the plugin never receives (the manifest's `x-oauth` names them). The plugin declares `timeouts`: `poll` 120 s, `actions.send` 300 s.
- **poll.** Cursor: `{"<channel id>": "<latest ts>", "mentions": "<ts>"}` plus the keys below. Channel messages come from each watched channel's history since its ts. Mentions come from the search API for `<@member_id>` when the token can search; when Slack answers `missing_scope` to that search, mentions come from a scan of the watched channels and the user's direct and group conversations (`users.conversations` with types `im,mpim`, at most 100), with one cursor key per conversation, named by its conversation id. The `mentions` key is kept for a token that can search. Set: none. Items keyed `<channel>:<ts>`, kind `message`, title = first line (at most 120 characters). A poll after the first carries no `event` on its items. A backfill poll (below) carries events: `posted` (a message in a watched channel) and `mentioned` (a message that mentions `member_id`); `by` is the author's member id; a message that is both is `mentioned`.
- **backfill.** On a first poll (null cursor) with `backfill_hours` above 0, the plugin positions each watched channel's cursor and the mentions or scan cursor at now minus that many hours, instead of at the latest message, and returns the messages since then. Every other poll, and a value of 0, follow PL2.
- **direct-conversation scan.** Without `search:read` the scan never reads every conversation on every poll. A baseline poll (null cursor, no backfill) lists the `im,mpim` conversations once and reads none; the cursor key `_dm_floor` records Slack's time then. Later polls read only the conversations whose own cursor moved in the last 3 days, and make a full pass over every conversation at most hourly (the cursor key `_dm_listed` records the last complete listing). Reads run 4 at a time, honour `Retry-After` within the poll's budget, and stop starting new reads at 80 % of the poll timeout: the result has `more: true` and an unread conversation keeps its cursor. A direct-message mention can therefore reach the inbox up to an hour late. The keys `_dm_floor` and `_dm_listed` are opaque to the core.
- **refs.** Kind `message`, id `<channel>:<ts>`; `get` returns state `open` always.
- **actions.** `message.post {channel}` and `message.reply {channel, thread_ts}`; content is message text in the system's markup. `validate` fails with `invalid` (field `/target/channel`) if the user is not a member. `send` returns the permalink.
- `agent_policy`: `{action: {mcp: <server>, tool: <tool>}, effect: deny}` for each write tool of the Slack MCP server (`slack_send_message`, `slack_create_canvas`, `slack_add_reaction` and the other list, canvas, draft, schedule and file-upload tools), under both server names `plugin:slack:slack` and `slack`. Writes go through the outbox. Read tools have no rule.

A user without a token uses an agent-run source instead: a package `chat-pack` with `schedules: [{id: chat-poll, role: poll, skill: chat-poll, prompt: "Poll the chat channels.", interval: 15m, mcp_read: [{server: chat, tools: [search, read_channel, read_thread]}]}]`. Its scheduler entry is `source:chat-pack/chat-poll`; each run writes with `inbox.add` and `cursor.set` for source `chat-pack/chat-poll`, which the server accepts only from that source's poll session (API spec, `README.md` section 2.4).

## 8. Worked example: Confluence (`integration-confluence`)

Confluence Cloud pages, written from Markdown. Capabilities `{refs: false, poll: false, actions: true}`: the plugin has no refs and no poll, so its scheduler entry `poll:integration-confluence` ends `ok` without a call (section 1). It is off until listed under `plugins:`.

- **Configuration.** Config `{base_url, me}`: `base_url` is the Atlassian site (`https://example.atlassian.net`; a trailing `/wiki` is dropped), `me` the account's email. Secret `tracker_token`, the same secret name `integration-jira` declares, so one Atlassian API token serves both (secrets are stored by name, plugin README 3.7). Config is per plugin, so `base_url` and `me` are set again under `plugins.integration-confluence`. Requests send `Authorization: Basic <base64 of "<me>:<tracker_token>">`; a `tracker_token` that already contains `:` is used unchanged and `me` is not checked; otherwise a `me` that is not an email fails `init` `invalid` at `/config/me`. `init` reads `GET /wiki/rest/api/user/current`; a 401 is `unauthorized`.
- **API.** Pages are read and written with the v2 API under `/wiki/api/v2`. The body is the Markdown content converted to ADF (the converter of section 6, with Markdown tables converted to ADF tables) and sent as `{representation: "atlas_doc_format", value: <the ADF document as a JSON string>}`. Labels are added after the page is written with the v1 API, `POST /wiki/rest/api/content/{id}/label` with `[{prefix: "global", name}]`, because v2 cannot write labels. Images and attachments are not supported: a Markdown image stays text.
- **Content** of both actions: `{title, body, labels?}`. `title` is one line of 1 to 255 characters; `body` is Markdown, 1 to 200 000 characters; `labels` is up to 20 distinct strings without spaces.

| Action | Target (required) | validate | send |
|---|---|---|---|
| `page.create` | `{space, parent?}`; `space` a space key, `parent` a page id | The space exists (`GET /spaces?keys=<space>`), else `invalid` at `/target/space`; `parent` exists and is in the space (`GET /pages/{parent}`), else `invalid` at `/target/parent`; no current page in the space has the title (`GET /pages?space-id=<id>&title=<title>&status=current`), else `invalid` at `/content/title` | Reads the space for its id, `POST /pages` with `{spaceId, status: "current", title, parentId?, body}`, then the labels. `url` the page, `external_id` its id. No duplicate check beyond the title check (`already_existed` never set) |
| `page.update` | `{id, version?}`; `id` a page id, `version` set by validate | The page exists and is readable (`GET /pages/{id}`), else `invalid` at `/target/id`; a draft `version` that is not the page's current version is `conflict`; a new title held by another current page in the space is `invalid` at `/content/title`. Returns the target with `version` the current version | Reads the page; a current version other than `target.version` is `conflict` and nothing is written. Otherwise `PUT /pages/{id}` with `{id, status: "current", title, body, version: {number: <current + 1>}}`, then the labels. Labels are added; existing labels stay |

`preview` reads the space and the parent page (`page.create`), or the page, its space and its parent page (`page.update`). Titles: `Create a page in <space>: <title>`, `Update a page: <current title>`. `target_label` and `url`: the parent page's title and URL, or for a page at the top of the space the space as `<name> (<key>)` and its URL (`page.create`); the page's current title and URL (`page.update`). Lines, in plain words: `Action: create a new page` or `Action: replace the page's title and body`; `Space: <name> (<key>)`; `Parent page: <title>` (for `page.create` without a parent, `Parent page: none, at the top of the space`); for `page.create` `Title: <title>`; for `page.update` `Current title: <title>`, `New title: <title>` (or `New title: unchanged`) and `Current version: <n>; this writes version <n + 1>`; `Labels: <labels>` when there are any; `Body: <n> lines, shown as the text`. A failed read of the space or a parent shows the key or the page id instead. `text` is the body as it will read once sent: converted to ADF and back to Markdown, so headings, bold, italic, lists, links, code and tables show; panels, images and other Confluence features need not.

A page URL is the site, `/wiki` and the page's `_links.webui`, or `/wiki/pages/viewpage.action?pageId=<id>` when Confluence gives none.

Send failures: 400 and 404 are `invalid` with Confluence's error text in the reason (at most 300 characters), 401 and 403 `unauthorized`, 409 `conflict` (a version written meanwhile), 429 `rate_limited`, 5xx and an unreachable site `unavailable` (the outcome is unknown). When the page is written and adding the labels fails, the result is the labels' failure, with a reason that starts `The page was written (<url>)`; a retry of a `page.create` then fails validate, because the title exists.
