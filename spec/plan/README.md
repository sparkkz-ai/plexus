# Plexus v1 build plan

This plan takes the specification set to a working v1 as work items a build agent can finish in one session of about half a day. It uses only the names the specifications define. Where the plan and a specification differ, the specification wins and the difference is a defect in the plan.

| File | Contents |
|---|---|
| `README.md` (this file) | Repository layout and tooling, milestones and their dependencies, parallel lanes, first three sprints, plan decisions |
| [items.md](items.md) | Every work item: spikes first, then one table per milestone |
| [build-brief.md](build-brief.md) | The brief template for "build item X from the specs" |
| [execution.md](execution.md) | How agents build the plan in Orca: roles, lane charters, integration points, merge protocol, model policy, run management, Windows and macOS notes |
| [AGENTS.md](AGENTS.md) | The repository-level instructions every build agent reads first, with the model table |
| `tools/check-plan.mjs` | Checks `items.md`: ids, dependencies, parts, size by tier; prints the longest chains. Run `node plan/tools/check-plan.mjs` |

Terms: an **item** is one work item with an id such as `DS-4`; an item split into **parts** has ids such as `DS-3a` and `DS-3b`, and a dependency on `DS-3` means all its parts (`items.md`, top). A **milestone** is a group of items with one goal. A **spike** is a short item that answers one question about an external tool before the items that depend on it start. **Model tier** is the design's `cheap`, `default` or `deep`. **Size** is S (up to 2 hours), M (up to 4 hours) or L (one full session, about half a day); no item is larger.

## 1. Repository layout

One repository, `plexus`, with npm workspaces.

```
plexus/
├── package.json                 workspaces; scripts: lint, typecheck, test, check:spec, test:contract, test:e2e
├── LICENSE  NOTICE  README.md  CONTRIBUTING.md  SECURITY.md  CODE_OF_CONDUCT.md  GOVERNANCE.md
├── spec/                        the specification set, copied in; tools/ and check-all.mjs run in CI
├── packages/
│   ├── plexus/                  the main npm package @<scope>/plexus (command plexus): server, CLI, MCP
│   │                            server, dashboard, first-party plugins
│   │   ├── bin/plexus.js
│   │   ├── src/core/            one folder per internal module (store, registry, auth, events, sessions,
│   │   │                        mail, outbox, proposals, layers, assembler, cards, scheduler, intake,
│   │   │                        storage, doctor, migrations, secrets, supervisor, git, clock, ids)
│   │   ├── src/front/           cli/, mcp/, http/ (generated from the registry at start, not at build)
│   │   ├── src/dashboard/       static ES modules and CSS, served as files
│   │   ├── content/             core roles, fragments, skills and templates (from spec/instructions)
│   │   ├── migrations/          NNNN-<slug> steps
│   │   ├── plugins/             host-orca, host-claude-code, runtime-claude-code, integration-github,
│   │   │                        integration-jira and integration-slack (skeletons, not enabled by default)
│   │   └── test/                unit and acceptance tests, mirroring src/
│   ├── plugin-sdk/              plexus-plugin-sdk: serve(impl) (plugin spec section 5)
│   ├── plugin-testkit/          contract kit and host-fake, runtime-fake, integration-fake
│   └── tray/                    the optional tray app, Electron (ux/tray.md section 9); not published to npm
├── e2e/                         end-to-end tests: real server, fake plugins, temporary folders
├── spikes/                      spike scripts and findings; not shipped
├── docs/                        user guide, plugin author guide, operations
└── .github/                     workflows, issue and PR templates, CODEOWNERS, dependabot.yml
```

## 2. Tooling

| Choice | Decision | Reason |
|---|---|---|
| Repository | Single repository, npm workspaces | Core, SDK, test kit and plugins change together; one CI run checks them together. |
| Language | JavaScript ES modules, types in JSDoc, checked by `tsc --noEmit --checkJs`; no build step | The published code is the tested code, and Node 22.13 has no unflagged type stripping. |
| Package name | `@<scope>/plexus`, scoped (the unscoped `plexus` is taken on npm); the command is `plexus`. The scope is OD4. | The scope proves who published it; users type the same command. |
| Licence | Apache-2.0, with a `NOTICE` file. Every commit carries a DCO sign-off (`Signed-off-by`), checked in CI (OS-1). | The design's licence; the DCO needs no contributor agreement. |
| Runtime | Node 22.13 or later (behaviour D18); `node:sqlite`, `node:http`, `node:test`, `node:crypto` | The design fixes Node 22+ and `node:sqlite`; built-ins keep the dependency list short. |
| Runtime dependencies | `yaml`, `markdown-it` (design Assumptions), `ajv` and `ajv-formats` (JSON Schema 2020-12 validation, the versions in `spec/tools/package.json`), all pinned exactly. The secret store is reached through the OS command-line tools (`security`, `secret-tool`, PowerShell with the Windows credential API); one pinned native module is added only if SP-4 finds a prompt or a gap | Every dependency is a supply-chain risk; these four are needed to read the formats the specs define. |
| Tray | Electron, pinned exactly, in `packages/tray/`; the only package with a native binary dependency; released as signed builds on GitHub Releases with `electron-updater`, not published to npm (OD1 to OD3) | One JavaScript code base for macOS and Windows that reuses the core's modules (`ux/tray.md` section 9). |
| Own code instead of dependencies | ULID, JCS canonical JSON, rank keys, cron parser, JSON-RPC framing, MCP stdio server, SSE | Each is under 200 lines with a test vector in the specs; owning them avoids transitive dependencies. |
| Git | The `git` command, run with `execFile` (no shell) | The data and config folders are ordinary repositories; doctor checks `git` is on the path. |
| Tests | `node:test`, injected clock and id generator, temporary folders per test | The design names `node:test`; injection makes every scenario deterministic. |
| UI tests | Playwright, headless Chromium, dev dependency; skipped when no browser is installed | The design asks for headless UI tests that skip without a browser. |
| Lint and format | Biome | One pinned dev dependency covers both, with no plugin tree. |
| CI | GitHub Actions; matrix macOS, Windows, Linux × Node 22.13 and the latest 22.x; jobs: lint, typecheck, unit, `check:spec`, contract kit, e2e; UI tests on Linux only | The design requires all three platforms; 22.13 is the floor. |
| Release | Tag `v<version>` runs a workflow that publishes every changed npm package with `npm publish --provenance` using npm trusted publishing (OIDC, no token), and attaches the tray builds to the GitHub Release (TR-4) | The design requires provenance; no long-lived publish token exists. |
| Versioning | One version for all packages in the repository, semver | One `plexus` version names one tested set of core, SDK and kit. |
| Dependency updates | Dependabot, weekly, grouped; exact pins kept | Pins are only safe if they are updated on purpose. |

## 3. Milestones

| Id | Milestone | Goal | Depends on |
|---|---|---|---|
| SP | Spikes | Answer the open questions about external tools | — |
| M0 | Skeleton and CI | Repository, tooling, CI on three platforms, spec checks green | — |
| M1 | Core store and data formats | Ids, clock, documents, SQLite, events, git commits, card model | M0 |
| M2 | Command registry and front ends | `invoke`, generated CLI, MCP and HTTP, job, run, inbox and board commands | M1 |
| M3 | Server, credentials and pairing | Lock, start-up, shutdown, tokens, browser sign-in, SSE | M2 |
| M4 | Plugin supervisor and protocol | Supervisor, SDK, contract kit, fake plugins | M0 (protocol); M1 for state |
| M5 | Sessions and mailboxes | Sessions, leases, takeover, mail, wake-ups, needs-you, roles | M3, M4, LY-2 |
| M6 | Outbox and approval | Draft to send in ask, auto and review modes, chat approval, retry | M3, M4; review mode needs M5 |
| M7 | Host plugins | `host-orca`, `host-claude-code` | M4, SP-2, SP-3 |
| M8 | Runtime plugin | `runtime-claude-code` | M4, SP-3 |
| M9 | Integrations | `integration-github`, then `integration-jira` and `integration-slack` skeletons | M4, M6 |
| M10 | Scheduler, intake, retention, backup, doctor, migrations | Timed work and operations | M3, M4 |
| M11 | Layers and config proposals | Layer resolver, instruction assembler, packages, proposals | M1 (resolver); M3 (proposals) |
| M12 | Dashboard | Pages in UX specification order | M3; each page needs its commands' milestone |
| M13 | Tray app | Electron tray for macOS and Windows, signed and released | M3, M6, SP-4, SP-5; DB-5 and DB-9 (M12) before TR-2; SP-6 before TR-3 |
| M14 | Install, update and packaging | `init`, start at login, update, uninstall, npm package | M3, M7, M8, SP-4, SP-5 |
| M15 | End-to-end tests | The design's end-to-end path and platform runs | M5, M6, M9, M12 |
| M16 | Docs and community | Licence, README, CONTRIBUTING, SECURITY, release process | M0 (files); M14 (release) |

```
SP ─────────────┬──────────────────────────────┬───────────────┐
                │                              │               │
M0 ──► M1 ──► M2 ──► M3 ──┬──► M6 (ask, auto) ─┼─► M9 ──┐      │
 │      │            │    │          ▲         │        │      │
 │      │            │    └──► M5 ───┘(review) │        ├──► M15
 │      │            │          ▲              │        │
 └──► M4 ───────────────────────┼──► M7, M8 ───┴──► M14 ┤
        │            │          │                       │
        └──► M11 (LY-1, LY-2) ──┘                       │
                     ├──► M10                           │
                     ├──► M12 (page by page) ───────────┘
                     └──► M13 (TR-2 also needs DB-5, DB-9)
M16 runs alongside from M0.
```

## 4. Parallel lanes

Items in different lanes can run at the same time once their dependencies are met. Within a lane, items run in the order listed in `items.md`.

| Lane | Items | Shares files with |
|---|---|---|
| Core spine | DS, RG, SV, SE, OB | Each other: one agent at a time per module folder |
| Plugins | PS (supervisor, SDK, kit), then HO, HC, RC, IG, IJ, IS | Core only through the protocol schemas |
| Operations | SC, OP (scheduler, intake, storage, doctor, migrations) | Core spine, after M3 |
| Layers | LY | Store only |
| Dashboard | DB | HTTP API only |
| Tray | TR | HTTP API only |
| Packaging | PK | CLI client commands |
| Project | OS (open source files) | Nothing |
| Spikes | SP-1 to SP-9 | Nothing; all can run at once |

The plan has 124 items, 23 of them parts of a split item. The longest dependency chain is 22 items, ending at TR-4b (tray signing and updates); the longest chain without the tray is 20 items, ending at E2-2 (security suite). `tools/check-plan.mjs` prints both. With four agents in parallel, v1 is about six sprints. Lane ownership, merge order and integration checkpoints are in [execution.md](execution.md).

Rule for parallel agents: each item names the folders it writes. Two items that write the same folder do not run at the same time. Items that only add a command handler under `src/core/<module>/commands/` may run at the same time when the modules differ.

## 5. First three sprints

A sprint is about one week with three to five agent sessions a day per parallel slot; four slots give 12 to 20 sessions a day.

| Sprint | Items | Exit check |
|---|---|---|
| 1 | All spikes (SP-1 to SP-9); OS-1 to OS-4; M0 (SK-1 to SK-4); DS-1 to DS-5; PS-1, PS-2; LY-1 | Spike findings written and the run report's questions answered; CI green on three platforms; `check:spec` passes; the store writes documents and rows with events; the SDK serves an example plugin. |
| 2 | DS-6 to DS-9; RG-1 to RG-7; PS-3 to PS-6; SV-1 to SV-3; LY-2; DB-0 | `invoke` runs every command through steps 1 to 9; CLI, MCP and HTTP generated; acceptance R1–R6 and V1–V11 pass; the contract kit passes against the three fakes; supervisor tests S1–S8 pass. |
| 3 | SV-4 to SV-6; SE-1 to SE-5; OB-1 to OB-3; DB-1 to DB-3; RC-1; HC-1 | Server starts, pairs a browser and serves the board; a fake worker session runs end to end with mail; an action is drafted, approved by the user and sent through `integration-fake`. |

## 6. Plan decisions

Choices this plan makes where the specifications are silent. Each can change without changing the architecture.

| # | Decision | Reason |
|---|---|---|
| PD1 | The specification set is copied into `spec/` in the repository and is read-only to build agents; changes to it go through a separate pull request reviewed by a person. | Build agents must not change the tests they build against (design section 8). |
| PD2 | The runtime registry is `spec/api/registry.json`, copied to `packages/plexus/src/core/registry/registry.json` by a script; a test fails if the copies differ or a command has no handler. | One source; the front ends are generated from it at start-up. |
| PD3 | Every acceptance scenario becomes one `node:test` case whose name starts with its source and id: `behaviour:JOB-01`, `api:C5`, `kit:P3`, `ux:UX-board-04`. A script lists ids found in `spec/` that have no test. | Coverage of the specs is checked by a machine, not by review. The source prefix is needed because `api/acceptance.md` and `plugin/contract-tests.md` both use `P`, `H` and `R` ids. |
| PD9 | Item id prefixes (`DS`, `RG`, `SV`, `PS`, `SE`, `OB`, `RC`, `HC`, `HO`, `IG`, `IJ`, `IS`, `SC`, `OP`, `LY`, `CT`, `DB`, `TR`, `PK`, `E2`, `OS`, `SK`, `SP`) differ from every scenario prefix in the specifications. | An id names one thing. |
| PD4 | Tests are written first, in the same item as the code, and are committed before the code in the item's branch. | Design section 8. |
| PD5 | Each item is one pull request on a branch `item/<id>-<slug>`, squash-merged when CI is green. Pull requests are a record of the work: no person or GitHub review approval is required to merge, and branch protection requires CI checks only. The reviewer-agent pass (`execution.md` 5.5) runs before the pull request is opened and its verdict goes in the pull request body. | One item, one reviewable change, with a record. Work reaches `main` only through a pull request, never by a direct push. |
| PD6 | The layer resolver is built in M1's time frame (LY-1, LY-2), ahead of sessions, because `session.start` needs assembled instruction text. Config proposals stay in M11. | The brief lists them late; the dependency forces the resolver early. |
| PD7 | The dashboard has no framework and no bundler: plain ES modules, one CSS file using `tokens.css`, `markdown-it` served from the package. | No build step; a small, auditable page where the user approves actions. |
| PD8 | `integration-jira` and `integration-slack` ship as skeletons inside the `plexus` package, disabled, passing the contract kit with recorded fixtures; full behaviour is a later release ("Next" in design section 9). | Proves the integration interface fits three systems without delaying v1. |

## 7. Spec gaps found while planning

| # | Gap | Effect on the plan |
|---|---|---|
| G1 | Scenario id styles differ: behaviour and UX ids are two-digit (`JOB-01`, `UX-board-04`); API and kit ids are not padded (`C5`, `P3`); the layer resolver uses `L-1`; API and kit share the letters `P`, `H` and `R`. | No effect beyond PD3; noted for a later spec tidy. |

## 8. Open decisions

Decisions the project owner (Stuart) makes before the items named start. Until then the items use the stated default.

| # | Decision | Options | Default until decided | Needed before |
|---|---|---|---|---|
| OD1 | macOS signing route for the tray app | Apple Developer Program (USD 99 a year; individuals can enrol), Developer ID signing and notarisation in CI | Unsigned builds for testing; on macOS an unsigned build may not show notifications | TR-4 |
| OD2 | Windows signing route for the tray app | SignPath Foundation (free for OSI-licensed projects; manual approval per release) or Azure Artifact Signing (paid subscription) | Unsigned builds for testing; SmartScreen warns | TR-4 |
| OD3 | Tray distribution | Signed builds on GitHub Releases, updated with `electron-updater` against GitHub Releases; not on npm | As stated; `plexus init` offers the download link | TR-4 |
| OD4 | npm scope for `@<scope>/plexus` | A personal or organisation scope the owner controls | Placeholder `@<scope>` in docs and package files | SP-9, PK-5 |
