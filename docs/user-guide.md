# Plexus user guide

Everyday use, and every setting. New here? Start with the [quickstart](quickstart.md).

- [The dashboard](#the-dashboard): the board, cards and popups
- [Jobs](#jobs) and projects
- [Working with agents](#working-with-agents): the orchestrator, workers, quick questions
- [Approving outward actions](#approving-outward-actions)
- [Inbox, cards and triage](#inbox-cards-and-triage)
- [Settings](#settings): every tab, and [every key](#all-settings)
- [Command line](#command-line)
- [When something is wrong](#when-something-is-wrong)

GitHub, Jira, Confluence and Slack have their own [integrations guide](integrations-guide.md).

## Install and set up

The [quickstart](quickstart.md) covers installing, connecting GitHub and starting the orchestrator. `plexus init` is safe to run again at any time: it repairs what is missing.

```sh
plexus init     # create or repair the folders, the tokens and the login item
plexus start    # start the server (it also starts at login unless you ran init with --no-login-item)
plexus open     # open the dashboard in your browser
plexus doctor   # check that everything is healthy
```

### Where things are

| What | Default | Notes |
|---|---|---|
| Data folder | `~/plexus/data` | A git repository: jobs, cards, briefs, run reports, outbox actions, the journal. `plexus init --data <dir>` or `PLEXUS_DATA` chooses another. |
| Config folder | `~/Library/Application Support/plexus` (macOS), `%APPDATA%\plexus` (Windows), `~/.config/plexus` (Linux) | A git repository: `plexus.yaml`, `config/settings.yaml`, `config/profile.md` (what agents should know about you), `custom/` (your skills, roles, fragments, job types and themes), `location.json` (points at the data folder). `PLEXUS_CONFIG_DIR` chooses another. |
| Session folders | Beside the data folder: `Plexus` or `orchestrator` (see below), `workers`, `workers-yolo`, `job-orchestrators`, `quick` | Plain folders (not git repositories) where Plexus starts agent sessions that were given no place of their own. Plexus creates them. |
| Login item | macOS: launchd agent `plexus.server`; Windows: a Startup shortcut; Linux: a systemd user unit `plexus.service` | Runs `plexus start --foreground` at login. |
| Tray app | Optional; see the [operations guide](operations-guide.md) | A menu bar icon that shows status and needs-you items. |

With the default `~/plexus/data`, everything is under one parent folder: the session folders land next to it (`~/plexus/Plexus`, `~/plexus/workers`, `~/plexus/job-orchestrators`). The orchestrator's folder is called `Plexus` so that Orca lists it as a project of that name. In a parent with any other name it is `orchestrator`. An install in `~/plexus-data`, the default until December 2026, stays there. The operations guide shows a full layout including a source checkout.

## The dashboard

`plexus open` opens it. The header has two screens, **Board** and **Sessions**, and Settings behind the sliders icon:

- **Board**: what waits for you at the top, then your jobs, with the header controls described below.
- **Outbox history** (`#/outbox`, linked from the board's For your attention bar, or `g o`): actions agents submitted, waiting for your approval, sent and closed. A draft an agent has not submitted is not listed; the server discards it when the drafting session ends, or after `outbox.draft_ttl_hours` (24 by default) once the session is no longer live, and it then appears under Closed. An action opens on the approval screen, with its text shown as wrapped Markdown; for a Jira action the text is the comment or description as Jira will show it, under the action, the linked issue and the fields it changes. **Details** shows the unrendered stored content.
- **Sessions**: the orchestrator at the top, then the agents in groups: **Needs you** (one asked you something, stopped without a report, or has not read its messages), **Working** (workers sit under the job orchestrator that started them), **Open questions** and **Finished**. Each row says what the agent is doing and opens its session in your host. Click a row for its brief, model and folder, and to end the session; click a group to fold it.
- **[Settings](#settings)**: what agents may do, plugins, appearance, config files, storage, backup and health.

Header controls: **Refresh** (reloads the board and also runs every enabled integration's poll, showing "Polling…" until they finish, then a message for any poll that failed), **Chat** (talk to the orchestrator), a switch for light, dark or following the system (see the [theme guide](theme-guide.md)), and on the Board the **filters**: a button (or `/`) that opens a small panel to show only some cards, by text, project, label, type, needing you, or waiting for an answer. The button is filled while a filter is on; **Show everything** clears them.

### The board

The first row, **For your attention**, is always there. Its **Outbox** section has a tile for each action waiting for your approval and each failed send; under it, a footer counts the actions being sent, and links to the Outbox history. Its **Needs you** section has a tile for each permission prompt, question, config proposal, overdue mailbox, failed plugin, and backup or storage warning. Reply, Dismiss… and Deny… are on the tile; a question or permission also opens a popup with the full text. While anything waits, the whole bar is highlighted (red when something failed), also when you have collapsed the row, so you see it at a glance; its pills then count each section. It opens by itself when a new item arrives and collapses when the last one is gone. The `⚑` flag in the header and the `n` key jump to it.

The board is drawn as **rows**, and each row holds **sections**:

| Row | Sections | A job is here when |
|---|---|---|
| For your attention | Outbox, Needs you | not jobs: see below |
| Incoming | FYI, Alerts, Reviews | status `todo` and type `fyi`, `alert` or `review` |
| In progress | Tickets, Tasks | status `active`, type `ticket` (Tickets) or any other (Tasks) |
| To do | To do, Pending | `todo` (To do) or `waiting` (Pending) |

A job goes in the first section that matches it, so it is never shown twice. A job no section matches shows under **Other** in the last row, so nothing is hidden. Click anywhere on a row's bar to close or open the row (on a project's row, its title opens the project instead). A closed row is only its bar, with a pill for each section that shows its count and stands out when there are cards in it; you can drop cards on the pills. The choice is remembered in your browser (the For your attention row is the exception, below). To change the layout, see [Board rows](#board-rows).

The Incoming bar shows when each integration you use last checked for news, or why a check failed. Integrations that are switched off are not shown.

The **bar at the bottom** is where jobs end: **Completed**, **Cancelled**, **Dismissed** and **Parked**. It grows while you drag a card, and dropping the card on one finishes or parks the job with no more questions. Click one to list what is in it; **Bring back** returns a job to To do. **Dismissed** also holds the inbox items that you or the orchestrator dismissed, and there Bring back returns one to To triage. The newest are first. Finished jobs are listed until they are archived (14 days, or `jobs.archive_after_days`), dismissed items for 14 days, and parked jobs until you bring them back. Drag the top border of the list to set its height, and double-click it to reset; the browser remembers it.

Raw inbox items and due reminders show as a **To triage** strip across the top of the Incoming row, only while there are some.

**Cards.** The top line of a card says what is happening: what it needs from you, who it waits on, **Working** while an agent runs, or **Waiting for an answer** when the orchestrator has a request about it. Under the title come the `Status:` and `Next:` lines from the start of its Summary, up to two lines each, so you can read where a job is at a glance. The pill under them says what the card stands for: a Jira key, `web-app#214` for a GitHub issue, `PR web-app#231` for a pull request, or the type of job when it has no reference. Rest the pointer on it for the full name; when Plexus knows the address, clicking the pill opens it in a new tab. Clicking anywhere else on a card opens its popup. The `⋯` button (or a right click) opens the card menu: each row of the board (rest on it to see its sections and pick one), **Finish or park**, **Order in this list**, Labels, Chat about this, and **Open in Orca** (or whichever agent host you use) when the job has a live worker or job orchestrator. The same link is on project rows, in the card popup, on the Sessions screen and, for the orchestrator, in the chat panel. It takes you as near to the session as the host allows: its own tab, else its workspace, else the host's window, and a message says what is left to do. Orca can open a terminal session's tab but not a chat's, so for a chat it opens the workspace and names the tab. Claude Code on its own has no window to bring forward, so you get the command that opens the session, to copy. Dragging a card to a section changes its status (Pending asks "Waiting on"). A message says where the card went, with **Undo**, and closes by itself after 10 seconds. A section that only takes one type (Reviews takes `review` jobs) refuses other drops and says so.

**The card popup** (click a card): the full card, buttons for where the job is (To do, Active, Waiting) and for finishing or parking it (Completed, Cancelled, Dismissed, Parked), the Files list, the runs and their reports, and a **Review** button on `review` jobs that opens the newest run report. It starts with the card's Card line and its Status and Next lines (and what a waiting job waits on). Each part below has a header you click to open or close it; at first only Summary and a project's In flight are open (and Files on a review), and the page remembers your choice for each part. Long lists show their first rows with **Show all**. Drag the popup's right edge to change its width, or use the full screen button; the page remembers both. **Sessions** has **Start** when nothing is running on the job and **Go to** when something is; open the part and press **Another** for a second session. **Files** lists the job's `job.md`, run reports, briefs, notes and any file an agent registered with `plexus job add-file`. **View** opens a rendered page (`/view`) in a new tab for `.md` and `.txt` files inside the data folder; **Edit** opens the file in your editor. A chip beside Edit names the zone the file is in (`server` means Plexus writes it, so your edits may be overwritten).

### Dismissing and starting work on triaged cards

Jobs in the Incoming row have two buttons. (In the popup, use **Dismissed** at the top.) **Dismiss** closes the job with the outcome `dismissed` (it asks first, except for `fyi`; an Undo message follows). The start button depends on the type: `alert` shows **Start investigation**, `review` shows **Start review** (each sends the orchestrator a request to follow your playbook and the card says "Waiting for an answer" until it does), and the rest show **Start work** (moves the job to Active; an `fyi` also becomes a `task`).

## Jobs

A job is a card on the board with a title, a type, a status and notes. Statuses are `todo`, `active`, `waiting`, `parked` and `done`. A job that is done has an outcome: `completed`, `cancelled` or `dismissed`.

Job types come with Plexus or from your config folder (`plexus job-type list` shows them with their sections): `task` (the general one), `ticket` (tracker work), `fyi` (something to know about; you dismiss it), `alert` (an alert you are on duty for; adds an Investigation section) `review` (a pull request to review; adds a Report section) and `project` (a large piece of work with several threads; adds Plan and In flight sections).
```sh
plexus job create --id node22 --title "Move services to Node 22"
plexus job move node22 active
plexus job move node22 waiting --waiting-on "CI runner image from example-team"
plexus job log node22 --text "Rebased on main"
plexus job decide node22 --text "Use the LTS image"
plexus board
plexus job list
plexus job show node22
```

**Projects.** A project is a job of type `project`. A job belongs to it through its `project` key, which holds the project job's id. The key replaces the old `project:<name>` label, which is now an ordinary label; to convert one, set the key and remove the label.
```sh
plexus job create --id build --title "Build" --type project
plexus job set-fields node22 --project build
plexus job set-fields node22 --project null
```
The project must be a job of type `project` that is not done. A `project` or `review` job cannot have a project. The Board's Project filter and `plexus board --project build` show only the jobs with that key. When a project is done, its jobs keep the key and show as ordinary cards.

A project's job orchestrator follows the `project` playbook. It creates a task card for each thread that will outlast the sitting (an email sent, a request made, a worker started) and tells you, keeps each task's status and what it waits on current, and keeps the project's Summary, Plan link and top line current. The plan stays where it already is (a design, a tracker epic, a note); the card links it. When you ask for a refresh it re-checks each task and rewrites the extra In flight items. When you tell it a reply has come, it updates the task. Ask `status` about a project and it reads the project card and its In flight list.

A project can follow other people's tickets without a card for each one. Set the project's `watch` field to the tracker system (`plexus job set-fields build --fields '{"watch": {"system": "jira"}}'`). By default the project watches the descendants of its primary ref (an epic's children and their sub-tasks); give `query` (JQL for Jira, a search for GitHub) to watch the result of a query instead. `plexus project refresh build` reads the tracker, refreshes the project's refs and, when the project's orchestrator is running, asks it to refresh the In flight items. Nothing refreshes on a schedule. `plexus job show build` then returns `in_flight`: the project's open jobs with what each waits on, the watched tickets (assignee, status, blocked) that are not already a ref of a job, and the In flight section the orchestrator writes. `plexus project refresh build --ask false` skips the request to the orchestrator.

On the Board each open project is a row below In progress, with Active, Waiting and To do sections holding its tasks. The row's bar shows the project's title (click it to open the project card), its top line, the number of tasks, a **⚑ Needs you** marker when a task has an approval or request waiting, a session of it is asking, or a watched ticket is blocked, and a **Refresh** button that runs `project refresh`. Drag a card into a row to put it in that project (it also takes the section's status); drag it out to another section to take it out. A review cannot be put in a project, and parked and done tasks stay in their usual sections. Opening the project card refreshes the tracker items (without asking the orchestrator) and shows Summary, Plan, In flight, Decisions and Log.

The job's files live in the data folder, so you can also edit them in any editor.

Reminders:

```sh
plexus reminder add --at 2026-12-10T09:00:00Z --text "Check the CI image" --job node22
plexus reminder list
```

## Working with agents

Three kinds of agent session do the work, all started through your host plugin (Orca or Claude Code) and your runtime plugin (Claude Code):

- The **orchestrator**: one long-lived session that reads your chat messages, your inbox and the other mailboxes, triages incoming items, creates jobs and starts the others. It runs in its own folder beside the data folder (`Plexus` or `orchestrator`).
- A **job orchestrator**: one per larger job, started by the orchestrator. It breaks the job into runs and keeps the job's charter. Its folder is `job-orchestrators`.
- **Workers**: short-lived sessions that do one run from a written brief and finish with a report. A run that changes no code (a review, an investigation) starts in the `workers` folder; code work starts in a git worktree of the repository. The session that started a worker, or the one that has taken over its role, can change the worker's task by message, so a change you tell the job's orchestrator reaches its workers. Messages from other sessions cannot, and no agent's message approves anything.

### Starting and replacing the orchestrator

While no session holds the orchestrator role, the Chat panel and the Sessions screen show **Start orchestrator**. It starts one session through your host and runtime, in the orchestrator's folder (created if missing), on the runtime's `orchestrator` model tier, and the session joins the role by itself. In a terminal: `plexus session start-orchestrator` (it prints a dashboard link, because starting the orchestrator needs you, not an agent). Calling it again while one is starting or live returns that session.

Plexus asks your host once a minute which sessions it still has. One the host no longer has is marked `lost`: it gets no messages, and it is ended after a day (`sessions.lost_after`). An idle chat is not lost, even though Orca stops its process after about half an hour: the next message starts it again. A session marked lost by mistake is live again as soon as it calls Plexus.

Drag the Chat panel's left border to change its width (or focus the border and use the arrow keys); double-click it to reset. The width is kept in this browser.

When the orchestrator's context is full, use **New orchestrator session** in the Chat panel (or `plexus session start-orchestrator --replace`). The current orchestrator is asked to write its hand-over (`STATE.md`), a new session starts and takes the role over, and the old one is marked `superseded` but keeps running until you close it in your host. By hand: start any session in the orchestrator folder and type "take over" (or `/takeover`). It registers and takes the role in one step (`plexus session register --role orchestrator --takeover`), reads the hand-over and replies with what is running and what waits on you. To replace a job's orchestrator, type "take over <job>" in a new session in the job orchestrators folder.

Models come from the runtime plugin's settings: Settings > Plugins and packages > `runtime-claude-code` > Settings: `models` maps the tiers `cheap`, `default`, `deep` and `orchestrator` to model names (`orchestrator` falls back to `default`).

### Starting work by hand

Agents act through the same commands. You can start them yourself:

```sh
plexus run create node22 --brief-file brief.md
plexus session start --role worker --job node22 --run 1
plexus session list
```

Leave out `--placement` for work that changes no code. For code, give `new_worktree` (Plexus asks the host for a fresh worktree) or an existing `worktree` of the repository. Plexus refuses a placement inside another Plexus's data folder or inside an orchestrator's folder.

How a session you start opens is up to the host, which describes its own choices. Set them in Settings > Agent host, for every project or one, or for one start under "In <host>" in the start dialog. On Orca you choose a chat or a terminal, a tab in its workspace or its own window, and whether it comes to the front. On the command line: `plexus host set-options --options '{"surface":"terminal"}'`. Workers an orchestrator starts are not affected. On Windows your browser asks the first time whether it may open Orca; allow it, and tick the box to always allow it, or Orca stays behind your browser.

With the Orca host, Orca must be running and its `orca` command on your PATH (`plugins.host-orca.orca_bin` and `worktree_root` are in Settings > Plugins and packages). With the Claude Code host, Claude Code must be installed, logged in once with `/login`, and its background service running.

An agent finishes a run by writing a report (`plexus run report`); you read it on the card. End a worker only after its run has a report: ending it earlier marks the run abandoned (a late report is still accepted once from you or the coordinator).

### Asking a quick question

Use the box at the bottom of a job's popup; **Ask** on a card or a project row opens it ready to type. Press Enter to ask (Shift+Enter starts a new line). The question goes to whoever knows the job best, and the answer comes back in the popup:

1. the worker you are talking to on the job (an interactive or yolo run),
2. its job orchestrator,
3. the Plexus orchestrator,
4. a new read-only session.

The box names who will answer; click the name to pick someone else. **Open in Orca** (or your host's name) takes you to that session to carry on there. The conversation folds down to one line when you click elsewhere in the popup, and says **New answer** when one arrives.

A read-only session knows the job's title, status, Summary and repository folder. Your next question goes to the same session. To start one from a terminal:

```sh
plexus session ask node22 "Which tests still need Node 20?"
```

`plexus job ask node22 "Where is this up to?"` asks in the order above instead. `--to` picks one of them (`worker`, `job_orchestrator`, `orchestrator` or `quick`). A worker on a standard run is not asked, because a question would interrupt it. `plexus job conversation node22` shows your questions and their answers.

A question adds no run, no report and nothing to the card. To keep an answer, tell the session to save it: it adds one line to the job's Log. If it turns into real work, ask the session to make it a run.

The session only reads. Its file-editing tools and the usual git writes (commit, checkout, reset, push and the like) are blocked, and it is told not to change anything. A shell has other ways to write a file, so treat this as a guard rail, not a sandbox. It runs in the `quick` folder beside your data folder rather than in your checkout, so these limits do not reach your own sessions there.

Open questions show in the card's popup and menu and on the Sessions screen, where you can end them. Closing the tab in your host ends one too, after a few minutes.

### Talking to a worker in its chat tab (interactive runs)

An interactive run is a worker you talk to, for a second thread on a job (a design discussion, an investigation you want to steer). Ask the job's orchestrator for one, or start it yourself:

```sh
plexus run create node22 --mode interactive --brief-file brief.md
plexus session start --role worker --job node22 --run 2 --name "node22 topic"
```

The host shows the session as a chat tab with that name. Your messages in the tab direct the work within the brief's goal, and the worker asks you questions in plain chat text. It keeps `work/discussion.md` current and writes only log lines on the card. When you say the thread is done, it shows you its report, including a "For the card" section, and reports. The job's orchestrator then applies that section to the card, keeps lasting material in the job's notes and releases the session.

### Yolo sessions

A yolo session is a worker with every tool your own Claude Code sessions have, placed in a job: a run, a folder and a report to the job's orchestrator. Start one when you want to work in a chat yourself without Plexus's limits:

```sh
plexus run create node22 --mode yolo
plexus session start --role worker --job node22 --run 3 --name "node22 yolo"
```

> **Warning:** a yolo session's outward actions bypass the outbox. Plexus adds no permission rule of its own, so pushes, pull requests, Jira and Slack writes and any shell command run without a Plexus approval. Your own Claude Code settings (`~/.claude/settings.json`) still apply.

The session gets a description of its environment and no task: it acts only on your messages in its chat tab. With no `--brief-file`, the run gets a short brief that says so. With no placement it starts in the `workers-yolo` folder beside the data folder; give a `new_worktree` placement for code. The card logs `yolo session … started` and `yolo session … ended`. When you say you are done, it reports with `run report` (optionally with a "For the card" section) and `session done`, and the job's orchestrator merges the report.

From the board, open a job's `⋯` menu and choose Start interactive run… (a brief is required) or Start yolo session… (the brief is optional and the dialog repeats the warning above). The dialog's Where choice sets the placement: the default folder, a worktree the job's sessions have used (or any path), a new worktree (repository, branch, base) or a folder. A refusal from the server, such as an orchestrator's own folder, shows in the dialog and a corrected Start reuses the planned run. Each makes the two calls above for you. The Sessions view shows the run as `3 · yolo` or `3 · interactive`, the card's Sessions line names the mode and the session, and the job's tile carries an Interactive or Yolo tag, in the warning colour for yolo, while such a session is live.

### MCP servers for agents

Workers can use no MCP server except Plexus's own, and the orchestrators are asked before each call. To let a role use a server without a prompt, add it under `agent_mcp` in `plexus.yaml`, in Settings > Config files or by approving an agent's config proposal:

```yaml
agent_mcp:
  worker:
    github: {access: read}                 # writes stay denied by integration-github
    plugin:slack:slack: {access: read}     # a plugin server: plugin:<plugin>:<server>
    glean: {access: read, allow: [chat, company_search]}
    stash: {access: write}
```

Name each server as Claude Code lists it (`claude mcp list`). `access: read` allows the server except its write tools, which the integration packages list (`integration-github`, `-jira`, `-slack`) and your `deny` adds to. A server no package covers needs a `deny` list of its write tools or an `allow` list of its read tools; otherwise it stays denied and `plexus doctor` says so. `access: write` allows every tool, so the agent can change that system without an outbox approval. `ask: [<tool>]` makes a tool prompt, for the orchestrators only. Poll runs use their schedule's own list. An applied proposal takes effect at once; a hand edit at the next `plexus restart`.

### Mail

Every session, every role and you have a mailbox. Chat is mail from you to `role:orchestrator`; it waits there while no session holds the role. A host wakes a live recipient when mail arrives. Mail that stays unacknowledged is **re-noticed**: after the first wake-ups (at once, then 1, 5 and 15 minutes) a live recipient gets one short reminder every 15 minutes, up to 8 times, naming how many messages wait and in which box. Tune it with `delivery.renotice_after` (`0` turns it off) and `delivery.renotice_max` in `config/settings.yaml`. A message past its last reminder shows as overdue under Needs you and in `plexus doctor`.

A question a session asks you stays under Needs you until it is closed on its own: you answer it (Reply in the Chat panel), you dismiss it (Dismiss, with an optional note the session reads), or the session withdraws it (`plexus mail withdraw <id> --reason "..."`). Answering one question no longer clears the others. **Mark all read** in the Chat panel dismisses every open question after a confirm that says how many sessions will be told. A worker's Orca permission prompt, relayed by its orchestrator, shows as a **Permission** item: allow it in Orca, or press **Deny…** to have the orchestrator deny it; the item also closes when the worker ends.

```sh
plexus mail read --box role:orchestrator
plexus mail ack --box role:orchestrator --upto 12
```

## Approving outward actions

Agents do routine work on their own branch themselves, with your `git` and `gh`: they push a feature branch, open and update its pull request, and rerun CI. Anything else that other people see, such as a merge, a comment or a Jira or Slack change, they draft in the outbox and you approve it.

Each action of an outlet has a mode:

| Mode | What happens | Default for |
|---|---|---|
| `direct` | The agent does it itself, without asking | GitHub `push`, `pr.create` (which covers editing the pull request) and `ci.rerun` |
| `auto` | Plexus sends it without asking | nothing |
| `ask` | It waits for you | everything else |
| `deny` | It is refused | nothing |

Change a mode in Settings > Send policy, for every project or for one under "Different for a project". A change reaches sessions started afterwards. To go back to approving every push, set `push` to `ask`. Only actions with a matching command line, such as GitHub's, can be `direct`.

> **Warning:** with `push` direct, Plexus blocks the usual ways to force a push or delete a branch, but it cannot reliably tell your default branch from another. Turn on branch protection for the default branch of every repository your agents work in; `plexus doctor` warns about the ones without it.

An agent drafts like this:

```sh
plexus outbox draft --integration github --action comment \
  --target '{"repo":"example-org/app","number":412}' \
  --content "Rebased on main; CI is green." --summary "Tell reviewers the PR is rebased"
```

The content is sent exactly as you write it, also when it looks like JSON. For an action whose content is an object, such as GitHub's `issue.create`, write that object as JSON. `--content-file <path>` reads the content from a file instead.

You list and read drafts with:

```sh
plexus outbox list
plexus outbox show <id>
```

**The approval screen** (`#/approvals`, opened by **Review** wherever something waits for you) lists everything waiting, outward actions and config changes together, the oldest first. An item you have already decided opens on the same screen, with what happened to it, and so does a Review from the tray, in a small window of its own. For each one:

- The heading says what will happen and where; under it are the job it is for and the agent's reason.
- An action shows the text that will be sent. A config change says what it does in plain words, marks anything that lets agents do more without asking you as **Less safe**, and has the changed lines folded below.
- **Approve and send** (or **Approve this change**), **Edit** and **Reject…** stay in view at the bottom. Rejecting asks for a short note, which goes to the agent. An edited item comes back to be approved with its new content.
- **Details** holds the exact content, its target, the policy and the hash.

After each decision the next item opens. Approve works only once the page has checked that what it shows is what will be sent. The send policy for each outlet is shown by `plexus policy show` and changed in the dashboard.

An outlet can also send some actions without asking, by rule. An action that a rule names is no longer `direct` by default. Each rule in `send_policy.<outlet>.auto_when` in `plexus.yaml` names an action and, optionally, target globs, job globs and an `until` time; an action that matches one is sent at submit and shown as "Sent without approval (auto: <rule>)". 
Add one in Settings > Send policy, under **Send without approval when**. **+ Add rule** asks for:

- **Action**, and the limits that fit it: for a merge, the repository and the branch it goes into. Empty means any. Put a comma between several.
- For a push or a new pull request, tick boxes that limit the rule to the job's own branches (`require`, below).
- **More limits**: the jobs, by id; the last day the rule holds; and its name, which is filled in for you.

A sentence at the bottom says what the rule will let through. **Edit** opens the same form. Plexus asks you to confirm a rule that may let more go without approval.

In limits, upper and lower case differ, and a pattern must match the whole value: `my-org/*` is every repository of `my-org`, `iter/*` matches `iter/fix` but not `iter/fix/two`, and `iter/**` matches both.

The same rules in `plexus.yaml`, to push without asking to `iter/` branches of your own repositories, open their pull requests and merge into `main`:

```yaml
send_policy:
  github:
    mode: ask
    auto_when:
      - name: push-own-branch
        action: push
        target: { repo: ["example-org/*"], branch: ["iter/*"] }
        require: [plexus_worktree]
      - name: pr-own-branch
        action: pr.create
        target: { base: [main] }
        require: [pushed_by_job]
      - name: merge-green
        action: pr.merge
        target: { repo: ["example-org/*"], base: [main] }
```

`*` stops at `/`; `**` does not. `require` limits a rule to branches the job owns: `plexus_worktree` holds when Plexus created the push's worktree for the action's job (a worktree made by hand does not count), and `pushed_by_job` when the same job has already pushed the branch (the PR's `head`) through the outbox or, for an action other than a push, when the branch is that of a worktree Plexus made for the job in that repository. An action with no job, or a target without those fields, fails the condition and waits for you. Only your credential can change `plexus.yaml`. The exact shape is in `packages/plexus/src/core/schemas/defs/data/plexus-yaml.schema.json`.

## Inbox, cards and triage

[Integrations](integrations-guide.md) poll on a schedule (every 15 minutes by default) and put what they find in the **inbox** as **raw items**: a machine title, the source's own markup (Slack `:emoji:` and `<@U123>` codes, bare links) and a link. A raw item is not yet your work. On the board it sits in the **To triage** strip. A **card** is a job: a readable title, a Summary, a type and a status. Triage turns a raw item into a card, or removes it.

Triage is done by the orchestrator while it runs (the core accepts nothing by itself, so raw items wait in To triage until a session is running; you can also triage by hand). For each item it decides whether you need to see it: if so, it accepts it with a plain-sentence title, a short Summary (what it is, why it matters, what happens next) and a job type; if not, it dismisses it with a reason. You can do the same on the tile, or in the popup it opens:

- **Create job** (the New job form; the type is a select of your job types), **Link to job** (attach the item to a job you already have) and **Dismiss** (with an optional reason). A raw GitHub pull request tile also has **Start review**, which creates a `review` job and asks the orchestrator to start the review.
- To bring back an item dismissed by mistake, click **Dismissed** at the bottom of the board. `plexus inbox list --status dismissed` lists the older ones, for 90 days. A dismissed item also comes back by itself when one of your searches finds it for a new reason, for example when the issue is assigned to you or your review is asked for again.
- A `review` job finishes by itself: after each GitHub check, a review whose pull request was merged moves to done as `completed`, and one whose pull request was closed without merging as `cancelled`. A review an agent is still working on waits for a later check, one you bring back stays, and jobs of other types are left alone, as your own work often goes on after a merge.

```sh
plexus inbox list
plexus inbox accept <id> --create '{"id":"retry-fix","title":"Review the retry change in example-org/app#418","type":"review"}'
plexus inbox dismiss <id> --reason "A bot comment, nothing to do"
```

### Tell the orchestrator how you triage (the playbook)

The orchestrator follows your rules before its own judgement. Write them as a **fragment** in the `custom/fragments/` folder of your config folder: a Markdown file whose front matter names the roles that read it. It is added to the orchestrator's instructions after the built-in triage text. A generic example, `custom/fragments/my-triage.md`:

```markdown
---
roles: [orchestrator]
---
## My triage rules

- A GitHub review request for a repository under example-org: create a `review` job.
- A comment on one of my own pull requests: create an `fyi` job; dismiss it if a bot wrote it.
- An alert from the paging tool while I am on duty: `alert`; otherwise `fyi`.
- A Jira issue assigned to me: `ticket`.
- A Slack message that only mentions me in a social channel: dismiss with the reason "social".
- Everything else: leave it in To triage for me.
```

The easiest way to add one is Settings > Config files > **New file…**. Then run `plexus restart` (instruction text is read when the server starts). Check it with `plexus role orchestrator`, which prints the text the orchestrator receives. Agents can also propose a fragment, or any other change to your configuration, including `plexus.yaml` and deleting files: they edit a copy, and nothing changes until you approve the proposal. Changes to `plexus.yaml` always need your approval. Which job types exist: `plexus job-type list`.

A fragment can be narrowed with `job_types: [review, ticket]` (the job's type) and `modes: [interactive]` (the run's mode: `standard`, `interactive` or `yolo`). It then loads only for a session whose job and run match; a session with no job or no run does not match a condition that needs one. Conditions combine with `roles` by AND.

### Replace a built-in skill or role

A fragment adds instructions. To change built-in ones, put your own whole file in the config folder: `custom/skills/<name>/SKILL.md` for a skill, or `custom/roles/<role>.md` for a role (`orchestrator`, `job_orchestrator`, `worker` or `poll`). Start from the built-in text, which `plexus custom list <name>` returns, or ask an agent to propose the change. A changed role needs a restart.

The Approval section of the `send` skill must stay exactly as it is, and the Rules cannot be replaced. A file that breaks this is refused when saved; if it is already in the folder, Plexus uses the built-in version and `plexus doctor` says why.

Your file does not receive later built-in changes. When the built-in version changes, `plexus doctor` warns, and Settings > Config files shows a notice on the file with the new built-in text. Update your file, or press **Keep mine**.

## Settings

Open Settings with the sliders icon. Most changes apply at once. A plugin's settings apply when you restart that plugin, and a few others need `plexus restart`; saving tells you which.

| Tab | What you do there |
|---|---|
| **Send policy** | Decide what agents may send without asking you: for each service, each action and each project. Also turns on approving from chat, and holds the rules for [sending without approval](#approving-outward-actions). |
| **Agent host** | See which app your sessions run in, and choose how the ones you start open: for Orca, a chat or a terminal, a tab or a window, and whether it comes to the front. For every project or for one. |
| **Plugins and packages** | Turn integrations, hosts and runtimes on or off, change their settings and tokens, restart them, and add or remove [packages](extensions-guide.md). |
| **Credentials** | Set, replace or remove any token. Make new Plexus tokens, or sign browsers out. |
| **Appearance** | Light, dark or as your system, and which [themes](theme-guide.md) those are. |
| **Board** | The older column list, which today's board does not use. See [Board rows](#board-rows). |
| **Config files** | Edit any file in your config folder that Plexus reads. Saving checks it first and says what the change does. Anything that lets agents do more without asking you is marked "Less safe". |
| **Config proposals** | Changes agents have proposed to your settings, skills or instructions, waiting and decided. Choose here whether changes to your own skills, instructions and job types need your approval. |
| **Storage** | What takes up space, when to warn you, how long old files are kept, and how to shrink the git history. |
| **Backup** | Back up now, and how soon to be reminded. |
| **Doctor** | Check everything, and restart the server. |

Send policy and Credentials leave out plugins that are switched off. **Show**, at the bottom of Send policy, lists those too.

**Tokens** go into your computer's own secret store. A value is never shown again, and is never in a settings file.

**Changes from the terminal.** Commands that change settings, tokens or plugins need you, not an agent, so they print a link to the dashboard. Open it and press Run. The link holds no password.

```text
Run this in the dashboard: http://127.0.0.1:7420/#/cmd/backup.create?dir=%2FVolumes%2FBackup
```

## All settings

Settings live in files in your [config folder](#where-things-are), and you can edit them all in Settings > **Config files**:

| File | Holds |
|---|---|
| `config/settings.yaml` | How Plexus behaves. [Its keys](#configsettingsyaml). |
| `plexus.yaml` | What is switched on, and what agents may do. [Its keys](#plexusyaml). |
| `config/profile.md` | What agents should know about you, in your own words. |
| `custom/` | Your own [instructions, skills and roles](#tell-the-orchestrator-how-you-triage-the-playbook), [job types](extensions-guide.md#job-types) and [themes](theme-guide.md). |
| `config/local.yaml` | The same keys as `settings.yaml`, for this computer only. Not in the git history, and not shown in the dashboard. |

You only write what you want to change. To see a value, and which file it came from:

```sh
plexus config show delivery
```

Lengths of time are a number and a letter: `90s`, `15m`, `24h` or `7d`.

### config/settings.yaml

| Key | Default | Meaning |
|---|---|---|
| `timezone` | `system` | The zone times are shown in, such as `Pacific/Auckland`. |
| `working_hours` | none | When integrations check for news. See below. |
| `server.port` | `7420` | The port of the dashboard. Needs a restart. |
| `jobs.archive_after_days` | `14` | How long a finished job stays on the board. |
| `jobs.default_type` | `task` | The type of a new job when none is given. |
| `themes.light`, `themes.dark` | `light`, `dark` | The themes used as light and as dark. |
| `board.rows` | the built-in rows | [Your own board layout](#board-rows). |
| `backup.warn_after_days` | `7` | When to remind you about a backup. |
| `backup.keep` | `2` | How many backups to keep in a folder. `0` keeps them all. |
| `storage.warn_size_gb` | `2` | The size of the data folder at which to warn you. |
| `outbox.draft_ttl_hours` | `24` | How long a draft an agent never submitted is kept, once its session is gone. |
| `sessions.start_timeout` | `10m` | How long a new session may take to report in before Plexus gives up on it. |
| `sessions.lost_after` | `24h` | How long a session its host no longer has is kept as lost before it is ended. |
| `delivery.overdue_after` | `15m` | When a message an agent has not read counts as overdue. |
| `delivery.renotice_after` | `15m` | How often a running agent is reminded of unread messages. `0` turns it off. |
| `delivery.renotice_max` | `8` | How many reminders it gets. |
| `schedules.<id>` | | Change one scheduled task: `enabled`, `interval` or `cron`, and `working_hours`. [Examples](integrations-guide.md#check-more-or-less-often). |
| `plugins.<id>` | | A plugin's own settings. For integrations, see the [integrations guide](integrations-guide.md); for hosts and runtimes, [below](#host-and-runtime-plugins). |

`git.author_name`, `git.author_email`, `logs.max_file_mb` and `board.columns` are accepted but have no effect today.

With `working_hours` set, integrations check for news only within them:

```yaml
working_hours:
  days: [mon, tue, wed, thu, fri]
  start: "08:00"
  end: "18:00"
```

### Board rows

`board.rows` replaces the whole layout, so list every row you want. A job goes in the first section that matches it, from the top. This one keeps the usual rows and gives urgent work a row of its own:

```yaml
board:
  rows:
    - id: urgent
      title: Urgent
      sections:
        - { id: urgent, title: Urgent, match: { status: [todo, active], labels_any: [urgent] } }
    - id: incoming
      title: Incoming
      sections:
        - { id: fyi, title: FYI, match: { status: [todo], type: [fyi] } }
        - { id: alerts, title: Alerts, match: { status: [todo], type: [alert] } }
        - { id: reviews, title: Reviews, match: { status: [todo], type: [review] } }
    - id: progress
      title: In progress
      sections:
        - { id: tickets, title: Tickets, match: { status: [active], type: [ticket] } }
        - { id: tasks, title: Tasks, match: { status: [active] } }
    - id: todo
      title: To do
      sections:
        - { id: todo, title: To do, match: { status: [todo] } }
        - { id: pending, title: Pending, match: { status: [waiting] } }
```

A section can match on `status` (`todo`, `active`, `waiting`, `parked`, `done`), `type`, `labels_any`, `labels_all`, `ref_system` (such as `github`) and `ref_kind` (such as `pr` or `issue`). When it names several, all must match. Add `collapsed: true` to a row to start it closed.

### plexus.yaml

Changes here always need you: an agent can propose one, and you approve it.

| Key | Default | Meaning |
|---|---|---|
| `host` | chosen at setup | The app sessions run in: `orca` or `claude-code`. `plexus host use claude-code` changes it properly. |
| `runtime` | chosen at setup | The coding agent: `claude-code`. |
| `plugins` | the host, the runtime and GitHub | Plugins that are switched on. |
| `packages` | none | Packages you have installed. Plexus writes this. |
| `send_policy.<service>` | `ask` | What agents may send. Its keys are `mode`, `actions`, `projects`, `chat_approval` and `auto_when`: see [Approving outward actions](#approving-outward-actions). |
| `proposals.custom` | `ask` | `auto` applies agents' changes to your own skills, instructions and job types without asking. |
| `start_options.<host>` | the host's own | How sessions you start open. Set it in Settings > **Agent host**. |
| `agent_mcp.<role>.<server>` | none | [MCP servers](#mcp-servers-for-agents) agents may use. |
| `git_commits` | `true` | Keep the history of both folders in git. |
| `retention.<kind>_days` | `90` (`cache`: `30`) | How long old `attachments`, `logs`, `cache`, `mail`, `events`, `inbox` items and `sessions` are kept. Jobs and their files are never deleted. |
| `format_version`, `migrations` | | Kept by Plexus. Leave them alone. |

### Host and runtime plugins

| Plugin | Setting | Default | Meaning |
|---|---|---|---|
| `host-orca` | `orca_bin` | `orca` | The Orca command, or its full path |
| | `worktree_root` | none | A folder that worktrees Orca makes for Plexus must be in |
| | `agents` | `{claude-code: claude}` | Which Orca agent runs each runtime |
| `host-claude-code` | `claude_bin` | `claude` | The Claude Code command, or its full path |
| `runtime-claude-code` | `claude_bin` | `claude` | The same, for the runtime |
| | `models` | `{cheap: haiku, default: sonnet, deep: opus}` | The model for each tier of work. Add `orchestrator` to give the orchestrator its own; otherwise it uses `default`. |

### Environment variables

Rarely needed. They count for the server when it starts, and win over the files.

| Variable | Does |
|---|---|
| `PLEXUS_DATA`, `PLEXUS_CONFIG_DIR` | Use another data or config folder |
| `PLEXUS_CONFIG__<KEY>` | Set one key of `settings.yaml`, with two underscores for each dot: `PLEXUS_CONFIG__SERVER__PORT=7431`. Not for `plugins` or `schedules`. |
| `PLEXUS_SECRET_<NAME>` | Give a token without the secret store: `PLEXUS_SECRET_GITHUB_TOKEN` |

## Command line

Everything in the dashboard is also a command.

- `--json` prints the full result as one line of JSON.
- `--quiet` prints nothing on success.
- `--data <dir>` uses another data folder.
- `plexus help` lists every command; `plexus job move --help` (any command) describes one.
- `plexus plugin list`, `plexus secret list` and `plexus host status` show how things are set up.

## When something is wrong

Start with `plexus doctor`. Each finding names a fix; if the server is not running it says so (`plexus start`). Then the things that went wrong most often:

| Symptom | Cause and fix |
|---|---|
| Nothing happens after a restart, or the dashboard is unreachable | The server is not running. `plexus start`; with the login item, `launchctl kickstart -k gui/$(id -u)/plexus.server` (macOS) restarts it. The log is `.plexus/logs/server-<date>.log` in the data folder (the tray's Open log opens it). |
| `plexus` says the versions differ | An update is installed but the old server still runs. `plexus restart`. |
| Items sit in To triage | No orchestrator is running. Open Chat > **Start orchestrator**, then ask it to triage. |
| An integration shows no new items | Press **Refresh** (it polls every enabled integration) or run `plexus schedule run poll:<plugin-id>`. A failed poll shows its reason on the board's Incoming bar and in `plexus schedule list` (`last_error`). Re-enabling a plugin polls at once. |
| A plugin is `failed` with `missing_secret` | The token is not set: Settings > Plugins and packages > the plugin's Settings > Set (or Sign in), then Restart. |
| A worker cannot write its report ("forbidden") or has no session token | The worker did not register. On the Orca host a worker must run `plexus session register --role worker` first; `plexus role worker` should include a "Host: Orca" section saying so. If it does not, check `plexus host status` and restart the server, then start the worker again. |
| `session start` is refused for the placement | A placement in another Plexus's data folder or in an orchestrator's folder is refused on purpose. Omit `--placement` or give a worktree. |
| Two sessions look like the orchestrator | The old one shows `superseded` after a takeover; it keeps running until you close it in your host. |
| Mail seems ignored | `plexus doctor` lists overdue mail. The orchestrator may be busy; it is re-noticed every 15 minutes while live. Ask it in Chat, or check Sessions for a lost session. |
| Claude Code sessions will not start | Open `claude` once and `/login`; check `plexus host status`. |

A stray session or folder from an old setup is harmless; Plexus never deletes your folders.
