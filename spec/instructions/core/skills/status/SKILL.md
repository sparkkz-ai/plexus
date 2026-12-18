---
name: status
description: Answer the user's "where am I", "what's next", "what's running" or "status of <job>" from the board and cards. Use when the user asks about the state of their jobs.
---
Answer from `board.show` and the cards. Do not recall from memory.

## All jobs

1. `board.show`. Read `needs_you` and each open card's `status_line` and `next_line`.
2. Answer in this order:
   - Each needs-you item first: what it is and what the user must do.
   - Then one line per open job: `<title>: <Status>; next: <Next>`. Skip done jobs; `done_count` is a count only.
   - With more than a few jobs, group the lines by column (active, waiting, parked, todo).
3. Add nothing else unless asked: no history, no detail, no offers of further help.

## One job

`job.show <job>`. Give Status, Next and what waits on the user (a needs-you item for the job, a pending approval or question, or `waiting_on`), in a few lines.

## A project

For a job of type `project`, `job.show <project>` and read `in_flight`: `jobs` (open tasks, with status, `waiting_on` and `needs_you`), `watched` (tickets from the tracker, with assignee and `blocked`) and `items`. Give one line per task as `<title>: <Status>; next: <Next>`, tasks that need the user first, then blocked watched tickets, then the Plan link. Say when the watch was last refreshed (`watch`); run `project.refresh <project>` if the user wants it current.

## Stale cards

If the Log is newer than Status, or Status contradicts the Log or a live session, say so in the line and update Status and Next (`jobs` skill).
