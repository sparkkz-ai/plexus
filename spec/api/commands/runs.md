# Commands: runs

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `run.create` | `plexus run create <job>` | local: agent, user | no | `job`: JobId<br>`brief`?: string<br>`series`?: string<br>`tier`?: Tier<br>`mode`?: RunMode | RunSummary |
| `run.list` | `plexus run list` | read: agent, reviewer, user | yes | `job`?: JobId<br>`status`?: RunStatus[]<br>`limit`?: Limit<br>`cursor`?: Cursor | page of RunSummary |
| `run.show` | `plexus run show <job> <run>` | read: agent, reviewer, user | yes | `job`: JobId<br>`run`: RunId | Run |
| `run.report` | `plexus run report <job> <run>` | local: agent, user | yes | `job`: JobId<br>`run`: RunId<br>`result`: done \| partial \| failed<br>`context`: {used, fresh_recommended}<br>`body`: Markdown | RunSummary |
| `run.abandon` | `plexus run abandon <job> <run>` | local: agent, user | yes | `job`: JobId<br>`run`: RunId<br>`reason`: string | RunSummary |

## run.create

Create a run: allocate its id, write brief.md and run.json with status planned.

The id is the next free <n>, or <series>-<n> within that series, starting at 1. tier defaults to default. mode defaults to standard. brief is required unless mode is yolo; a yolo run without one gets the default environment brief (behaviour runs-sessions.md).

Errors:

- `not_found`: The job does not exist.
- `conflict`: The job is done or archived.
- `usage`: No brief, and mode is not yolo.
- `invalid`: The brief breaks the brief format (documents.md 6.1): no Goal section, front matter outside the brief schema, or over the size limit.

Example:

```json
{ "input": { "job": "node22", "brief": "# Brief\n…", "tier": "default" }, "output": { "job": "node22", "run": "3", "status": "planned", "tier": "default", "mode": "standard", "session": null, "parent": null, "created": "2027-03-03T10:02:11+00:00", "started": null, "ended": null } }
```

## run.list

List runs, newest first.

Errors:

- `not_found`: The job does not exist.

Example:

```json
{ "input": { "job": "node22" }, "output": { "items": [], "next_cursor": null } }
```

## run.show

One run with its brief, report, work file paths and attachment names.

Sessions write work/ and attachments/ directly with file tools; the server lists what is there.

Errors:

- `not_found`: The job or run does not exist.

Example:

```json
{ "input": { "job": "node22", "run": "3" }, "output": "(Run)" }
```

## run.report

Write report.md and set the run status from result.

A repeat call with the same input changes nothing. ended is set. A run that session.release or a lost session abandoned before it reported takes one late report from the user, the run's own session or its coordinator: the run moves from abandoned to done, partial or failed.

Errors:

- `not_found`: The job or run does not exist.
- `conflict`: The run is not running (a report is replaceable only while the run is running; writing it makes the run terminal), unless the call repeats the report already written, or the run is abandoned and has no report (one late report is accepted).
- `invalid`: body lacks one of the headings ## Result, ## What was done, ## Evidence, ## Open questions, ## Proposed outward actions, ## Context.
- `forbidden`: The caller is not the run's worker session or the user; for the late report of an abandoned run, the run's coordinator (its parent session or the orchestrator lease holder) may also report.

Example:

```json
{ "input": { "job": "node22", "run": "3", "result": "done", "context": { "used": "40%", "fresh_recommended": false }, "body": "## Result\nDone.\n## What was done\n…" }, "output": "(RunSummary with status done)" }
```

## run.abandon

Mark a planned or running run abandoned.

Does not end the run's session; call session.release for that.

Errors:

- `not_found`: The job or run does not exist.
- `conflict`: The run is done, partial or failed.

Example:

```json
{ "input": { "job": "node22", "run": "3", "reason": "Superseded by run 4" }, "output": "(RunSummary with status abandoned)" }
```

