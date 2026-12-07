# Plexus behaviour specification

This part of the specification defines how the Plexus server behaves at run time: each state machine, its transitions, side effects, errors and recovery after a crash. It builds on the system design document ("the design") and does not repeat it. Where the design and this part differ, the design wins and the difference is a defect in this part.

Names are owned elsewhere and used here as written there: commands, arguments, effect classes, error codes and credential rules by the API specification (`api/registry.json`, `api/README.md`); entities, fields, enums, the events catalogue, configuration keys, files and doctor rules by the data specification (`data/`). Plugin supervision belongs to the plugin specification.

Each file covers one machine and ends with numbered acceptance scenarios. A build agent writes each scenario as a `node:test` case before the code. Credential and transport tests are in the API specification's `acceptance.md`; plugin supervision tests are in the plugin contract kit. This part tests state machines only.

| File | Machine |
|---|---|
| [server.md](server.md) | Server start-up, shutdown, lock, crash recovery |
| [auth.md](auth.md) | Credential lifecycles: session tokens, reviewer tokens, pairing, browser sessions |
| [zones.md](zones.md) | The three write zones, outside writes and commits |
| [actions.md](actions.md) | Action lifecycle, effective mode, approval, reviewer, chat approval, send, retry |
| [proposals.md](proposals.md) | Config proposals: tiers, states, auto mode |
| [jobs.md](jobs.md) | Job creation, status moves, card sections, archive |
| [runs-sessions.md](runs-sessions.md) | Runs, sessions, role leases, takeover, worktree removal |
| [mailbox.md](mailbox.md) | Messages, wake-ups, cursor acknowledgement, overdue |
| [needs-you.md](needs-you.md) | Items derived from state for the user: header and tray |
| [intake.md](intake.md) | Polling, cursors, de-duplication, set membership, agent-run sources |
| [scheduler.md](scheduler.md) | Entries, intervals, cron, working hours, overlap, missed runs |
| [storage.md](storage.md) | Retention, size report, backup, restore, history compaction |
| [plugins.md](plugins.md) | What the server does when a plugin is not ready |
| [migrations.md](migrations.md) | Format migrations and upgrade |
| [doctor.md](doctor.md) | Doctor checks and fixes |
| [roles.md](roles.md) | Orchestrator, job orchestrator, worker, reviewer and poll protocols |

## Conventions

**Notation.** State diagrams are ASCII: `A --event [guard] / effect--> B`. A transition not drawn is refused with `conflict` and changes nothing.

**Normative words.** "Must" and "must not" are requirements. "May" is a permission. Every "must" is covered by at least one acceptance scenario here or in the suite named above.

**Time.** All times come from an injected clock. Durations are the defaults of the configuration keys named beside them (data `config.md`).

**Ids.** Session, action, inbox item, event, message, reminder and proposal ids are ULIDs from an injected generator.

**Errors.** Every refusal uses one of the API's eight codes: `usage` (input fails its schema), `not_found`, `conflict`, `invalid` (well formed but breaks a rule), `forbidden`, `unsupported`, `unavailable`, `internal`. A plugin result code maps to one of them by the plugin specification's rule (`README.md` section 4.3).

**Scenario format.** `ID. Given … When … Then …`. Ids are `<prefix>-<nn>`, one prefix per file.

## The command step

Every command runs through `invoke` (API README section 1.2): command exists, authenticate, credential kind, caller restrictions, input schema, then the write below, then the reply. A write command does:

```
1 check preconditions   state machine guard; refuse conflict / not_found / invalid
2 plugin calls          outside the store lock; state is rechecked in step 4
3 write documents       each file atomically (zones.md)
4 commit state          one SQLite transaction: rows and their events
5 render                card Log and Sessions, charter Sessions, journal, action snapshots; rendered = 1
6 git commit            outside writes first, then the command's own paths, per repository
7 reply                 {ok, result, rev}
```

Rules:

1. Steps 3 and 4 must both complete for the command to succeed. If step 4 fails, the server must restore each file written in step 3 and return the error.
2. A document change that survived a crash without its step 4 row is kept and committed at start-up (server.md, R2).
3. Rendered views must be derivable from SQLite and the documents alone. An event inserted with `rendered = 0` is rendered in step 5; start-up renders any left over (server.md, R6).
4. Steps 5 and 6 may be deferred by up to 1 s and batched across commands. The reply must not wait for them, and they never fail the command.
5. The server serialises steps 1 to 4 across commands. Reads do not wait.
6. A send runs after its own step 4 and commits its result in a second transaction (actions.md).

## Events

Each state change records events of the types in the data specification's catalogue (`state.md` section 4), the only list. The API README section 4.3 maps commands to types. Each file names the types its machine records.

## Spec decisions

Decisions this part makes where the design and the owner specifications are silent. Each is the simplest choice found consistent with them.

| # | Decision | Where |
|---|---|---|
| D1 | A command writes documents, then commits SQLite. A document change without its row survives a crash and is committed at start-up. | this file |
| D2 | An action in `sending` at start-up becomes `failed` with code `interrupted`. It is never resent without the user's Retry. | server.md, actions.md |
| D3 | Shutdown closes the listener first, so clients see "server not running" rather than a new error. | server.md |
| D4 | A server restart does not end a review: the reviewer keeps its token and the decision timeout runs from the spawn time. | actions.md |
| D5 | When the user tightens an outlet to `ask` while an action awaits a reviewer, the action moves to `awaiting: user` and the reviewer is released at once. | actions.md |
| D6 | A send that times out is `failed` with code `timeout` and a note that the result is unknown. | actions.md |
| D7 | The server never changes a job's status by itself. A done job is archived only when no session, open action or proposed proposal remains. | jobs.md |
| D8 | Each started session records `report_to`, the role box of its starter when the starter holds a lease. News about it goes there, so it survives a takeover. | runs-sessions.md |
| D9 | Role leases have no expiry. A lease ends when its holder ends or another session takes it over. | runs-sessions.md |
| D10 | A `lost` session's token is refused but not revoked; it works again when the session is `live`. | auth.md |
| D11 | Wake-up text is fixed and carries no message content. | mailbox.md |
| D12 | A message left in an ended session's box stays overdue until the user acknowledges that box. | mailbox.md |
| D13 | An OS alert is shown once per needs-you item id each time the item appears. | needs-you.md |
| D14 | A proposal name cannot be reused in its run; a revision is a new proposal. | proposals.md |
| D15 | Missed scheduler firings coalesce into one run at the next eligible time. Interval entries are timed from the previous start. | scheduler.md |
| D16 | A "recent" backup for history compaction is one under 24 h old; compaction refuses paths that exist in the working tree. | storage.md |
| D17 | After an upgrade the user runs `plexus restart`; the CLI warns and doctor reports `version_mismatch` until then. | migrations.md |
| D18 | Minimum Node version is 22.13, the first 22.x release where `node:sqlite` loads without a flag. | doctor.md |

## Names introduced

Names this part adds. Every other name is the API's or the data specification's.

| Name | Kind | Meaning | Used in |
|---|---|---|---|
| `report_to` | session field, address | The box that receives news about the session | runs-sessions.md |
| W1–W4 | checks | Worktree removal checks at release | runs-sessions.md |
| V1–V3 | checks | Action validation | actions.md |
| C1–C3 | checks | History compaction checks | storage.md |
| R1–R8 | steps | Start-up recovery steps | server.md |
| `exited` | session `end_reason` | A poll session's process exited | intake.md |
| drafter box | rule | Where action news goes | actions.md |
| doctor check ids | finding ids | `node`, `server`, `lock`, `port`, `version_mismatch`, `format_version`, `store`, `schema`, `config`, `review_config`, `plugin_protocol`, `plugin_state`, `secrets`, `permissions`, `agent_mcp`, `overlays`, `delivery`, `schedules`, `backup`, `size`, `git_uncommitted` | doctor.md |
