# Scheduler

The server's scheduler is the only scheduler. Each entry fires on an interval or a cron expression, optionally only in working hours, and never overlaps its own previous run. Missed firings coalesce into one run. Entry ids, defaults and the override key are in the data specification (`config.md` section 4).

## Entries

| Field | Meaning |
|---|---|
| `id` | `core:<name>`, `poll:<plugin-id>` or `source:<package-id>/<name>`. |
| `interval` or `cron` | Exactly one. Interval at least `1m`. Cron has five fields, evaluated in `timezone`. |
| `working_hours` | `true`: fire only inside the `working_hours` setting. A `null` setting means always inside. |
| `timeout` | Default 10 min. |
| `owner` | `core`, a plugin id or a package id. |
| `enabled` | Default `true`. Entries of an owner plugin that is not `ready` are skipped. |

The user overrides an entry with `schedules.<entry-id>` in settings.

Core entries (data `config.md` section 4): `core:archive`, `core:retention`, `core:backup-check`, `core:size-report`, `core:sessions-reconcile`, `core:worktree-sweep`, `core:delivery`, `core:timers`, `core:refs-refresh`.

## Per-entry machine

```
 idle --due [in hours, owner ready]--> running --exit 0--> idle (ok)
  |  ^                                   |  \--error--> idle (failed)
  |  +--due [not in hours]: skipped -----+   \--timeout--> idle (timeout; child killed)
  |                                      |
  +--due while running: skipped (overlap), not queued
```

`running_since` on the entry's row is the no-overlap lock. An entry stays `running` in `schedule.list` until the run's exit is recorded. A lock left by a previous server process, or older than the timeout, is cleared at start-up and the run is recorded `failed` with reason `interrupted`.

## Timing rules

1. **Interval.** Next due = previous run's start + interval. If that time has passed when computed, next due = now.
2. **Cron.** Next due = the next cron match after the previous due time. A cron time skipped by a daylight-saving shift fires the same distance after the shift; a wall time repeated by a shift fires once, at its first occurrence.
3. **Working hours.** A firing outside working hours is not run. One `skipped` exit with reason `outside_hours` is recorded per closed period. The entry runs at the first due time inside the next period; for an interval entry, that is the period's start.
4. **No overlap.** At most one run per entry. A firing while running is recorded `skipped` with reason `overlap`.
5. **Missed runs.** After start-up or a clock jump, an entry that missed one or more firings runs once: at once if inside working hours, else at the next period start.
6. **Clock jumps.** The scheduler ticks every 15 s. A tick more than 60 s later than expected, or earlier than the previous tick, is a jump: every next-due time is recomputed from now.
7. **Concurrency.** Different entries may run at the same time.

Each run updates the entry's row: `last_started_at`, `last_ended_at`, `last_exit` (`ok`, `failed`, `timeout`, `skipped`), `last_reason`, `last_duration_ms`, `last_error`. `schedule.run {id}` (effect local) starts a run now; it is refused `conflict` while the entry runs. `/health` and doctor show each entry's last run and next due time.

## Events

Every run that is not `skipped` records the event `schedule.run` with data `{entry, exit, reason?, duration_ms, error?}`. Each `failed` or `timeout` event also carries `failures` (the number of consecutive `failed` or `timeout` runs of the entry, this one included) and `first_failed_at` (the start time of the first of them, epoch ms). A `skipped` firing records no event and does not end a run of failures. The first `ok` after a run of failures carries `recovered_after` (the count it ended).

## Failure streaks

The journal shows the first failure of a run of failures and the `ok` that ends it (`schedule <entry> recovered after <n> failures`), not the failures between them, so an entry that fails on every poll adds two journal lines, not one for each poll.

When the latest run of an enabled entry is a failure and `failures` has reached 3 (a constant; there is no setting), `board.show` has one `schedule` needs-you item for the entry (`needs-you.md`). It clears at the next `ok` run. The same count of 3 is the doctor `schedules` check's.

## Worked example

Entry `poll:integration-github`, interval `15m`, `working_hours: true`, hours Mon–Fri 09:00–18:00.

- Fri 17:50 the run starts and takes 3 min. Next due 18:05 is outside hours: one `skipped` with `outside_hours`.
- The laptop sleeps from Fri 18:30 to Mon 08:40. The tick at 08:40 sees a jump and recomputes. Next run Mon 09:00, once.
- The Mon 09:00 run hangs: killed at 09:10, exit `timeout`. The 09:15 firing runs.

## Acceptance scenarios

SCH-01. Given interval `15m` and a run that started at 10:00, then the next run starts at 10:15 whatever its duration below 15 min.
SCH-02. Given a run still going when the next firing is due, then that firing is recorded `skipped` with reason `overlap` and no second run starts.
SCH-03. Given `working_hours: true` and a firing at 19:00 on a working day, then it does not run and one `skipped` with `outside_hours` is recorded for that evening.
SCH-04. Given the server stopped from 08:00 to 12:00 and an entry with interval `15m` inside hours, when it starts at 12:00, then the entry runs once.
SCH-05. Given a cron entry `0 9 * * *` and the server down at 09:00, when it starts at 10:00, then the entry runs once at 10:00.
SCH-06. Given an injected clock jumping forward 3 hours, then next-due times are recomputed and each entry runs at most once.
SCH-07. Given a run exceeding its timeout, then its child process is killed and the exit is `timeout`.
SCH-08. Given an entry owned by a disabled plugin, when it is due, then it does not run.
SCH-09. Given a `running_since` left by a killed server, when the server starts, then the lock is cleared and the run is recorded `failed` with reason `interrupted`.
SCH-10. Given an override with both `interval` and `cron`, then the settings are invalid and doctor `config` reports the key.
SCH-11. Given `schedule.run` on a running entry, then it is refused `conflict`.
SCH-12. Given a run that has ended, then `schedule.list` reports the entry `running` until the run's exit is recorded on its row, so an entry listed idle carries the exit of its latest run.
SCH-13. Given an entry that fails 5 times in a row and then runs `ok`, then the journal has one `schedule <entry> failed` line and one `schedule <entry> recovered after 5 failures` line, and the events carry `failures` 1 to 5 and `recovered_after` 5.
SCH-14. Given an entry whose latest run is the 3rd consecutive failure, then `board.show` `needs_you` has one `schedule` item for it; a `skipped` firing does not change the count; after an `ok` run the item is gone.
