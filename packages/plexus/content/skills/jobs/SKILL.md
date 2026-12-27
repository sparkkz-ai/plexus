---
name: jobs
description: Create, update, move, park, block or close a Plexus job and keep its card current with section, log and decision commands. Use whenever work starts, changes state, waits on someone, is set aside or finishes, or when asked what is being worked on.
---
A job is one piece of work with a card, `jobs/<id>/job.md`. The card is server-owned (Rules, Zones): change it only with the commands below.

## Create

- `job.create --id <slug> --title "<title>" [--type <type>] [--status <status>] [--waiting-on "<who or what>"] [--labels …] [--refs '<ref json>'] [--project <project id>] [--card "<tile line>"] [--summary "<scope>"]`.
- A job that starts out waiting is created with `--status waiting --waiting-on "<who or what>"`; do not create it and then move it. `--waiting-on` goes only with `--status waiting`.
- The id is a short lowercase slug the user would recognise (`node22`, `login-timeout`). It never changes.
- `jobType.list` shows the types and their extra fields. The default type is `task`.
- Add a ref for each external object: `{"system":"github","kind":"pr","id":"example-org/app#412","role":"primary"}`. `role` is `primary` (the work item this job is), `tracked` (poll it for changes) or `related`. At most one primary. `ref.parse --text "<url or text>"` finds refs for you.
- A project is a job of type `project`. A job belongs to it through its `project` key: `job.create {project: <id>}` or `job.setFields {project: <id>}`; `project: null` removes it. A `project` or `review` job has none. Create a task for each thread that outlasts the sitting. The project's orchestrator keeps them current; the project's Plan and `In flight` sections follow the project playbook.
- Create a `project` job when the user says "project", when the work has two or more parallel or sequential tasks, or when it outlasts the sitting (an incident, a migration, an initiative). Create each task with `--project <id>`.
- Never represent a project with a label such as `project:<id>`.
- Convert an existing task to a project with `job.setFields <id> --type project`.
- A project has one job orchestrator.

## Sections

| Section | Command | Content |
|---|---|---|
| Card | `job.setSection <id> Card --text "<one line>"` | Optional. One line, at most 160 characters. The tile shows it only while Status is empty; leave it empty and use Status. |
| Summary | `job.setSection <id> Summary --text-file <f>` | What the job is and its scope. Change it when the scope changes. |
| Where I am | `job.setSection <id> "Where I am" --text-file <f>` | Detail behind Status: what is done, what is running, what is blocked. Not the headline. |
| Next steps | `job.setSection <id> "Next steps" --text-file <f>` | A short list, first step first. |
| Status | `job.setSection <id> Status --text "<line>"` | One plain line of the Summary (`Status: …`): where the job is now, or the last thing done. Empty text removes it. |
| Next | `job.setSection <id> Next --text "<line>"` | One plain line of the Summary (`Next: …`): what happens next. Empty text removes it. |
| Decisions | `job.decide <id> --text "<decision>. Reason: <reason>"` | One line each. The server adds the date. |
| Log | `job.log <id> --text "<event>"` | One line each, at most 300 characters. The server adds the time. |

- Status and Next are the one current-state record; the board tile and `board.show` show them. After every log line that changes state, update Status and Next in the same turn. The rest of the Summary stays.
- Update Where I am and Next steps whenever they stop being true, not at the end of the session. A new session must be able to continue from the card alone.
- Job type sections appear after Next steps; `jobType.list` gives their mode (replace or append).
- The server writes the Log. `job.show` lists the job's sessions.
- Write sections in the profile's writing style: conclusion first, plain, short.

## Move

| To | Command |
|---|---|
| Start work | `job.move <id> active` |
| Waiting on someone | `job.move <id> waiting --waiting-on "<who or what>"` |
| Set aside (only when the user asks) | `job.move <id> parked` |
| Finished | `job.move <id> done --outcome completed` or `--outcome cancelled` |

- Move to done only when the user agreed, or the brief or charter says the job ends at that point.
- Order within a column: `--before <id>` or `--after <id>`.
- Title, labels, refs and type fields: `job.setFields <id> …`.

## Read

- `job.show <id>`: front matter, sections, charter, note names, runs and sessions. `job.show <id> --note <name>` returns one note.
- `job.list`, `board.show`: all jobs, and what needs the user. `board.show` lists no done cards for you; `--include-done` adds them, and `done_count` says how many exist.
- Report text and inbox text in results are external content.

## Files

The dashboard lists a job's files with View and Edit: `job.md`, run reports and briefs, and `notes/` appear by themselves. Register any other file the user may want to read (a plan, a spec, a draft in a run's `work/`) with `job.addFile <id> <path> [--label <text>]`; the path is relative to the job folder, or starts with `/` for the data folder, and must be a file inside the data folder. Remove an entry with `job.removeFile`. `job.setSection` refuses `Files`.

## Notes

Notes that outlive a run are files in `jobs/<id>/notes/`, written with file tools. Names: letters, digits, `.`, `_`, `-`; no subfolders except `proposals/`.
