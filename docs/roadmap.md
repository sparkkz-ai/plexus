# Roadmap: simpler Plexus

Written 2026-12-27, after a review of the code and a first install on Windows. It replaces `spec/plan/` as the statement of where Plexus is going.

## What Plexus is for

Plexus helps one person keep track of several projects, interruptions and small tasks at once. Every change is judged against this:

- **State at a glance.** For each job: where it is, what is next, and whether it needs you.
- **Little noise.** Show what needs a decision or changes a job's state. Agents messaging each other, sessions starting and routine sends stay out of sight unless you look for them.
- **Instant answers.** The orchestrator can say where a job is straight away, from a summary that is already up to date.
- **Quick starts.** Asking a question or doing some research on a job takes one click and one line.

## Goals

1. Agents get on with routine work without waiting for approval. You decide only what matters.
2. Approvals and config changes are quick to read and decide.
3. The code is small enough that a change touches a few files.
4. The dashboard looks and feels finished.
5. A new agent host, or a new feature in one, is a small change in one place.

## Decisions

| Topic | Decision |
|---|---|
| Direct work | Agents push feature branches, open and update their own pull requests and rerun CI themselves. Everything else still asks. |
| Config proposals | Kept and redesigned. They are used often. |
| Custom skills, fragments, job types | Kept. |
| Extension packages | Kept in a slim form, for future users. |
| Reviewer agent | Removed. It has never been used. |
| Agent hosts | One generic interface. Each host does its best with each feature. Orca is one host among several. |
| Spec | Deleted. Tests define behaviour, with short docs. Git history is the archive. |
| Existing data | One manual migration of work in progress. Older history is archived, not converted. |
| Language | TypeScript, converted in place. No native rewrite. |
| Dashboard | Rebuilt screen by screen in React and TypeScript with a component library. |
| Desktop | The Electron tray app stays. Making it the main window is a later choice. |

## Phase 1: Clear the ground

**Done, 27 December 2026.**

First, because it makes every later change cheaper.

- **Fix the known bugs:**
  - GitHub poll: the "assigned" search names neither `is:issue` nor `is:pr`, and one failed search drops the whole poll. Search each kind, and keep the results of searches that worked.
  - Job card: a live update wipes text being typed in the charter, decision and reminder forms, and Escape discards edits without asking.
  - `job.log` followed within a second by `job.decide` can overwrite entries in `history.md`.
  - `plexus doctor` does not report a failed skill install, or a missing `plexus` command on `PATH`.
- **Delete the spec.** Remove `spec/`, `spikes/`, their checks, the parity tests and the `spec-frozen` and `tests-frozen` CI jobs. The copies of the command registry, schemas and instruction text inside `packages/plexus` become the only ones; the test kit reads those.
- **Write the short docs:** `docs/architecture.md` (one page: parts, where data lives, safety rules), and an `AGENTS.md` cut to what an agent needs.
- **Allow TypeScript.** Raise the minimum Node version to one that runs `.ts` files directly. New files are `.ts`; old ones convert when touched. The published npm package needs a compile step, because Node does not run `.ts` files inside `node_modules`.

Done when: `spec/` is gone, CI is green, and adding a command argument touches the registry, the handler and a test.

## Phase 2: Direct work

**Built, 27 December 2026.** Still to see: a real worker going from commit to a green pull request with no approval.

Each action has one of four modes.

| Mode | Meaning | Default for |
|---|---|---|
| `direct` | The agent uses `git` and `gh` itself | Push a feature branch, open or update its own pull request, rerun CI |
| `auto` | Plexus sends it without asking | Nothing |
| `ask` | It waits for you | Merges, comments and reviews, Jira, Slack, Confluence, releases |
| `deny` | Refused | Force-push, push to the default branch |

- A project can loosen or tighten any of these.
- The permission files and the instructions agents read are both generated from these modes, so they cannot disagree.
- **Losing the outbox record.** Worktree clean-up and the `pushed_by_job` rule find a job's branch from actions sent through the outbox. They switch to the worktree's own branch and the pull request GitHub reports for it. The pull request is added to the card either way.
- **Limits.** Permission rules match the start of a command, so they stop only the usual forms of a force-push and cannot tell one branch from another. Branch protection on GitHub is the real guard for the default branch, and `doctor` warns when it is missing.
- **Remove the reviewer agent:** the `review` mode, the reviewer role, its skill, credentials and settings.
- Yolo runs stay, for sessions you drive yourself. `auto_when` rules stay until direct mode has been used for a while, then go if nothing needs them.

Done when: a worker goes from commit to a green pull request with no approval, and a merge still asks.

## Phase 3: Agent hosts and quick sessions

**Built, 27 December 2026.** A question asked from the dashboard opens in Orca, in front. Orca's command line cannot yet select or close one chat among several, so opening one goes to its workspace, and the user closes its tab.

Hosts change quickly and this is where most change requests come from, so the design aims for cheap additions.

**One interface, best effort.** Plexus asks for an outcome; the host plugin gets as close as it can and reports what it did.

| Plexus asks | Best case | Fallbacks, in order |
|---|---|---|
| Open this session | The session's own chat or terminal | Its workspace, then the host's window, then a command to copy |
| Start a session here | In the tab, pane or window you chose | The host's default place, then steps for you to follow |
| Wake this session | At once | On its next turn |
| Show what it is doing | Working, idle or waiting for you | Running or ended, then unknown |

- Today's interface has the start of this: each host lists its capabilities, and `focus` reports whether it reached the session or only the workspace. The fallbacks become the rule for every operation.
- **A link always does something.** Today "Go to session" is hidden when a host does not support it. It will always show, and its label says where it leads ("Open session", "Open in Orca").
- **Host options.** A host describes its own choices for starting a session, such as tab, split or window. The dashboard builds the form from that description, so a new option needs no dashboard or core change. Defaults are set per host, and a project can override them.
- **Only two operations are required:** start and list. The rest are optional, so a new host can begin small.
- **Host names stay out of the core.** Orca wording in the dashboard and the mail code moves into the Orca plugin.
- Capabilities are read again when a host is updated, so a new feature can appear without a Plexus release if the plugin already detects it.
- A shared test suite runs against every host plugin, including a minimal fake host that supports only the required operations.

**Quick sessions.** Today you open a dialog, write a required brief and choose a location. Instead:

- An "Ask" box on every card and project: type a question, press Enter, and a session opens.
- The session runs in the agent host, and the dashboard links straight to it, so the conversation carries on there. The dashboard is for awareness; the host is where the work happens.
- It starts with the job's summary and the right repository folder, read-only by default. It can become a normal run if it turns into real work.
- It creates no run or report to manage. When it ends, one line can be saved to the job, or nothing.

Done when: opening a session works, at some level, on every host; a new host option touches only that host's plugin; and a question on a job takes under five seconds to ask.

## Phase 4: Config changes and approvals

**A proposal is an edited copy of the config folder.** Until now an agent could only replace whole files and could not delete, so it ended up telling you what to edit by hand. (Built with `config.edit`. A plain copy with recorded hashes replaced the planned git branch: the result is the same and there is less to go wrong.)

- The agent edits a private copy of the config folder, using its normal tools.
- Plexus validates the whole result, then shows only what changed for approval. A file that changed in the meantime goes back to the agent.
- Any tracked config file can be changed, added or deleted. Secrets and `local.yaml` stay out of reach.
- **`plexus.yaml` is fully editable**, by proposal and in Settings > Config files. One route covers every setting, and a change that loosens a safety setting is marked and always needs your approval. (Built.)
- Plexus restarts or reloads what the change needs, and says so.

**One approval screen for outbox actions and config changes**, built first in the new dashboard (built; the tray's windows and decided items use it too):

- The top says in one sentence what will happen, where, and why.
- Config changes are explained as effects ("GitHub comments will be sent without asking"), with the diff below. Anything that loosens safety is marked.
- The main button is clear and always visible. Hashes, policy text and history move under Details.
- Approve, reject with a note, or edit without leaving the screen. The next item follows.

Your version of a built-in skill or role is a whole file in `custom/`, with a notice when the built-in version changes. It replaced overlays, which patched single sections. (Built.)

Done when: agents stop asking you to edit config by hand, and a routine approval needs no scrolling.

## Phase 5: Simpler storage and core


- **Files** hold jobs, runs and config. **SQLite** holds sessions, messages, inbox, outbox and events. Nothing is kept in both.
- Log entries are written at once, not rendered from events later. Git commits happen in batches, every few minutes and at shutdown.
- This removes most of the render queue, crash recovery and history compaction code, and the bugs that come from them.
- Break up the 945-line start-up function and the circular imports between modules. Shared helpers replace the many copies of retry, error and HTTP code.
- Bundled plugins stay separate processes until this phase, then move in process behind the same interface if that proves simpler.
- Packages: install from a folder or git address, check the manifest, load. Drop semver ranges and the published contract kit.

**Migration.** Only the work Mac needs one: [a checklist an agent can follow](move-to-this-version.md). The new version upgrades an existing install by itself, so archiving the old data folder and carrying over only the work in progress is a choice, not a need.

Done, except for the move of the work Mac. Bundled plugins stay separate processes: that keeps a plugin that hangs or crashes away from the server, and the supervisor is needed for installed plugins anyway.

## Phase 6: The rest of the dashboard

In order: board, job card, chat and sessions, settings. The inbox needs no screen: the board shows its items, and its Dismissed list the ones let go. Each replaces its old screen in one pull request.

- One set of spacing, type and button styles; real icons.
- **Themes:** light, dark, follow the system, and a few other colour schemes, chosen in Settings. Every colour comes from one set of named values, and `custom/themes.yaml` adds the user's own. Each built-in theme is checked for readable contrast.
- Each card answers three questions in a line each: where it is, what is next, what it needs from you.
- **The summary is kept current as work happens**, by the agent doing it, and shows its age. The orchestrator reads it instead of working it out again.
- Activity between agents moves to a log you open when you want it. Notifications are only for things that need you, or a job that finished or failed.
- Each thing appears once. A pending approval now shows in three places on the board.
- Updates never lose focus, scroll position or typed text.
- Settings shows only what you would change; the rest is in the config files. Done, in React: its tabs are grouped by subject and leave out integrations that are turned off.

From use, to build with the board:

- Only integrations that are set up are shown. A disabled or unused one is not mentioned.
- Completed, Cancelled, Dismissed and Parked are four places to drop a card, always in view, and no dialog asks for the outcome. Dropping on a Done column means Completed. A closed row still takes drops.
- Every move can be undone.
- Icons are larger and have names.
- A review whose pull request has merged or closed is finished by the next GitHub check. Work of your own is not: a merged pull request may not be the end of the job.
- The job card's popup has its new layout, with one box to ask about the job. Done, in React with the inbox item's popup.
- GitHub Issues as a tracker, beside Jira: repositories to follow, the issue on its job, projects that watch issues, and creating, editing, closing and reopening them. Done.

Done when: the old dashboard code is deleted.

## Working rules

- Small pull requests, each leaving Plexus usable every day.
- Cut before converting: do not port code that is about to go.
- A test that checks behaviour stays. A test that checks a removed feature or the spec text goes with it, and the pull request says so.
