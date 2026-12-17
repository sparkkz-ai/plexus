# Working on Plexus with Plexus

How the maintainer develops Plexus while using it: a live install does the daily work, and agents started through that install change the code in separate worktrees. Everything here uses ordinary git and the commands in `AGENTS.md`; nothing is special to Plexus except the rule that the live install is never the place where an experiment runs.

Items marked **TODO(owner)** depend on decisions that have not been made yet.

## The pieces

| Piece | Example path | What it is |
|---|---|---|
| Dev checkout | `~/hacks/plexus` | The clone of the repository. Stays on `main`; you never `git checkout` or `git switch` in it. It is the parent of every worktree. |
| Worktrees | `~/hacks/px-<name>` when you make one by hand; for a worker placed with `new_worktree`, wherever the host puts it (with Orca: Orca's own workspace folder, for example `~/orca/workspaces/<project>/<name>`) | One per branch (`iter/<id>-<slug>`), created from `origin/main`, removed after the merge. All edits and checks happen here. The location does not matter; the rule is that the clone stays on `main` and every change is made in a separate worktree. |
| App checkout | `~/plexus/app` | A detached worktree of the same repository (`git worktree add --detach ~/plexus/app origin/main`) with its own `node_modules`. The live server, the `plexus` command and the login item run **this** code, so a change reaches the live system only when this checkout moves and the server restarts. |
| Live data and config | `~/plexus/data`, the OS config folder | The real jobs and settings. Not for experiments. |
| Session folders | `~/plexus/orchestrator`, `workers`, `job-orchestrators` | Where Plexus starts agent sessions (see the [operations guide](operations-guide.md)). |
| Scratch area | `~/plexus-scratch/` | Throwaway servers and their folders for live checks. |
| Work notes | outside the repository | Briefs, reports and hand-over notes of the build coordinator. They are not published. |

Why two checkouts of one repository: the dev checkout and its worktrees change all the time and may be on any branch; the app checkout only ever moves to a commit that has passed CI. A half-finished branch cannot break the install you are using.

## The loop

1. **Ask.** Describe the change to the orchestrator in Chat, or write a job (a `ticket` or `task` for the Plexus repository). The orchestrator or you start a worker with a brief. A worker that changes code is placed in a git worktree (`new_worktree` placement); it must never be placed in the app checkout, the live data folder or the orchestrator's folder.
2. **Branch.** In the worker's worktree: `git worktree add ../px-<name> -b iter/<id>-<slug> origin/main` by hand, or a `new_worktree` placement, where the host creates the worktree and branch and chooses the folder (Orca decides where its worktrees go; the host plugin's `worktree_root` setting only limits which paths Plexus accepts, it does not move them). One concern per branch.
3. **Change, with tests.** Code, tests, the spec text and the docs that describe the behaviour, in the same branch (`AGENTS.md`, rules 1 to 3). After a change to `spec/api/registry.json` run `npm run sync:registry`.
4. **Check.** `npm run lint`, `npm run typecheck`, `npm test`, `npm run check:spec`, `npm run check:docs`; `npm run test:ux` for dashboard work.
5. **Pull request.** Commits are signed off (`git commit -s`) and carry `Assisted-by: <model id>`. Open the pull request, wait for every CI check, rerun a known flake if one fails (`AGENTS.md`), then squash-merge with `gh pr merge <n> --squash --delete-branch`.
6. **Update the app.** After the merge:

   ```sh
   git -C ~/plexus/app fetch origin
   git -C ~/plexus/app checkout --detach origin/main
   npm ci --prefix ~/plexus/app        # only when package-lock.json changed
   plexus restart
   ```

   Then run `plexus doctor` (it reports `version_mismatch` while the old server still runs) and look at the dashboard. Remove the worktree: `git -C ~/hacks/plexus worktree remove <path>` (use `git worktree list` to find where it is).

## Restarting things

- **Server.** `plexus restart` (it prints a dashboard link when it needs you), or with the macOS login item `launchctl kickstart -k gui/$(id -u)/plexus.server`. The server loads plugins, instruction text and layers when it starts, so a change to any of them needs a restart. A running orchestrator read its role text when it started, so a changed role text reaches it in a new session (Chat > New orchestrator session).
- **Plugins only.** Settings > Plugins > Restart, or `plexus plugin restart <id>`.
- **Dashboard.** It is served by the server: restart, then reload the page.
- **Tray.** Needs a rebuild only when `packages/tray` or the core it bundles changed. `npm run update-local` does the whole update (checkout, `npm ci`, tray rebuild and install, tray and server restart); see the operations guide. By hand:

  ```sh
  npm run build -w packages/tray
  # open packages/tray/dist/Plexus-<version>-<arch>.dmg and drag Plexus.app to /Applications
  node packages/tray/launchd/install.mjs   # once; installs the launchd agent for /Applications/Plexus.app
  ```

  Run it from `/Applications` or your home folder, not `/tmp`. The tray bundles its own copy of the core and its **Start** item runs that copy, so after an update use `plexus restart` (or launchd) to run the new code; a rebuilt tray picks up the new core too.

## Testing

| Task | Command |
|---|---|
| Everything unit and acceptance | `npm test` |
| One test by id | `node --test --test-name-pattern="behaviour:JOB-04" "packages/*/test/**/*.test.js"` |
| Dashboard in a real browser | `npm run test:ux` |
| Spec, registry copies, docs commands, scenario coverage | `npm run check:spec`, `npm run check:docs`, `npm run check:coverage` |
| Lint and types | `npm run lint`, `npm run typecheck` |
| Plugin contract kit on a plugin folder | `npx plexus-plugin-testkit <folder>` |

Tests use an injected clock and id generator, temporary folders and an in-memory secret store (`packages/plexus/test/helpers/`); they never touch the home folder or the real keychain. The server tests start a real server through `packages/plexus/test/core/server/harness.js` (`openServerHarness`), which is also the quickest way to see how to start one from code.

**Live checks on a scratch server.** For behaviour that needs a real server, a real browser or a real host (Orca, Claude Code):

- Use your own port (for example 7431), a data folder and a config folder under the scratch area, and start the server from the worktree's code.
- **Never run `plexus init` or the CLI against the real OS secret store from a scratch install.** Credentials live in the OS store under one service name (`plexus`, account `user-token`), shared by every install on the machine, so a scratch server would replace the live user token. Start the scratch server from a small script that injects an in-memory secret store, as the harness does.
- Start it from a **stripped environment** (`env -i HOME=$HOME PATH=/usr/bin:/bin ...`), like the tray or the login item does. A server started from a terminal inside Orca inherits `ORCA_*` variables and a richer `PATH`, which hides real bugs (a worker that finds no coordinator, a plugin that finds the wrong `claude`).
- Stop it by its process id, and remove every worker, terminal and worktree you made.

## Working through Plexus: what agents may and may not do

- Agents work in their own worktrees and scratch folders. They do not edit the app checkout, the live data or config folders, the OS secret store, the tray app or the launchd agents. Those are changed by you, by the update steps above.
- Pull requests are opened by an agent when its brief says so; merging is a decision of the maintainer or a coordinator with a brief that says to merge.
- A worker's report is the record. Release a worker only after its run has a report.
- The spec is changed in the same branch as the code (or a spec branch merged first); `spec-frozen` only guards `item/*` branches.

## Releasing

The mechanics are in [release.md](release.md): three npm packages published from one workflow with trusted publishing, then a GitHub Release. In short: set the versions, run `npm run changelog` and move `CHANGELOG.md`'s Unreleased entries under the new version, run `node scripts/check-release-version.mjs v<version>`, merge, dry-run the Release workflow, tag `v<version>`.

Not decided yet:

- **TODO(owner):** the npm scope and the trusted publisher for each package (`release.md`, one-time setup).
- **TODO(owner):** whether the app checkout follows `main` or only release tags.
- **TODO(owner):** how the tray app is distributed (unsigned builds attached to the Release; notarisation on macOS and signing on Windows are not planned), and who runs the Windows hand checks (`packages/tray/MANUAL-CHECKS.md`).
- **TODO(owner):** whether work on Plexus itself is tracked as jobs in the live install, as a separate board label, or in GitHub issues only.
- **TODO(owner):** the per-host and per-runtime model map (the runtime plugin's own `models` setting is used today) and the name of the Orca project the orchestrator folder registers.
