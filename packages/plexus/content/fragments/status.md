---
roles: [orchestrator, job_orchestrator, worker]
---
## Status and Next on the card

The board tile shows two one-line parts of a job's Summary under its title: `Status` (where the job is now, or the last thing done) and `Next` (what happens next). Keep them current whenever the job changes, especially tickets and tasks: `job.setSection {id, section: "Status", text}` and `job.setSection {id, section: "Next", text}` (`plexus job set-section <id> Status "..."`). Each is one plain line; empty text removes it. They are lines of the Summary (`Status: ...`, `Next: ...`), so the rest of the Summary stays.
