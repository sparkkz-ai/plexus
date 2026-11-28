# Plexus v1 specification set

These five specifications, the instruction text and the build plan turn the Plexus system design (`../design-doc/1/design.html`, "the design") into requirements a build agent can implement and test. Each adds what the design leaves open and does not repeat it. Where a specification and the design differ, the design wins and the difference is a defect in the specification.

"Must" is a requirement a test checks. "May" is permitted, not required.

## Reading order

1. The design, sections 1 to 5: concepts, zones, credentials, security model.
2. `data/README.md`: folders and zones, ids, enums and state machines. Every other specification uses these names.
3. `api/README.md`: the command registry, credentials and checks, errors. Then `api/registry.json` as needed.
4. `behaviour/README.md`: how each state machine runs, with acceptance scenarios.
5. `plugin/README.md`: plugin protocol, packages and the layer resolver.
6. `ux/README.md`: the dashboard and the tray app.
7. `instructions/README.md`: the text agents are given.
8. `plan/README.md`: the build plan and its work items.

## Folders

| Folder | Holds | Start at |
|---|---|---|
| `data/` | Config folder and data folder layout, the three zones, document formats, the SQLite schema (`sql/schema.sql`), events catalogue, every config key, environment variables, migrations, backup, doctor rules, JSON Schemas and one example of every file | [data/README.md](data/README.md) |
| `api/` | The command registry (`registry.json`, 95 commands), effect classes, credentials, errors, HTTP routes, CLI, MCP, acceptance tests; `commands/*.md` is generated | [api/README.md](api/README.md) |
| `behaviour/` | One file per state machine (server, auth, zones, actions, proposals, jobs, runs and sessions, mailbox, needs-you, intake, scheduler, storage, migrations, roles, doctor, plugins) with numbered scenarios | [behaviour/README.md](behaviour/README.md) |
| `plugin/` | Plugin process model and JSON-RPC protocol, host, runtime and integration interfaces, package manifest, layer resolver and overlays, dashboard contributions, contract test kit, example packages | [plugin/README.md](plugin/README.md) |
| `ux/` | Dashboard screens, card model, approval and proposal views, settings, contributions, the Electron tray app; numbered `UX-<file>-<nn>` scenarios at the end of each file | [ux/README.md](ux/README.md) |
| `instructions/` | The shared Rules, role texts, core skills, templates and first-party plugin fragments, how they are assembled, and evaluation scenarios | [instructions/README.md](instructions/README.md) |
| `plan/` | The v1 build plan: repository layout, tooling, licence, milestones, work items with acceptance, open decisions, and the build brief template | [plan/README.md](plan/README.md) |
| `tools/` | The check scripts below | this file |

## Name owners

A name is defined once, in its owner. Other specifications use it as written there.

| Names | Owner |
|---|---|
| Commands, arguments, results, entity `$defs`, effect classes, error codes, CLI forms, HTTP routes | `api/registry.json`, `api/README.md`, `api/http.md`, `api/cli.md` |
| Files and folders, zones, ids, refs, enums and state machines, SQL tables and columns, events catalogue, config keys, scheduler entries, core environment variables | `data/` (README, `state.md`, `config.md`, `documents.md`, `sql/schema.sql`) |
| Plugin protocol, manifest fields, plugin result codes and their mapping, plugin environment, permission rules, overlay format | `plugin/` |
| Doctor check ids, behaviour scenario ids | `behaviour/` |
| Dashboard routes, `localStorage` keys, screen text, `UX-` scenario ids | `ux/` |
| Skill names, fragment ids, protected sections, templates | `instructions/` |
| Work item ids, open decisions | `plan/` |

API entity fields are the data spec's columns with the renames listed in `api/README.md` section 4.1.

## Check scripts

All are Node scripts (Node 22.13 or later) in `tools/`. Run once: `cd tools && npm install`. Then `node tools/check-all.mjs` from this folder runs every check and exits non-zero if any fails. Each script also runs alone with the spec folder as its argument.

| Script | Checks |
|---|---|
| `api/tools/render.mjs` | Registry names, error codes and every example against its schema; renders `api/commands/*.md`. Must exit 0 before any change to `registry.json` is merged. |
| `tools/check-registry.mjs api` | Each registry entry against `api/schemas/registry.schema.json`; callers match effect classes; every `$ref` resolves and every `$def` is used. |
| `tools/check-data.mjs .` | Every data example against its schema and grammar; `sql/schema.sql` loads and its CHECK constraints accept and refuse the test rows; the rank algorithm. |
| `tools/check-plugin.mjs .` | Plugin schemas compile; example manifests and messages validate; old forms are refused; `action` contributions bind `read` or `local` commands. |
| `tools/check-ux.mjs .` | Card model and board config examples; `CardModel` equals the API's; the UX command list. |
| `tools/check-behaviour.mjs .` | Command names and arguments, events, config keys, message kinds, error codes, scenario ids and links in `behaviour/`. |
| `instructions/tools/check-instructions.mjs` | Instruction text front matter, skill names, fragment roles, protected sections, command and CLI names against the registry, templates, word budget. |
| `tools/check-names.mjs . [design.html]` | Across all specifications and the design: commands and their arguments, CLI forms, event types, config keys, scheduler entries, environment variables, error codes, doctor ids, SQL columns, `$defs`, entity fields, enum values in context, and data and config folder paths each exist in their owner. |

## Spec decisions

Each specification records the choices it made where the design is silent. Each can be changed without changing the architecture.

| Specification | Decisions | Covers |
|---|---|---|
| Data | [S1–S18](data/README.md#7-spec-decisions) | Ignored files, `plexus.yaml` scope, format version, revisions, content hash, card Log, limits, times, run state, extra tables, job type fields, packages, commits, short ids, folder discovery, immutable job ids, proposal file rules, protected `tokens.css` |
| API | [SD-1–SD-37](api/README.md#6-spec-decisions) | Effect classes, error codes, credentials and tokens, revisions, pagination, idempotency, user-command links, roles and mailboxes, discard, reviewers, external content, confirm hashes, backup, MCP, HTTP reads, poll sources, contributions, doctor, session tokens, proposals, effective mode, needs-you |
| Behaviour | [D1–D18](behaviour/README.md#spec-decisions) | Write order, interrupted sends, shutdown, reviews across restarts, tightening a mode, timeouts, archive, `report_to`, leases, lost sessions, wake text, overdue mail, alerts, proposal names, missed firings, compaction, upgrades, Node version |
| Plugin | [SD1–SD27](plugin/README.md#spec-decisions) | Plugin ids, interfaces, no notifications, concurrency, secrets, health checks, environment, work folders, first-party plugins, packages, overlays, schedules, interrupted sends, manifest fields, host list and release, launch, code-host rules, push target, polling, skills install, Orca coordinators, permission policy, contributions |
| UX | [U1–U18](ux/README.md#15-spec-decisions) | Routes, approval `via`, hash check, edit returns to draft, request resolution, column matching, ranking, section editing, tray restart, secrets, platforms, columns, discarded actions, command links, contributions, proposals, tray shell (Electron), the dashboard as a plain web page |
| Instructions | [IT1–IT12](instructions/README.md#5-spec-decisions) | Rules fragment, protected sections, command conventions, assembly order, templates, core skills, placeholders, worker questions, hand-started token, Orca completion, chat and requests, reviewer caution |
| Plan | [PD1–PD9](plan/README.md#6-plan-decisions) | Vendored spec, runtime registry, test naming, tests first, branches, early layer resolver, dashboard without a bundler, Jira and Slack skeletons, item id prefixes |
