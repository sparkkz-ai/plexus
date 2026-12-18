---
section: added
---

Projects: `project.refresh` (`plexus project refresh <job>`) runs a project's tracker watch (`fields.watch`), stores the tickets in the new `watch_cache` table (format 3, migration `0003-watch-cache`), fetches the project's refs again and, when a project orchestrator is running, asks it to refresh the card's In flight items. `job.show` of a project returns `in_flight`: the project's open jobs, the watched tickets that are not a job's ref, and the In flight section. `job.list {project}` lists a project's jobs.
