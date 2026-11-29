# Plexus specification: instruction text

This unit is the text agents are given: the shared Rules, the five role texts, the core skills, the templates, and the fragments that the first-party host and runtime plugins contribute. A build agent ships the files under `core/` and `plugins/` as they are. This README specifies how they are assembled and what each must contain. The design document wins over this unit; the plugin spec (`plugin/layers.md`) owns the layer resolver, overlays and protected-section rules this unit uses.

"Must" is a requirement a test checks. "May" is permitted, not required.

## 1. Files

| Path | Contents |
|---|---|
| `README.md` | This specification |
| `core/fragments/rules.md` | The Rules, shared by every role. Protected |
| `core/fragments/commands.md` | How to call commands and read errors, for every role |
| `core/roles/<role>.md` | Role text for `orchestrator`, `job_orchestrator`, `worker`, `reviewer`, `poll` |
| `core/skills/<name>/SKILL.md` | Core skills: `jobs`, `runs`, `send`, `inbox`, `propose`, `extend`, `review-outward` |
| `core/templates/*.md` | Job card, brief, report, charter, journal entry, proposal reason, start prompts |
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
| skill | the seven folders in `core/skills/` | skill name |

Templates are not a layer kind. They are core-only in v1; a package or the user changes how they are filled by overlaying the skill that describes them (`runs`, `jobs`).

The fragments in `plugins/<plugin id>/fragments/` belong to the package of that first-party plugin, with fragment identity `<plugin id>/<file stem>` (for example `host-orca/worker`). They are active only while their plugin is the selected host or runtime (plugin `README.md` section 2.6).

### 2.2 Order of the assembled text

`role.show {role, job?}` (`plexus role <role>`) must return, in this order, separated by one blank line:

1. The fragment `core/rules`, unchanged.
2. The role text, after overlays.
3. Every other fragment whose `roles` includes the role, in resolver order: `core/commands`, then package fragments (first-party plugin packages first, in `plugins:` order, then installed packages in `packages:` order, each in manifest order), then `custom/fragments/` in file name order.
4. The user's profile, `config/profile.md`, under the heading `## Profile`.
5. With `job`: the job type's playbook under `## Playbook: <type>`, and for `job_orchestrator` the charter's Instructions and Current state under `## Charter`, as `### Instructions` and `### Current state`.
6. The footer the behaviour spec defines (`behaviour/roles.md`), under `## Session`.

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
skills: [skills/jobs, skills/runs, skills/send, skills/inbox, skills/propose, skills/extend, skills/review-outward]
fragments:
  - {file: fragments/rules.md, roles: [orchestrator, job_orchestrator, worker, reviewer, poll]}
  - {file: fragments/commands.md, roles: [orchestrator, job_orchestrator, worker, reviewer, poll]}
```

Roles and templates are found by path (`roles/<role>.md`, `templates/<name>.md`); they are not manifest fields.

### 2.5 Templates

| Template | Filled by | Used for |
|---|---|---|
| `job-card.md` | server, at `job.create` | The new card. `{{type_sections}}` expands to the job type's sections, each `## <name>` and a blank line |
| `brief.md` | the coordinator | The `brief` text of `run.create` |
| `report.md` | the worker | The `body` of `run.report`; front matter mirrors `result` and `context` |
| `charter.md` | the coordinator | The `text` of `job.setCharter`; the server keeps front matter and renders Sessions |
| `journal-entry.md` | server | One journal line per event with `journal: yes`; `text` comes from the event catalogue (data `state.md` section 4) |
| `proposal-reason.md` | the proposing agent | The `reason` of `config.propose`, one line of 1 to 300 characters; it becomes the `custom/CHANGES.md` entry text |
| `prompts.md` | server | The first user turn of a spawned session, one section per role. `session.start`'s `prompt` is appended after it, separated by a blank line |

`{{name}}` is a value the server fills. `<…>` is text the agent writes. A template the server fills must produce a document that validates against its data schema.

## 3. Writing rules for instruction text

These apply to the core text and must be followed by first-party fragments. Package authors are told the same in the `extend` skill.

1. The reader is an agent. Write short imperative rules. No padding, history, rationale beyond one clause, or encouragement.
2. Name commands by registry name (`job.setSection`). Give a CLI form only where flags matter. Use only names the other specifications define.
3. Host-neutral. Core text names no host, harness, model or external system except in an example. Model choices are tiers: `cheap`, `default`, `deep`.
4. Per-host and per-harness behaviour belongs in that plugin's fragments (section 4), never in core text.
5. Every skill's `description` says what it does and when to use it, in one or two sentences, so the harness can choose it.
6. A rule an agent must never break goes in the Rules. Guidance an organisation may change goes in a role, a skill or `core/commands`, which overlays can change.
7. Budget: all text under `core/` and `plugins/` at most 12,000 words; the text one role reads at start (role, `core/rules`, `core/commands`, and its plugin fragments, excluding skills and profile) at most 2,000 words. The check script measures both.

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
| IT6 | Core skills: `jobs`, `runs`, `send`, `inbox`, `propose`, `extend`, `review-outward`. `review-outward` is the default reviewer skill. | One skill per task an agent loads on demand; `send` is the name the design uses; `review-outward` is the name the UX and API examples use. |
| IT7 | `{{…}}` marks server-filled values; `<…>` marks agent-written text. | Agents must not leave server placeholders in documents; the two forms are distinguishable by a check. |
| IT8 | A worker asks questions through `mail.send` to the `report_to` that `auth.whoami` returns. | The worker footer does not carry `report_to`; `auth.whoami` returns the Session with it. |
| IT9 | A hand-started coordinator runs `session.register` once from its own shell and does not export or repeat the token; the CLI's session token cache supplies it to later CLI and MCP calls (API `cli.md` section 2). | Agent shells on both v1 hosts do not keep environment variables between commands, and the token must stay out of the transcript. |
| IT10 | On Orca a worker sends Orca's `worker_done` after `session.done`, with a body naming the report path and result only. | `completion_push: true` requires the worker fragment to say how; the body carries no claims, which the coordinator reads from the report. |
| IT11 | Orchestrator handles `chat` and `request` both from the user; both are answered with `mail.send user --kind answer --reply-to`. | Mailbox spec: only the user sends `chat` and `request`; an answer resolves a request. |
| IT12 | The reviewer is told to reject when unsure. | A wrong approval sends; a wrong rejection costs a redraft and leaves the user to decide. |

## 6. Names introduced

| Name | Meaning |
|---|---|
| Skill names `jobs`, `runs`, `send`, `inbox`, `propose`, `extend`, `review-outward` | Core skills |
| Fragment ids `core/rules`, `core/commands` | Core fragments |
| Fragment ids `host-orca/coordinator`, `host-orca/worker`, `host-claude-code/coordinator`, `host-claude-code/worker`, `runtime-claude-code/runtime` | First-party plugin fragments |
| `plexus-extension.yaml` at the root of the core content folder (`content/` in the `plexus` package; `core/` in this unit), package id `core` | The core manifest |
| `core/roles/<role>.md`, `core/templates/<name>.md` | Role text and template paths |
| Headings `## Profile`, `## Playbook: <type>`, `## Charter`, `## Session` | Assembled-text part headings (2.2) |
