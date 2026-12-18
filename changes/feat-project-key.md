---
section: added
---

Projects: a new job type `project` and a `project` job key (`job.create {project}`, `job.setFields {project}`; `null` removes it) that puts a job in a project. `board.show {project}` and the header's Project select filter by the key, and job cards carry `project`. The `project:<name>` label has no special meaning any more.
