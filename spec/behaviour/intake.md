# Intake polling and the inbox

A poll returns items and a new cursor. The server stores both in one transaction, so a failed poll changes nothing. Items are keyed per source, so the same item never appears twice. Item status and set membership are separate (data `state.md` section 2.2).

## Sources

| Source kind | Scheduler entry | Source id in commands | Runs as | Writes through |
|---|---|---|---|---|
| Integration poll | `poll:<plugin-id>`, for example `poll:integration-github` | — | The integration's `poll({config, cursor, jobs})` | The server, from the result |
| Agent-run source | `source:<package-id>/<name>` | `<package-id>/<name>` | A headless session with role `poll` | `inbox.add` and `cursor.set` |

`jobs` passed to `poll` lists the `tracked` refs of non-archived jobs for that system, so the plugin can watch them.

## Poll step (integration)

| # | Step | On failure |
|---|---|---|
| 1 | Read the source's cursor (`null` on the first run). | — |
| 2 | Call `poll`. | `{ok: false}`, timeout or crash: exit `failed` or `timeout`; cursor and items unchanged. |
| 3 | Validate each item against the integration's item schema. | An invalid item is skipped and logged; the rest are stored. |
| 4 | One transaction: upsert items (below), apply `sets`, store the new cursor. | Nothing stored; exit `failed`. |
| 5 | If any item is new: one `notice` to `role:orchestrator` with `data.items` = the new item ids. | — |

On the first run the plugin decides the baseline. The server stores what it returns like any other result. An integration's `plugins.<id>.backfill_hours` setting, when it declares one, tells it how much history to fetch on that first run; the core sets it back to 0 afterwards (data `config.md` section 3).

### When a poll runs

Besides its schedule (`poll:<plugin-id>`, data `config.md` section 4), a poll runs at once, as `schedule.run` starts one, when the integration is enabled (`plugin.enable`) and when a browser sign-in for it finishes. Enabling or finishing the sign-in does not wait for the next slot. A poll already running is not overlapped, and a missing entry is ignored.

Disabling an integration (`plugin.disable`) clears its poll cursor in the same write, and resets its `backfill_hours` to 0, so enabling it again baselines again instead of continuing from a stale cursor.

## De-duplication

Items are unique by `(source, key)`. A change is detected by comparing the stored fields with the incoming ones.

| Stored | Incoming | Result |
|---|---|---|
| none | item | Insert, status `new`, `in_set = 1`; `inbox.item` with change `seen`. |
| any | same fields | Nothing. |
| any status | different fields | Update fields; `inbox.item` with change `changed`. Status unchanged: a dismissed item stays dismissed. |

## Set membership

A result may carry `sets: [{name, keys[]}]`, each the complete current membership of one set (for example "review requested"). A set missing from a result is not treated as empty.

| Item was in set `name` | Now | Result |
|---|---|---|
| yes | absent | `in_set = 0`; `inbox.item` with change `left_set`. Status unchanged. |
| no (`in_set = 0`) | present | `in_set = 1`; change `returned`. |

The inbox shows items with `status = new` and `in_set = 1`.

## Inbox statuses

```
 new --inbox.accept--> accepted (final)
  |
  +--inbox.dismiss--> dismissed --inbox.restore--> new
```

| Command | Effect | Rule |
|---|---|---|
| `inbox.accept {id, job?, create?}` | local | From `new`; otherwise `conflict`. With `create`: creates a job (jobs.md) with the item as its `primary` ref and the source's default job type. With `job`: adds the item as a `tracked` ref. The item records the job. |
| `inbox.dismiss {id, reason?}` | local | From `new`. |
| `inbox.restore {id}` | local | From `dismissed`. |

Item text returned to the agent or reviewer credential is wrapped as `<external source="inbox:<source>" id="…">…</external>` (API README section 4.4).

## Agent-run sources

The scheduler starts a headless session: argv from the runtime's `launch` with role `poll`, permission files from `permissions(poll)`. The server records a session with role `poll`, mints its session token (auth.md) and passes it as `PLEXUS_TOKEN`.

| Rule | Value |
|---|---|
| Allowed calls | `read` commands, `inbox.add` and `cursor.set` for its own source, and `session.done`. Every other call is refused `forbidden` (API README section 2.4). |
| `inbox.add` | Same validation and de-duplication as above, one transaction per call. A repeat with the same fields changes nothing. |
| `cursor.set {source, cursor, set?}` | Stores the cursor, and with `set` the complete membership of one set, applied as above. |
| Timeout | The entry's timeout (default 10 min): the process is killed; exit `timeout`. Items already added stay. |
| End | Process exit ends the session (`exited`) and revokes its token. Exit code 0: `ok`; otherwise `failed`. |

## Events

`inbox.item {item_id, change, title}`, `inbox.status {item_id, from, to, job?}`.

## Worked example

Source `poll:integration-github`, cursor `c41`. `poll` returns items `example-org/app#412` (new) and `#398` (stored, `new`, same fields), `sets: [{name: review-requested, keys: [#412]}]`, cursor `c42`. Item `#377` is stored `new` and was in `review-requested`.

Result in one transaction: `#412` inserted `new`; `#398` unchanged; `#377` gets `in_set = 0` and leaves the inbox view but stays `new`; cursor `c42`. One `notice` with `data.items: [<#412 id>]` goes to `role:orchestrator`.

## Acceptance scenarios

IN-01. Given cursor `c41` and a poll that returns `{ok: false}`, then the cursor is still `c41` and no item changed.
IN-02. Given a poll returning a new key, then it is stored `new` and one `notice` with `data.items` goes to `role:orchestrator`.
IN-03. Given a stored item and the same item with the same fields, then nothing changes and no message is sent.
IN-04. Given a dismissed item and a changed version, then it stays `dismissed` and gets an `inbox.item` event with change `changed`.
IN-05. Given a `new` item in set S, when a result reports S without it, then it has `in_set = 0` and status `new`; when a result omits S, then it is unchanged; when S includes it again, then `in_set = 1`.
IN-06. Given a result with one invalid item among three, then the two valid items are stored and the cursor advances.
IN-07. Given a crash after `poll` returned and before step 4 committed, when the server restarts and polls again, then the items are stored once.
IN-08. Given `inbox.accept` with `create`, then a job exists with the item as its `primary` ref and the item is `accepted`.
IN-09. Given a `poll` session, when it calls `job.setSection`, then it is refused `forbidden`; when it calls `inbox.add` for another source, then it is refused `forbidden`.
IN-10. Given an agent-run source exceeding its timeout, then the process is killed, the exit is `timeout`, and items it added remain.
IN-11. Given a poll session that exits, then its session is `ended` and its token is refused.
