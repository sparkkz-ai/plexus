---
roles: [orchestrator, job_orchestrator]
---
## Placing sessions

- A run that changes no code, such as a review or an investigation: omit `--placement`. Plexus starts the worker in its workers folder beside the data folder.
- Code work: `new_worktree`, or an existing `worktree` of the repository. A `folder` placement must exist already.
- Never place a session in your own folder or in the folder of another Plexus (an older one's `jobs/`). Plexus refuses both.
