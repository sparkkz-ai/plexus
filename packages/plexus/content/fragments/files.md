---
roles: [orchestrator, job_orchestrator, worker]
---
## Job files

The dashboard lists a job's files, each with View and Edit: `job.md`, the run reports and briefs, and `notes/` are listed by themselves. Register any other file the user may want to read, such as a plan, a spec or a draft in a run's `work/` folder, with `job.addFile {id, path, label}` (`plexus job add-file <id> <path> --label <text>`). The path is relative to the job folder, or starts with `/` for the data folder. Remove an entry with `job.removeFile`. Only files inside the data folder can be registered.
