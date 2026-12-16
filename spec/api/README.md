# Plexus core API specification

Status: draft for review. API version 1. Authority: the Plexus system design document. This specification fixes what the design leaves open about the command registry and the three front ends generated from it. It does not repeat the design.

Every operation the server performs for a caller is a command in one registry. The CLI, the MCP server and the HTTP API are generated from that registry. A command has one name, one input schema, one result schema, one effect class, a fixed list of errors, and an idempotency class. The server checks the caller's credential against the effect class before anything else runs.

## Files

| File | Contents | Normative |
|---|---|---|
| `README.md` | Registry model, credentials and checks, errors, shared conventions, versioning, decisions, names | Yes |
| `registry.json` | Every v1 command with schemas, errors and an example. The generator input. | Yes; wins over the tables |
| `schemas/registry.schema.json` | JSON Schema of `registry.json` | Yes |
| `commands/<group>.md` | Per-group tables and per-command notes, rendered from `registry.json` | Generated |
| `http.md` | Routes, headers, envelope, statuses, SSE, pairing, server start-up handshake, `/health` | Yes |
| `cli.md` | CLI syntax, folders and credential, dashboard links for `user` commands, output, exit codes, client-only commands (`init`, start at login, `restore`, `uninstall`) | Yes |
| `mcp.md` | MCP tool naming, schemas, credential filtering, results | Yes |
| `acceptance.md` | Numbered acceptance tests for this specification | Yes |
| `tools/render.mjs` | Checks `registry.json` (names, codes, examples against schemas) and renders `commands/` | Tool |

`node tools/render.mjs` must exit 0 before any change to `registry.json` is merged.

## 1. The registry model

### 1.1 Command entry

Each entry in `registry.json` `commands[]` has these fields (schema: `schemas/registry.schema.json`).

| Field | Meaning | Rule |
|---|---|---|
| `name` | `<noun>.<verb>`, each part camelCase, e.g. `job.setFields` | Unique. Never reused for another meaning. |
| `group` | One of the 17 groups in `groups` | Groups only organise documentation and help. |
| `cli` | Words after `plexus` | Unique across commands. See `cli.md`. |
| `positional` | Args the CLI takes positionally, in order | Each must be an arg. |
| `summary` | One sentence | Used for CLI help and MCP tool descriptions. |
| `effect` | `read`, `local`, `review`, `user` or `client` | Decides who may call (section 2). |
| `callers` | Credential kinds accepted | Derived from `effect` unless the entry states an exception. |
| `transport` | Subset of `cli`, `mcp`, `http` | `client` commands are `cli` only. |
| `args` | JSON Schema 2020-12 of the input object | `additionalProperties: false` at the top level. |
| `result` | JSON Schema of the result value | Results may gain fields in a minor version. |
| `errors` | `[{code, when}]`, command-specific | Common errors (1.3) apply to every command and are not listed. |
| `idempotent` | `yes`, `keyed` or `no` | Section 4.6. |
| `paginated` | Whether the command takes `limit` and `cursor` and returns a page | Section 4.5. |
| `text_args` | String args the CLI also reads from a file or stdin | `cli.md`. |
| `since` | Plexus version that added the command | `1.0.0` for every v1 command. |
| `deprecated` | Version that deprecated it | Optional. |
| `notes` | Behaviour that the schemas do not show | Normative. |
| `example` | `{input, output}` | Input must validate against `args`. Output is the result, or a short description in parentheses where the full value is long. |

Shared schemas (`JobId`, `Action`, `Message` and so on) are under `$defs` in `registry.json`. They are the API's views of entities. The data specification owns how those entities are stored. Some view fields are derived on each read and not stored: Job `pending`, `archived`, `sections`, `charter`, `notes`, `note`, `runs` and `sessions`; Session `lease`, `unacked` and `delivery_overdue`; Message `acked`; Action `canonical`.

### 1.2 How the server runs a command

The server runs every command through one function, `invoke(name, input, caller)`. The front ends only translate to and from it. The steps run in this order, and the first failure ends the call.

| Step | Check or action | Failure |
|---|---|---|
| 1 | The command exists and the transport is in its `transport` | `not_found` (HTTP 404, unknown route) |
| 2 | Authenticate: a valid token or browser cookie (section 2.2); a session token also gives the caller's session | `forbidden`, HTTP 401 |
| 3 | The credential kind is in `callers` | `forbidden`, HTTP 403 |
| 4 | Caller restrictions (section 2.4) | `forbidden` |
| 5 | `input` validates against `args` | `usage` |
| 6 | Run the command in one store transaction: state checks, plugin calls, writes | Command errors |
| 7 | Append the command's events in the same transaction, then commit | `internal` |
| 8 | Run renderers (journal, card Log, SSE feed); commit documents to git | Logged; never fails the call |
| 9 | Return `{ok: true, result, rev}` | |

Authentication comes before validation, so an unauthenticated caller learns nothing about argument shapes. A command that fails at step 6 writes nothing and appends no event.

Plugin calls inside step 6 hold no store lock while they wait. The server reads state, calls the plugin, then rechecks state in the write transaction. If state changed in between, the command fails with `conflict`.

### 1.3 Errors

Every failure has the same shape on every transport.

```json
{"ok": false,
 "error": {"code": "conflict",
           "message": "Action 3W1Z6Y0D is sent; only submitted actions can be approved",
           "details": {"state": "sent"},
           "command": "outbox.approve",
           "request_id": "01JQ9D2B7C8E0F1G2H3J4K5M6N"}}
```

| Code | Meaning | HTTP | CLI exit |
|---|---|---|---|
| `usage` | The input fails the args schema, or args conflict | 400 | 2 |
| `not_found` | A named entity or the command does not exist | 404 | 3 |
| `conflict` | The entity's state or revision does not allow the change now | 409 | 4 |
| `invalid` | The input is well formed but breaks a rule (type schema, policy rule, limits) | 422 | 5 |
| `forbidden` | No valid credential (HTTP 401), or the credential may not do this (HTTP 403) | 401 / 403 | 6 |
| `unsupported` | The selected plugin does not support the operation | 501 | 7 |
| `unavailable` | The server is not running, or a plugin needed for the call is disabled, crashed, timed out or returned a transient error | 503 | 8 |
| `internal` | A bug. The message says to run `plexus doctor` | 500 | 1 |

Common errors, which apply to every command and are not listed per command: `usage` for schema failures, `forbidden` from steps 2 to 4, `unavailable` when the server is down (CLI and MCP only), `internal`.

`message` is one plain sentence for a person. Callers must branch on `code` and `details`, never on `message`. `details` keys used by more than one command:

| Key | Set with | Meaning |
|---|---|---|
| `current_rev` | `conflict` from `expect_rev` | The entity's revision now |
| `current` | `conflict` from a hash mismatch | The current `content_sha256` or plan hash |
| `errors` | `usage`, `invalid` | `[{path, message}]`, JSON Pointer paths into the input |
| `reason`, `plugin_code` | Errors from a plugin result `{ok: false, code, reason}` | The plugin's reason and code |
| `matches` | `invalid` for an ambiguous short id | The full ids it matches |

A plugin result `{ok: false, code, reason}` maps to an API error code by the rule in the plugin specification (`README.md` section 4.3), with the plugin's code in `details.plugin_code` and its reason in `details.reason`.

## 2. Credentials and checks

### 2.1 Effect classes

| Effect | Agent | Reviewer | User | Used for |
|---|---|---|---|---|
| `read` | Yes | Yes | Yes | Every query |
| `local` | Yes | No | Yes | Card, run, session, mail, inbox, draft, submit and `config.propose` commands |
| `review` | No | Yes | Yes | `outbox.approve`, `outbox.reject` |
| `user` | No | No | Yes | Policy, config, config proposals, secrets, plugins, packages, backup, auth, opening files, server stop |
| `outward` | No | No | No | The send itself. No registry command has this effect; only the server's send path runs it. |
| `client` | — | — | — | Commands that run in the local shell without the server (`cli.md` section 6) |

Two exceptions exist. `outbox.approveFromChat` has `callers: ["agent"]`: only the agent credential with a session token may call it, only from a session that holds the orchestrator or a job orchestrator lease, and only where the outlet has `chat_approval: true` for the action.

A second exception: `config.propose` has `callers: ["agent"]`, because a proposal belongs to an agent session and the user can edit config files directly.

The user credential reaches the server only from the dashboard (browser cookie) and the tray app (user token). No CLI or MCP path presents it. The CLI form of a `user` command prints a dashboard link instead of calling the server (`cli.md` section 3).

### 2.2 Tokens and how they are presented

There are three credential kinds: agent, user and reviewer. The agent credential has two token forms.

| Credential | Token | Format | Where it lives | Bound to |
|---|---|---|---|---|
| Agent | File token | `pxa_` + 43 base64url characters (32 random bytes) | `.plexus/agent.token`, mode 0600 (owner-only ACL on Windows) | Nothing |
| Agent | Session token | `pxa_` + 43 base64url characters | The session's environment as `PLEXUS_TOKEN`; the server keeps only its SHA-256 | One session and its role |
| User | User token | `pxu_` + 43 base64url characters | OS secret store, service `plexus`, account `user-token` | Nothing |
| User | Browser cookie `plexus_session` | 32 random bytes, base64url | The browser; the server keeps a browser session row | One browser session |
| Reviewer | Reviewer token | `pxr_` + 43 base64url characters | The reviewer session's environment as `PLEXUS_TOKEN`; the server keeps only its SHA-256 | One reviewer session and one action |

Tokens are presented as `Authorization: Bearer <token>`; the cookie as the cookie. The prefix lets the server and secret scanners recognise the kind. The server compares hashes in constant time. A token with a known prefix that matches nothing is refused with HTTP 401.

The server mints a session token in `session.start` and passes it to the host plugin, which sets it in the new session's environment. The server mints one for each poll run it starts. A session the user starts by hand calls `session.register` with the file token and receives its session token in the result; the CLI or MCP server that called it caches the token in an owner-only file in the OS cache folder, keyed by the host session id, and both read it there on later calls from that host session (`cli.md` section 2). The returned `environment` lines (`PLEXUS_TOKEN=<token>`) are an optional override. A session token is revoked when its session is released or ends, and when `session.register` issues a new one for the same session. While a session is `lost` its token is refused (section 2.4) but not revoked; it works again when host reconciliation finds the session `live`. Restarting the server does not revoke session tokens.

The file token identifies no session. It serves sessions the user starts by hand until they register, and the user's own shell. Spawned sessions are denied reading `.plexus/agent.token` and the session token cache, so a spawned session cannot act as a sessionless agent or as a hand-started session.

The server issues a reviewer token when it starts a reviewer session and revokes it when that session ends or the action leaves `submitted`.

The browser cookie is not the user token. It is created by the pairing exchange (`http.md` section 5) and expires 30 days after its last use. `auth.signOut` and `auth.rotate {credential: user}` end browser sessions.

### 2.3 Who the caller is

The server builds the caller from the credential alone. A caller cannot set its session, `from` or `actor`.

| Credential | Caller | Message `from` |
|---|---|---|
| User token or cookie | `{credential: user, client}` | `user` |
| Agent file token | `{credential: agent, client}` | `agent` |
| Agent session token | `{credential: agent, session, role, client}` | `session:<id>` |
| Reviewer token | `{credential: reviewer, session, role: reviewer, client}` | `session:<id>` |

`client` comes from `X-Plexus-Client` (`dashboard`, `tray`, `cli`, `mcp`, `other`), the anti-CSRF header (`http.md` section 2). It is recorded in events. A user approval's `via` comes from the transport instead: `dashboard` for the cookie, `tray` for the user token.

### 2.4 Caller restrictions (step 4)

| Rule | Result when broken |
|---|---|
| A session token's or reviewer token's session is in state `starting` or `live`. | `forbidden` |
| A session with role `poll` may call only `read` commands, `inbox.add`, `cursor.set` and `session.done`. | `forbidden` |
| From the agent credential, `inbox.add` and `cursor.set` need the session token of a poll session, and accept only the source its schedule entry runs. | `forbidden` |
| A session with role `reviewer` may call only `read` commands, `outbox.approve` and `outbox.reject`. (Its credential already enforces this.) | `forbidden` |
| From the agent credential, commands that act on "the caller's session" (`session.done` with no `session`, `session.takeover`, `state.set`, `outbox.approveFromChat`, `mail.read` and `mail.ack` with no `box`) need a session token. | `forbidden` |

Because the session comes from the token, these rules are enforced, not advisory. A session can act only as itself.

### 2.5 Approval rules

The effective mode of a submitted action is the stricter of the mode fixed at submit and the outlet's current mode, in the order ask, review, auto. `outbox.approve` and `outbox.reject` with the reviewer credential also require all of:

1. The effective mode is `review`.
2. The action's `review_session` equals the caller's session.
3. The action's `drafted_by.session` is not the caller's session.

Otherwise the server returns `forbidden`. The user credential may approve or reject any `submitted` action in any mode.

## 3. Content hash

An approval binds the exact target and content. `content_sha256` is the lower-case hex SHA-256 of the UTF-8 bytes of the RFC 8785 canonical JSON (JCS) of this object:

```json
{"integration": "<id>", "action": "<name>", "target": {…}, "content": <string or JSON value>}
```

JCS sorts object keys by UTF-16 code units, removes insignificant white space and writes numbers in their shortest form. Test vector:

```text
input  {"integration":"github","action":"comment","target":{"repo":"example-org/app","number":412},"content":"Rebased on main; CI is green."}
JCS    {"action":"comment","content":"Rebased on main; CI is green.","integration":"github","target":{"number":412,"repo":"example-org/app"}}
sha256 295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944
```

The server computes the hash at draft and on every edit. The action's `canonical` field holds the JCS text, so a client can check the hash itself. Approvers send the hash of what they were shown; the server refuses (`conflict`) when it differs from the stored one. The same canonical-JSON hash is used for `plan_sha256` in `package.inspect` and `storage.compactHistory`, and for a config proposal's `sha256`.

## 4. Shared conventions

### 4.1 Names and values

- Arg and result keys are `snake_case`, as in the design's data (`waiting_on`, `content_sha256`).
- Times are ISO 8601 to the second. Input may use `Z` or an offset. Output always uses a numeric offset in the user's configured time zone.
- Job ids are slugs (`^[a-z0-9]+(-[a-z0-9]+)*$`, 1–64 characters). Run ids are `<n>` or `<series>-<n>`. The data spec owns id and label formats (`data/README.md` section 4); the registry `$defs` copy its patterns.
- Entity fields are the data spec's columns with these renames: `*_at` times drop the suffix (`created_at` → `created`, `started_at` → `started`, `ended_at` → `ended`) except `done_at` and `resolved_at`; Message `box` is `mailbox` and `from` is `from_actor`; `action` is `action_id` in Message and Session.
- Session, action, inbox item, message, reminder and event ids are ULIDs. Inputs also accept the short form: the last 8 characters, case-insensitive. A short form that matches several ids fails with `invalid` and `details.matches`. Human output shows the short form.
- Unknown args fail with `usage`. Clients must ignore unknown result fields.

### 4.2 Revisions and conflicts

Two kinds of revision exist.

| Name | Scope | Value | Changes when |
|---|---|---|---|
| `rev` on an entity | One job (its `job.md`), one charter, `STATE.md`, one action | Opaque string. For a document, the first 16 hex characters of the SHA-256 of the file; for an action, a decimal integer. | Any change to that entity, including a hand edit of the file. |
| Global `rev` | The whole store | Integer: the sequence number of the last event (`events.seq`) | Every committed write transaction; a command that appends n events grows it by n. Returned in every success envelope, the `X-Plexus-Rev` header and the SSE feed. |

Clients compare an entity `rev` for equality only. Commands that change a job, charter, `STATE.md` or action accept an optional `expect_rev`. When it is given and differs from the entity's current `rev`, the command fails with `conflict` and `details.current_rev`, and writes nothing. When it is omitted, the change applies to the current state. Section commands replace or append one section, so concurrent writers to different sections do not lose each other's text even without `expect_rev`. The dashboard must always send `expect_rev`. When the document does not exist yet, its `rev` is `null`; an `expect_rev` other than `null` then fails with `conflict` and `details.current_rev: null`.

Example: the dashboard loaded `node22` at `rev` `3f9a1c0e5b7d2a64`; an agent has since changed a section.

```http
POST /api/cmd/job.setSection
{"id":"node22","section":"Next steps","text":"Pin the image digest.","expect_rev":"3f9a1c0e5b7d2a64"}

409 {"ok":false,"error":{"code":"conflict","message":"Job node22 changed since it was loaded","details":{"current_rev":"a7e20c4b19f3d856"},"command":"job.setSection","request_id":"01JQ…"}}
```

The page refetches `job.show`, shows the user the new text beside theirs, and retries with `expect_rev: "a7e20c4b19f3d856"`.

### 4.3 Events

Event types are those of the events catalogue in the data specification (`state.md` section 4); it is the only list. Every successful command that changes state appends at least one event in its transaction. Commands map to types as follows.

| Commands | Event types |
|---|---|
| `job.create`, `inbox.accept` with `create` | `job.created` |
| `job.setFields` | `job.updated` |
| `job.move` | `job.status` when the status changes, `job.updated` for rank and labels, `job.restored` when an archived job leaves `done` |
| `job.setSection` | `job.section` |
| `job.setCharter` | `job.charter` |
| `job.log`, `job.decide` | `job.log`, `job.decision` |
| `state.set` | `state.changed` |
| `reminder.add`, `reminder.done` | `reminder.state` |
| `run.create`; `run.report`, `run.abandon` | `run.created`; `run.status` |
| `session.start`, `session.register` | `session.started`, and `lease.changed` when a lease is taken |
| `session.confirm`, `session.release` | `session.state` |
| `session.done` | `session.done`, and `message.created` for the `worker_done` message |
| `session.takeover` | `lease.changed` |
| `mail.send`; `mail.ack` | `message.created`; `message.acked` |
| `inbox.add`, `cursor.set` | `inbox.item` (only when something changed) |
| `inbox.accept`, `inbox.dismiss`, `inbox.restore` | `inbox.status` |
| `outbox.draft`, `outbox.edit`, `outbox.submit`, `outbox.discard`, `outbox.approve`, `outbox.reject`, `outbox.approveFromChat`, `outbox.retry`, `custom.propose` | `action.state` |
| `policy.set` | `policy.changed` |
| `config.set`, `host.use` | `config.changed` |
| `config.propose`, `config.applyProposal`, `config.rejectProposal` | `proposal.state`; an applied proposal also `config.changed` or `policy.changed` |
| `secret.set`, `secret.delete` | `secret.changed` (the name only) |
| `package.add`, `package.remove`; `plugin.enable`, `plugin.disable`, `plugin.restart` | `package.changed`; `plugin.state` |
| `schedule.run` | `schedule.run` when the run ends |
| `backup.create`; `storage.compactHistory` with `plan` | `backup.created`; `history.compacted` |
| `auth.signOut`, `auth.rotate` | `auth.changed` |

Changes the server makes on its own also use catalogue types: `action.state` on the send path, `session.state` from host reconciliation, `delivery.failed`, `inbox.item` from integration polls, `schedule.run`, `plugin.state`, `job.archived`, `retention.run`, `migration.applied`.

Event `data` never holds secret values. It holds action content only as `content_sha256`.

### 4.4 External content in results

Results sent to the agent or reviewer credential wrap these fields as `<external source="…" id="…">…</external>`. Results sent to the user credential are not wrapped.

| Field | `source` |
|---|---|
| Inbox item `title`, `summary`, `body` | `inbox:<source>` |
| `ref.get` `title` | `ref:<system>` |
| Run report `body`, unless the caller is the run's own session | `report` |
| Message `body` whose `from` is not `user` or `server` | `mail` |
| Action `content` and `preview`, for the reviewer credential only | `action` |
| Proposal `files[].diff`, unless the caller is the proposing session | `proposal` |

Inside the text, the server replaces every `</external` with `<\/external`, so the wrapped text cannot close the envelope. The `id` is the entity's id. Wrapped fields keep their JSON type (string), so the result still validates.

### 4.5 Pagination

Paginated commands take `limit` (1–500, default 50) and `cursor`, and return `{items, next_cursor}`. `next_cursor` is `null` on the last page. A cursor is opaque, encodes the last item's sort key, and stays valid across restarts. A malformed cursor fails with `usage`. Items written after the first page may appear on later pages; no item appears twice. Each command's notes state its order.

### 4.6 Idempotency

| Class | Meaning | Client rule |
|---|---|---|
| `yes` | Repeating the call with the same input leaves the same state and returns an equal result (except times and `rev`). | May retry. |
| `keyed` | The input carries a natural key (`job.create` id, `inbox.add` source and key, `package.add` id and version, `config.propose` id). A repeat finds the existing entity: `conflict` for `job.create` and `config.propose`, an update for `inbox.add`, the existing package for `package.add`. | May retry. |
| `no` | A repeat makes a second change (a second run, a second message, a second send attempt). | Must not retry automatically. After a transport error, read the state first. |

The CLI and MCP server never retry. The dashboard and tray retry only `read` and `yes` commands.

## 5. Versioning

- `api` is an integer, 1 for this specification. The server reports it in `server.json`, `/health` and `registry.list`.
- Within one `api` value the server may add commands, add optional args, add result fields, add enum values to results, and add error conditions under existing codes. It must not remove or rename a command, arg or result field, make an optional arg required, or change a field's meaning.
- A command to be removed is first marked `deprecated` with the version. It stays until the next `api` value.
- The CLI, the MCP server and the server ship in one npm package, so they normally share a version. The CLI and MCP server read `api` from `/health`. If it differs from their own, every call fails with `unavailable` and the message "Plexus server API N differs from client API M; restart the server (plexus restart)". If only `version` differs, they proceed and the CLI prints one warning line to stderr.
- `since` records the Plexus version that added each command, for documentation and for `registry.list` consumers.
- Plugins add no commands in v1. The plugin protocol version (`protocol: 1`) is separate from `api`.

## 6. Spec decisions

Choices the design leaves open, made the simplest way consistent with it. Each is open for review.

| # | Decision |
|---|---|
| SD-1 | A sixth effect class, `client`, covers `init`, `start`, `mcp`, `open`, `restore` and `uninstall`, which must work without a running server. They are CLI-only and never reach the registry's `invoke`. |
| SD-2 | No registry command has effect `outward`. Sends happen inside `outbox.submit` (auto), `outbox.approve`, `outbox.approveFromChat` and `outbox.retry`, through the server's one send path. |
| SD-3 | Eight error codes: the design's six plus `unavailable` (server or plugin down, timeout, rate limit) and `internal` (bug). |
| SD-4 | `forbidden` covers both "no valid credential" (HTTP 401) and "credential may not" (HTTP 403); one CLI exit code. |
| SD-5 | Event types come only from the data specification's catalogue; section 4.3 maps commands to them. |
| SD-6 | Revisions: an opaque string `rev` per job, charter, `STATE.md` and action (a file hash for documents, an integer for actions); one global integer `rev` per committed transaction, carried by SSE. `expect_rev` is optional except for the dashboard. |
| SD-7 | `content_sha256` hashes the JCS form of `{integration, action, target, content}`, so the target is bound. Content may be a string or a JSON value. |
| SD-8 | Short ids are the last 8 ULID characters (the random part), so two ids made in the same millisecond still differ. |
| SD-9 | Cursor pagination with `limit` ≤ 500; no offsets. |
| SD-10 | Three idempotency classes; no client ever retries a `no` command, so no request-id store is needed. |
| SD-11 | No CLI or MCP path presents the user credential. The CLI form of a `user` command prints a credential-free dashboard link (`cli.md` section 3); the user runs the command there. The only client commands that touch the user token are `open` (to make a pairing link it never prints), `init` and `restore` (to create it if missing) and `uninstall` (to stop the server, then delete it). Runtime permission files deny agent sessions `plexus open`, `plexus init`, `plexus restore` and `plexus uninstall`, and deny every spawned session (worker, reviewer, poll, orchestrator) reading `.plexus/agent.token` and the session token cache folder (`cli.md` section 2). |
| SD-12 | Headers: `Authorization: Bearer`, `X-Plexus-Client` (the custom anti-CSRF header, required on `/api` requests), and response headers `X-Plexus-Rev` and `X-Plexus-Request-Id`. The caller's session comes from its token, never from a header. |
| SD-13 | Token formats with kind prefixes `pxa_`, `pxu_`, `pxr_`. |
| SD-14 | The browser cookie `plexus_session` holds a server-side browser session id, not the user token, so sign-out and rotation can revoke it. Lifetime 30 days from last use. |
| SD-15 | Pairing codes are held in server memory only. A restart voids unused links. |
| SD-16 | Folder discovery: the config folder from `PLEXUS_CONFIG_DIR`, else the platform default; the data folder from `--data`, `PLEXUS_DATA`, the pointer file `location.json`, then `~/plexus-data` (`cli.md` section 2). |
| SD-17 | `/health` answers without a credential with a minimal body; details need any valid credential. |
| SD-18 | Session roles are spelled `orchestrator`, `job_orchestrator`, `worker`, `poll`, `reviewer`. Role leases are named `orchestrator` and `job_orchestrator:<job>`. |
| SD-19 | Mailbox addresses: `user`, `role:orchestrator`, `role:job_orchestrator:<job>`, `session:<id>`. Message kinds: `chat`, `request`, `question`, `answer`, `notice`, `worker_done`. Action, inbox, session and proposal news is a `notice` with the entity's field set. Only the user may send `chat` and `request`; only the server writes `worker_done`. A message is acknowledged when its `seq` is at or below the box's acknowledged position. |
| SD-20 | Action state `discarded` closes a draft, submitted or rejected action, or (user only) a failed one, without sending. `outbox.edit` works in `draft`, `submitted` and `rejected` and always returns the action to `draft`. |
| SD-21 | `session.register` receives only the variables named in the host plugin's `whoami_env`, which the CLI reads from `host.status`; no other part of the caller's environment leaves the caller. |
| SD-22 | Poll and reviewer sessions are restricted by role at step 4 (2.4), in addition to their runtime permission profile. |
| SD-23 | The server wraps external fields in results for agent and reviewer credentials (4.4), so every transport and every client gets the envelope without its own code. |
| SD-24 | Commands that act on something the user must see first use a confirm hash: `package.inspect` then `package.add {confirm}`, `storage.compactHistory` dry run then `{plan}`, and a proposal's `sha256` then `config.applyProposal {confirm}`. |
| SD-25 | `backup.create` writes bundles of the data and config folders and a database copy into a new `plexus-backup-<yyyymmddThhmmss>` folder under the target. "A recent backup" for `compact --history` means one in the last 24 hours. |
| SD-26 | A reviewer may decide only the action its session was started for (2.5); that also guarantees it never approves its own draft. |
| SD-27 | `outbox.approve`, `outbox.approveFromChat`, `outbox.retry` and `outbox.submit` under auto return after the send finishes or times out, with state `sent` or `failed`. |
| SD-28 | `job.decide` refuses text that starts with a date, because the server adds the date. `run.report` refuses a body without the six report headings. |
| SD-29 | MCP tools are built from the MCP server's bundled registry, filtered by its credential kind, without asking the server. |
| SD-30 | HTTP reads are `GET /api/q/<name>` with query-string args, and also accept `POST /api/q/<name>` with a JSON body for long inputs. Writes are `POST /api/cmd/<name>`. Request bodies are limited to 5 MB. |
| SD-31 | `inbox.add` and `cursor.set` accept only agent-run sources that an installed package declares, called by that source's poll session; integration polls write the inbox inside the server. |
| SD-32 | Plugins contribute no registry commands in v1. Dashboard `action` contributions bind only `read` and `local` commands; renderer modules only draw and get no way to call commands. The core always draws the approval view. |
| SD-33 | `plexus doctor` works without the server, writes nothing, and exits 9 when it reports a failing finding. |
| SD-34 | Session tokens (2.2): `session.start`, `session.register` and the scheduler mint an agent token bound to one session and its role; the server stores only its hash. This is the same agent credential kind, so effect classes do not change. |
| SD-35 | Agents change the config folder only through `config.propose`. The server validates the files and records their hashes, and applies the proposal on `config.applyProposal` (user), or at once when its tier is `custom` and `proposals.custom` in `plexus.yaml` is `auto`. A proposal of tier `protected` (`plexus.yaml` or `custom/ui/tokens.css`) is always applied by the user. |
| SD-36 | A submitted action's effective mode is the stricter of its mode at submit and the outlet's current mode (2.5). |
| SD-37 | Needs-you items are derived from state in `board.show`; there is no separate notification record or acknowledgement. |

## 7. Names introduced

Names this specification adds that other parts use as written here.

| Name | Meaning | Where used |
|---|---|---|
| Effect `client` | CLI-only, no server | Registry, CLI |
| Error codes `unavailable`, `internal` | See 1.3 | All transports |
| `rev` (entity), global `rev`, `expect_rev` | Revisions, 4.2 | Data spec (storage), UX (editor, SSE) |
| `X-Plexus-Client`, `X-Plexus-Rev`, `X-Plexus-Request-Id` | HTTP headers | HTTP, CLI, MCP, tray, dashboard |
| `pxa_`, `pxu_`, `pxr_` | Token prefixes | Init, secret store, host plugins |
| Agent file token, session token | The two agent token forms (2.2) | Data (session token hash), host plugins, behaviour |
| OS secret store service `plexus`, account `user-token` | Where the user token lives | Init, tray |
| Cookie `plexus_session`; table `browser_sessions` | Browser sign-in | Data, UX |
| `/pair?code=`, `/health`, `/api/events`, `/api/q/`, `/api/cmd/` | HTTP endpoints | UX, tray |
| Dashboard route `#/cmd/<name>?<args>` | Where a CLI `user` command's link opens (`cli.md` section 3) | UX |
| `PLEXUS_TOKEN`, `PLEXUS_DATA`, `PLEXUS_CONFIG_DIR` | Environment variables | Host plugins, CLI, MCP, data |
| `server.json` fields `pid, port, version, api, format_version, started` and `server.lock` fields `pid, host, started` | Handshake and lock | Behaviour (start-up), data |
| Roles `job_orchestrator`, `reviewer`, `poll` (spelling) | Session roles | All |
| Lease names `orchestrator`, `job_orchestrator:<job>` | Role leases | Behaviour, data |
| Addresses `user`, `role:…`, `session:<id>` | Mailboxes | Behaviour, data, UX |
| Message kinds `chat`, `request`, `question`, `answer`, `notice`, `worker_done` | Message types | Behaviour, data, UX, instruction text |
| Message `acked` (derived), `resolved_at` | Acknowledgement and request resolution | UX, data |
| Action state `discarded`; action fields `review_session`, `drafted_by`, `awaiting`, `canonical`, `rejection`, `error` | Outbox | Data, behaviour, UX |
| Approval `by` (`user`, `reviewer`, `policy`), `reviewer`, `via` (`dashboard`, `tray`, `chat`, `review`, `auto`) | Approval record | Data, UX |
| Session fields `done_at`, `runtime`, `keep_open`, `action`, `lease`, `unacked`, `delivery_overdue` | Session view | Data, behaviour, UX |
| Run status set `planned, running, done, partial, failed, abandoned` and run `tier`; Run `work` | Runs | Data |
| Command-to-event mapping in 4.3, with types `job.charter`, `state.changed`, `session.done`, `secret.changed`, `history.compacted`, `auth.changed`, `proposal.state` | Events | Data (catalogue), behaviour |
| Job API fields `fields` (type fields), `pending` (count), `archived`, `note` | Job view | Data, UX |
| `CardModel` fields `kind, id, title, tile, status, labels, refs, pending, attention, rank, ext` | Card model | UX, plugin (cardRenderer input) |
| `board.show` `needs_you` kinds `approval, question, failed_delivery, failed_send, backup, storage, plugin, schedule, proposal` | Needs-you items | UX, tray |
| `plan_sha256`, `confirm`, `plan` | Confirm hash pattern | Plugin spec (package install), UX |
| Proposal fields `id, job, run, name, state, reason, tier, files[path, change, sha256, base_sha256, diff], sha256, proposed_by, decision, commit`; states `proposed, applied, rejected`; tiers `protected, custom` | Config proposals | Data, UX, behaviour |
| `plexus.yaml` key `proposals.custom` (`ask` or `auto`, default `ask`) | Proposal auto-apply | Data (config reference) |
| Agent-run source id `<package>/<source>` | Ids for `inbox.add` and `cursor.set` | Plugin spec (manifest), data |
| Schedule ids `core:<name>`, `poll:<plugin-id>`, `source:<package>/<name>`; `last_exit` `ok, failed, timeout, skipped` with `last_reason` | Scheduler entries | Behaviour, data |
| Config keys used here: `server.port`, `retention.*_days`, `backup.warn_after_days`, `storage.warn_size_gb`, `timezone`, `review.decision_timeout_minutes`, `delivery.overdue_after` | Config used by this spec | Data (config reference) |
| `host.status` capability `whoami_env` | Variables `session.register` forwards | Plugin (host manifest) |
| Exit code 9 | Doctor found failures | CLI |
