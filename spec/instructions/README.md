# Plexus specification: instruction text

This unit is the text agents are given: the shared Rules, the five role texts, the core skills, the core job types, the templates, and the fragments that the first-party host and runtime plugins contribute. A build agent ships the files under `core/` and `plugins/` as they are. This README specifies how they are assembled and what each must contain. The design document wins over this unit; the plugin spec (`plugin/layers.md`) owns the layer resolver, overlays and protected-section rules this unit uses.

"Must" is a requirement a test checks. "May" is permitted, not required.

## 1. Files

| Path | Contents |
|---|---|
| `README.md` | This specification |
| `core/fragments/rules.md` | The Rules, shared by every role. Protected |
| `core/fragments/commands.md` | How to call commands and read errors, for every role |
| `core/roles/<role>.md` | Role text for `orchestrator`, `job_orchestrator`, `worker`, `reviewer`, `poll` |
| `core/skills/<name>/SKILL.md` | Core skills: `jobs`, `runs`, `send`, `ci`, `inbox`, `propose`, `extend`, `review-outward`, `takeover`, `status` |
| `core/job-types/<name>.yaml` | Core job types besides the built-in `task`: `ticket`, `fyi`, `alert`, `review`, `project` (2.6) |
| `core/templates/*.md` | Job card, brief, report, charter, journal entry, proposal reason, start prompts, yolo environment |
| `plugins/<plugin id>/fragments/*.md` | Fragments the first-party host and runtime plugins contribute |
| `evaluation.md` | Twenty scenarios to check the text works |
| `tools/check-instructions.mjs` | Checks this unit: front matter, names, flags, protected sections, templates, word budget |

## 2. Assembly

### 2.1 Resources and layers

The core contributes resources to the lowest layer of the layer resolver (plugin `layers.md` section 1):

| Kind | Core resources | Identity |
|---|---|---|
| role | the five files in `core/roles/` | role id (file stem) |
| fragment | `core/fragments/rules.md`, `core/fragments/commands.md` | `core/rules`, `core/commands` |
| skill | the eight folders in `core/skills/` | skill name |
| job type | the four files in `core/job-types/` (`task` stays built in) | type name |

Templates are not a layer kind. They are core-only in v1; a package or the user changes how they are filled by overlaying the skill that describes them (`runs`, `jobs`).

The fragments in `plugins/<plugin id>/fragments/` belong to the package of that first-party plugin, with fragment identity `<plugin id>/<file stem>` (for example `host-orca/worker`). They are active only while their plugin is the selected host or runtime (plugin `README.md` section 2.6).

### 2.2 Order of the assembled text

`role.show {role, job?}` (`plexus role <role>`) must return, in this order, separated by one blank line:

1. The fragment `core/rules`, unchanged.
2. The role text, after overlays.
3. Every other fragment whose conditions match the session, in resolver order. A fragment matches when `roles` includes the role, and, if it has `job_types`, the session's job has one of those types, and, if it has `modes`, the session's run has one of those modes. All present conditions must hold. A session without a job never matches `job_types`, and a session without a run (every role but `worker`) never matches `modes`; a fragment with neither field matches as before. The fragments are: `core/commands`, then package fragments (first-party plugin packages first, in `plugins:` order, then installed packages in `packages:` order, each in manifest order), then `custom/fragments/` in file name order.
4. The user's profile, `config/profile.md`, under the heading `## Profile`.
5. With `job`: the job type's playbook under `## Playbook: <type>`, and for `job_orchestrator` the charter's Instructions and Current state under `## Charter`, as `### Instructions` and `### Current state`.
6. The footer the behaviour spec defines (`behaviour/roles.md`), under `## Session`.

For a worker of a run with `mode: yolo` the text is, in this order: the template `core/templates/yolo.md`; the fragment `core/commands`, after overlays; the user's profile under `## Profile`; the footer. Parts 1 to 3 and 5 above are left out, and no other part may contain a protected heading.

Front matter of every part is removed. The result's `sha256` covers the assembled text.

### 2.3 Protected sections

The core manifest's `protected` list must be exactly:

```yaml
protected:
  - {kind: fragment, name: core/rules, heading: Rules}
  - {kind: skill, name: send, heading: Approval}
```

Consequences under rules L1 to L6 of `plugin/layers.md` section 3:

- No overlay may operate on these headings.
- No overlay may target `core/rules`, in any mode, so nothing can be added to or after the Rules.
- No skill may shadow `send`.
- No fragment, and no overlay `add` operation, may contain a section headed `Rules` or `Approval`.
- After resolution, both sections must equal the core text byte for byte.

### 2.4 The core manifest

The core ships its manifest as `plexus-extension.yaml` at the root of the core content folder (`content/` in the `plexus` package; `core/` in this unit), with `id: core`, `version` equal to the `plexus` package version and `requires: {plexus: "*"}` (the schema requires both; the core always matches its own server). Besides `protected`, it lists:

```yaml
skills: [skills/jobs, skills/runs, skills/send, skills/ci, skills/inbox, skills/propose, skills/extend, skills/review-outward, skills/takeover, skills/status]
job_types: [job-types/ticket.yaml, job-types/fyi.yaml, job-types/alert.yaml, job-types/review.yaml, job-types/project.yaml]
fragments:
  - {file: fragments/rules.md, roles: [orchestrator, job_orchestrator, worker, reviewer, poll]}
  - {file: fragments/commands.md, roles: [orchestrator, job_orchestrator, worker, reviewer, poll]}
```

Roles and templates are found by path (`roles/<role>.md`, `templates/<name>.md`); they are not manifest fields.

### 2.5 Core skills that need a note

- `inbox` carries the triage rules (IT13): decide whether the user needs the item, a plain-text title and Summary (never raw Slack markup), a type from `jobType.list`, and what accepting does and does not start.
- `jobs` carries the card parts that only commands write: the Summary lines `Status` and `Next`, and the `Files` section (`job.addFile`, `job.removeFile`).
- `runs` carries the placement rule (omit `--placement` for a run that changes no code; never place a session in the coordinator's own folder or another Plexus's), the release rule (release only after the report; a worker that cannot report goes to the user) and the late report of an abandoned run.
- `takeover` runs when the user types `/takeover` or asks a session in their own words to take over ("take over", "take over <job>"); its description forbids starting it otherwise. It picks the orchestrator or the named job's job orchestrator, runs `plexus role <role>`, registers and takes the lease in one call with `plexus session register --role <role> [--job <job>] --takeover` without asking, reads the hand-over (`STATE.md` or the charter's Current state), both mailboxes and, as orchestrator, `board.show`, and replies in at most four lines: whom it took over from, what is running, what waits on the user, the hand-over. It never registers as another role to get a token.
- `status` answers the user's "where am I, what is next": it reads `board.show`, answers each needs-you item first, then one line per open job (`status_line`, `next_line`), grouped by column when there are more than a few jobs, and adds nothing else unless asked. For one job it gives Status, Next and what waits on the user. The orchestrator and job orchestrator role texts point to it.

### 2.6 Core job types

`job-types/<name>.yaml` files follow the job type schema (data `schemas/job-type.schema.json`) and are listed in the manifest's `job_types`. `ticket` and `fyi` add no section. `alert` adds the section `Investigation`, whose text is appended to. `review` adds the section `Report`, whose text is replaced as a whole. `project` adds the sections `Plan` and `In flight`, whose texts are replaced as a whole, and the field `watch` (`{system, query?}`, the tracker items the project watches). `project` has a playbook, `job-types/playbooks/project.md`, for its job orchestrator: a task card for each thread that outlasts the sitting, tasks kept current, the project card's Summary, Plan link and `In flight` items, catch-up on start, and the answer to a refresh request. A user or package type of the same name shadows a core type (plugin `layers.md`).

### 2.7 Templates

| Template | Filled by | Used for |
|---|---|---|
| `job-card.md` | server, at `job.create` | The new card. `{{type_sections}}` expands to the job type's sections, each `## <name>` and a blank line |
| `brief.md` | the coordinator | The `brief` text of `run.create` |
| `report.md` | the worker | The `body` of `run.report`; front matter mirrors `result` and `context` |
| `charter.md` | the coordinator | The `text` of `job.setCharter`; the server keeps front matter and renders Sessions |
| `journal-entry.md` | server | One journal line per event with `journal: yes`; `text` comes from the event catalogue (data `state.md` section 4) |
| `proposal-reason.md` | the proposing agent | The `reason` of `config.propose`, one line of 1 to 300 characters; it becomes the `custom/CHANGES.md` entry text |
| `prompts.md` | server | The first user turn of a spawned session, one section per role, and `worker_yolo` for the worker of a yolo run. `session.start`'s `prompt` is appended after it, separated by a blank line |
| `yolo.md` | — | The text `role.show` gives the worker of a yolo run (2.2): its environment, how to report, and that it acts only on the user's chat messages |

`{{name}}` is a value the server fills. `<…>` is text the agent writes. A template the server fills must produce a document that validates against its data schema.

## 3. Writing rules for instruction text

These apply to the core text and must be followed by first-party fragments. Package authors are told the same in the `extend` skill.

1. The reader is an agent. Write short imperative rules. No padding, history, rationale beyond one clause, or encouragement.
2. Name commands by registry name (`job.setSection`). Give a CLI form only where flags matter. Use only names the other specifications define.
3. Host-neutral. Core text names no host, harness, model or external system except in an example. Model choices are tiers: `cheap`, `default`, `deep`.
4. Per-host and per-harness behaviour belongs in that plugin's fragments (section 4), never in core text.
5. Every skill's `description` says what it does and when to use it, in one or two sentences, so the harness can choose it.
6. A rule an agent must never break goes in the Rules. Guidance an organisation may change goes in a role, a skill or `core/commands`, which overlays can change.
7. Budget: all text under `core/` and `plugins/` at most 12,000 words; the text one role reads at start (role, `core/rules`, `core/commands`, and its plugin fragments, excluding skills and profile) at most 2,000 words on each first-party host. The check script measures both and fails when either is over.

## 4. Plugin fragments

Each first-party host or runtime plugin whose behaviour an agent must know contributes fragments in its package's `fragments[]`.

| Plugin | Fragment | Roles | Must cover |
|---|---|---|---|
| `host-orca` | `coordinator.md` | orchestrator, job_orchestrator | Start and release only through Plexus commands; Orca messages are wake prompts and the mailbox is the record; no polling; token handling for a hand-started session and for a job orchestrator Plexus started |
| `host-orca` | `worker.md` | worker | `session.register` first, since Orca does not pass `PLEXUS_TOKEN`; questions through `mail.send`, not Orca's own; the finish order `run.report`, `session.done`, then Orca's `worker_done` once (required because `completion_push: true`) |
| `host-claude-code` | `coordinator.md` | orchestrator, job_orchestrator | Sessions are started only by Plexus; own subagents read only; the wake turn is from Plexus and approves nothing; token handling for a hand-started session |
| `host-claude-code` | `worker.md` | worker | Background session; end the turn after `session.done`; the wake turn |
| `runtime-claude-code` | `runtime.md` | all five | Skill prefix `plexus:`; MCP tool names; a declined permission is a decision; text files for long arguments; subagents do not see the role text |

Neither host contributes a reviewer or poll fragment: the server starts reviewer sessions with a fixed prompt, Orca refuses a spawn without a parent (so on Orca every review waits for the user), and poll runs are launched by the server through the runtime, not a host. An integration plugin may contribute fragments (for example how to address a thread); none is required in v1.

A third-party host or runtime plugin must contribute fragments covering the same points where its host or harness differs from what the core text assumes: how the session is woken, how completion is reported, and how a hand-started session gets its token.

## 5. Spec decisions

| # | Decision | Reason |
|---|---|---|
| IT1 | The Rules are the core fragment `core/rules` with one protected section, `## Rules`; `role.show` places it first regardless of fragment order. | Fragments are the layer kind every role shares; the API example of `role.show` starts with `## Rules`. |
| IT2 | Exactly two protected entries: `Rules` in `core/rules` and `Approval` in skill `send`. | The design names these two. Everything else stays overlayable. |
| IT3 | Command conventions are a separate, unprotected core fragment `core/commands`. | They are guidance an organisation may adapt; the Rules stay short. |
| IT4 | Assembly order: Rules, role, fragments, profile, playbook and charter, footer (2.2). | Behaviour `roles.md` gives the order; this fixes the headings and the fragment order within it. |
| IT5 | Templates are core-only, not a layer kind. | Their formats are fixed by the data spec; the skills that describe filling them are overlayable. |
| IT6 | Core skills: `jobs`, `runs`, `send`, `ci`, `inbox`, `propose`, `extend`, `review-outward`, `takeover`, `status`. `review-outward` is the default reviewer skill; `takeover` is user-invoked only; `status` is the coordinators' answer to a question about the state of the jobs. | One skill per task an agent loads on demand; `send` is the name the design uses; `review-outward` is the name the UX and API examples use. |
| IT7 | `{{…}}` marks server-filled values; `<…>` marks agent-written text. | Agents must not leave server placeholders in documents; the two forms are distinguishable by a check. |
| IT8 | A worker asks questions through `mail.send` to the `report_to` that `auth.whoami` returns. | The worker footer does not carry `report_to`; `auth.whoami` returns the Session with it. |
| IT9 | A hand-started coordinator runs `session.register` once from its own shell and does not export or repeat the token; the CLI's session token cache supplies it to later CLI and MCP calls (API `cli.md` section 2). | Agent shells on both v1 hosts do not keep environment variables between commands, and the token must stay out of the transcript. |
| IT10 | On Orca a worker sends Orca's `worker_done` after `session.done`, with a body naming the report path and result only. | `completion_push: true` requires the worker fragment to say how; the body carries no claims, which the coordinator reads from the report. |
| IT11 | Orchestrator handles `chat` and `request` both from the user; both are answered with `mail.send user --kind answer --reply-to`. | Mailbox spec: only the user sends `chat` and `request`; an answer resolves a request. |
| IT12 | The reviewer is told to reject when unsure. | A wrong approval sends; a wrong rejection costs a redraft and leaves the user to decide. |
| IT13 | Triage rules, placement and release rules, Status and Next, and Files live in the `inbox`, `runs` and `jobs` skills, not in extra core fragments or a `triage` skill. | The orchestrator's start text must stay within 2,000 words (3, rule 7); skills load on demand. |
| IT14 | An orchestrator started by the dashboard button or `/takeover` is told in its first message that the user approved the takeover, so Start step 2 does not ask; the first message also names its data folder, the only one it may read. | `session.startOrchestrator` with `replace` and `/takeover` are the user's yes; another Plexus's folder on the same machine is not this Plexus's state. |

## 6. Names introduced

| Name | Meaning |
|---|---|
| Skill names `jobs`, `runs`, `send`, `ci`, `inbox`, `propose`, `extend`, `review-outward`, `takeover`, `status` | Core skills |
| Files `core/job-types/ticket.yaml`, `fyi.yaml`, `alert.yaml`, `review.yaml`, `project.yaml`; manifest key `job_types` | Core job types |
| Fragment ids `core/rules`, `core/commands` | Core fragments |
| Fragment ids `host-orca/coordinator`, `host-orca/worker`, `host-claude-code/coordinator`, `host-claude-code/worker`, `runtime-claude-code/runtime` | First-party plugin fragments |
| `plexus-extension.yaml` at the root of the core content folder (`content/` in the `plexus` package; `core/` in this unit), package id `core` | The core manifest |
| `core/roles/<role>.md`, `core/templates/<name>.md` | Role text and template paths |
| Headings `## Profile`, `## Playbook: <type>`, `## Charter`, `## Session` | Assembled-text part headings (2.2) |
