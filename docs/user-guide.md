# Plexus user guide

Plexus keeps your work as jobs, runs coding agents against them, and sends nothing outward until you approve it. This guide covers everyday use: the install, the dashboard, jobs, the orchestrator and its helpers, the inbox, the integrations, and what to do when something is wrong.

## Install and set up

You need Node 22.18 or later and git.

```sh
npm install -g @sparkkz-ai/plexus
plexus init
```

`plexus init` asks which agent host and runtime to use, creates the data folder and the config folder, starts the server and opens the dashboard. Add `--yes` to take the defaults. It is safe to run again (it repairs what is missing).

Later:

```sh
plexus start    # start the server (it also starts at login unless you ran init with --no-login-item)
plexus open     # open the dashboard in your browser
plexus doctor   # check that everything is healthy
```

### Where things are

| What | Default | Notes |
|---|---|---|
| Data folder | `~/plexus/data` | A git repository: jobs, cards, briefs, run reports, outbox actions, the journal. `plexus init --data <dir>` or `PLEXUS_DATA` chooses another. |
| Config folder | `~/Library/Application Support/plexus` (macOS), `%APPDATA%\plexus` (Windows), `~/.config/plexus` (Linux) | A git repository: `plexus.yaml`, `config/settings.yaml`, `config/profile.md`, `custom/` (your skills, roles, fragments, job types), `location.json` (points at the data folder). `PLEXUS_CONFIG_DIR` chooses another. |
| Session folders | Beside the data folder: `Plexus` or `orchestrator` (see below), `workers`, `workers-yolo`, `job-orchestrators`, `quick` | Plain folders (not git repositories) where Plexus starts agent sessions that were given no place of their own. Plexus creates them. |
| Login item | macOS: launchd agent `plexus.server`; Windows: a Startup shortcut; Linux: a systemd user unit `plexus.service` | Runs `plexus start --foreground` at login. |
| Tray app | Optional; see the [operations guide](operations-guide.md) | A menu bar icon that shows status and needs-you items. |

With the default `~/plexus/data`, everything is under one parent folder: the session folders land next to it (`~/plexus/Plexus`, `~/plexus/workers`, `~/plexus/job-orchestrators`). The orchestrator's folder is called `Plexus` so that Orca lists it as a project of that name. In a parent with any other name it is `orchestrator`. An install in `~/plexus-data`, the default until December 2026, stays there. The operations guide shows a full layout including a source checkout.

## The dashboard

`plexus open` opens it. The header has three screens, and Settings behind the gear:

- **Board**: what waits for you at the top, then your jobs, with the header controls described below.
- **Inbox**: raw items brought in by integrations, waiting for you or the orchestrator.
- **Outbox history** (`#/outbox`, linked from the board's For your attention bar, or `g o`): actions agents submitted, waiting for your approval, sent and closed. A draft an agent has not submitted is not listed; the server discards it when the drafting session ends, or after `outbox.draft_ttl_hours` (24 by default) once the session is no longer live, and it then appears under Closed. An action opens on the approval screen, with its text shown as wrapped Markdown; for a Jira action the text is the comment or description as Jira will show it, under the action, the linked issue and the fields it changes. **Details** shows the unrendered stored content.
- **Sessions**: the orchestrator at the top, then the agents in groups: **Needs you** (one asked you something, stopped without a report, or has not read its messages), **Working** (workers sit under the job orchestrator that started them), **Open questions** and **Finished**. Each row says what the agent is doing and opens its session in your host. Click a row for its brief, model and folder, and to end the session; click a group to fold it.
- **Settings**: send policy and agent host, plugins and credentials, appearance and board, config files and proposals, storage, backup and doctor.

Header controls: **Refresh** (reloads the board and also runs every enabled integration's poll, showing "Polling…" until they finish, then a message for any poll that failed), **Chat** (talk to the orchestrator), a switch for light, dark or following the system (see [Themes](#themes)), and on the Board the **filters**: a button (or `/`) that opens a small panel to show only some cards, by text, project, label, type, needing you, or waiting for an answer. The button is filled while a filter is on; **Show everything** clears them.

### The board

The first row, **For your attention**, is always there. Its **Outbox** section has a tile for each action waiting for your approval and each failed send; under it, a footer counts the actions being sent, and links to the Outbox history. Its **Needs you** section has a tile for each permission prompt, question, config proposal, overdue mailbox, failed plugin, and backup or storage warning. Reply, Dismiss… and Deny… are on the tile; a question or permission also opens a popup with the full text. While anything waits, the whole bar is highlighted (red when something failed), also when you have collapsed the row, so you see it at a glance. It opens by itself when a new item arrives and collapses when the last one is gone. The `⚑` flag in the header and the `n` key jump to it.

The board is drawn as **rows**, and each row holds **sections**:

| Row | Sections | A job is here when |
|---|---|---|
| For your attention | Outbox, Needs you | not jobs: see below |
| Incoming | FYI, Alerts, Reviews | status `todo` and type `fyi`, `alert` or `review` |
| In progress | Tickets, Tasks | status `active`, type `ticket` (Tickets) or any other (Tasks) |
| To do | To do, Pending | `todo` (To do) or `waiting` (Pending) |

A job goes in the first section that matches it, so it is never shown twice. A job no section matches shows under **Other** in the last row, so nothing is hidden. Click anywhere on a row's bar to close or open the row (on a project's row, its title opens the project instead). A closed row still shows its sections with their counts, and you can drop cards on them. The choice is remembered in your browser (the For your attention row is the exception, below). To change the layout, set `board.rows` in `config/settings.yaml` (the Settings > Board tab still edits the older `board.columns` list, which rows do not use).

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
- **Workers**: short-lived sessions that do one run from a written brief and finish with a report. A run that changes no code (a review, an investigation) starts in the `workers` folder; code work starts in a git worktree of the repository.

### Starting and replacing the orchestrator

While no session holds the orchestrator role, the Chat panel and the Sessions screen show **Start orchestrator**. It starts one session through your host and runtime, in the orchestrator's folder (created if missing), on the runtime's `orchestrator` model tier, and the session joins the role by itself. In a terminal: `plexus session start-orchestrator` (it prints a dashboard link, because starting the orchestrator needs you, not an agent). Calling it again while one is starting or live returns that session.

Plexus asks your host once a minute which sessions it still has. One the host no longer has is marked `lost`: it gets no messages, and it is ended after a day (`sessions.lost_after`). An idle chat is not lost, even though Orca stops its process after about half an hour: the next message starts it again. A session marked lost by mistake is live again as soon as it calls Plexus.

Drag the Chat panel's left border to change its width (or focus the border and use the arrow keys); double-click it to reset. The width is kept in this browser.

When the orchestrator's context is full, use **New orchestrator session** in the Chat panel (or `plexus session start-orchestrator --replace`). The current orchestrator is asked to write its hand-over (`STATE.md`), a new session starts and takes the role over, and the old one is marked `superseded` but keeps running until you close it in your host. By hand: start any session in the orchestrator folder and type "take over" (or `/takeover`). It registers and takes the role in one step (`plexus session register --role orchestrator --takeover`), reads the hand-over and replies with what is running and what waits on you. To replace a job's orchestrator, type "take over <job>" in a new session in the job orchestrators folder.

Models come from the runtime plugin's settings: Settings > Plugins > `runtime-claude-code` > `models` maps the tiers `cheap`, `default`, `deep` and `orchestrator` to model names (`orchestrator` falls back to `default`).

### Starting work by hand

Agents act through the same commands. You can start them yourself:

```sh
plexus run create node22 --brief-file brief.md
plexus session start --role worker --job node22 --run 1
plexus session list
```

Leave out `--placement` for work that changes no code. For code, give `new_worktree` (Plexus asks the host for a fresh worktree) or an existing `worktree` of the repository. Plexus refuses a placement inside another Plexus's data folder or inside an orchestrator's folder.

How a session you start opens is up to the host, which describes its own choices. Set them in Settings > Agent host, for every project or one, or for one start under "In <host>" in the start dialog. On Orca you choose a chat or a terminal, a tab in its workspace or its own window, and whether it comes to the front. On the command line: `plexus host set-options --options '{"surface":"terminal"}'`. Workers an orchestrator starts are not affected. On Windows your browser asks the first time whether it may open Orca; allow it, and tick the box to always allow it, or Orca stays behind your browser.

With the Orca host, Orca must be running and its `orca` command on your PATH (`plugins.host-orca.orca_bin` and `worktree_root` are in Settings > Plugins). With the Claude Code host, Claude Code must be installed, logged in once with `/login`, and its background service running.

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

An outlet can also send some actions without asking, by rule. An action that a rule names is no longer `direct` by default. Each rule in `send_policy.<outlet>.auto_when` in `plexus.yaml` names an action and, optionally, target globs, job globs and an `until` time; an action that matches one is sent at submit and shown as "Sent without approval (auto: <rule>)". For example, to push without asking to `iter/` branches of your own repositories:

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
```

`*` stops at `/`; `**` does not. `require` limits a rule to branches the job owns: `plexus_worktree` holds when Plexus created the push's worktree for the action's job (a worktree made by hand does not count), and `pushed_by_job` when the same job has already pushed the branch (the PR's `head`) through the outbox or, for an action other than a push, when the branch is that of a worktree Plexus made for the job in that repository. An action with no job, or a target without those fields, fails the condition and waits for you. Only your credential can change `plexus.yaml`. The exact shape is in `packages/plexus/src/core/schemas/defs/data/plexus-yaml.schema.json`.

## Inbox, cards and triage

Integrations (GitHub, Jira, Slack) poll on a schedule (every 15 minutes by default) and put what they find in the **inbox** as **raw items**: a machine title, the source's own markup (Slack `:emoji:` and `<@U123>` codes, bare links) and a link. A raw item is not yet your work. On the board it sits in the **To triage** strip. A **card** is a job: a readable title, a Summary, a type and a status. Triage turns a raw item into a card, or removes it.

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

Commit the file in the config folder and run `plexus restart` (instruction text is read when the server starts). Check it with `plexus role orchestrator`, which prints the text the orchestrator receives. Agents can also propose a fragment, or any other change to your configuration, including `plexus.yaml` and deleting files: they edit a copy, and nothing changes until you approve the proposal in Settings > Proposals. Changes to `plexus.yaml` always need your approval. Which job types exist: `plexus job-type list`.

A fragment can be narrowed with `job_types: [review, ticket]` (the job's type) and `modes: [interactive]` (the run's mode: `standard`, `interactive` or `yolo`). It then loads only for a session whose job and run match; a session with no job or no run does not match a condition that needs one. Conditions combine with `roles` by AND.

### Replace a built-in skill or role

A fragment adds instructions. To change built-in ones, put your own whole file in the config folder: `custom/skills/<name>/SKILL.md` for a skill, or `custom/roles/<role>.md` for a role (`orchestrator`, `job_orchestrator`, `worker` or `poll`). Start from the built-in text, which `plexus custom list <name>` returns, or ask an agent to propose the change. A changed role needs a restart.

The Approval section of the `send` skill must stay exactly as it is, and the Rules cannot be replaced. A file that breaks this is refused when saved; if it is already in the folder, Plexus uses the built-in version and `plexus doctor` says why.

Your file does not receive later built-in changes. When the built-in version changes, `plexus doctor` warns, and Settings > Config files shows a notice on the file with the new built-in text. Update your file, or press **Keep mine**.

## Settings

The dashboard's Settings screen (the gear) groups its tabs by subject: Agents (Send policy, Agent host), Connections (Plugins and packages, Credentials), Dashboard (Appearance, Board), Configuration (Config files, Config proposals) and Upkeep (Storage, Backup, Doctor). Send policy and Credentials leave out integrations that are turned off; **Show** under the send policy lists them. **Config files** opens every file in your config folder that Plexus reads, including `plexus.yaml`: saving checks the text, tells you what the change does (anything that lets agents do more without asking you is marked "Less safe") and says whether a restart is needed. Settings for one computer (`config/local.yaml`) and secrets are not shown there. The same values are readable from a terminal:

```sh
plexus config show <key>
plexus secret list
plexus host status
plexus plugin list
```

**Plugins.** Each installed plugin has a row with its state (ready, or failed with the reason, or disabled) and Enable, Disable and Restart buttons. **Settings** on a row opens a form built from the plugin's own settings schema: text, numbers, switches, choices, lists and key/value maps, with the schema's help text, defaults and required marks; anything the form cannot draw is a small YAML box. Save writes the values (`plugins.<id>.*` in your settings file) and shows a problem next to the field it belongs to; Restart applies them. A plugin's **secrets** (tokens) are rows marked set or missing with Set, Replace and Remove; the value is never shown again. A plugin that supports browser sign-in (Slack) also has **Sign in** and **Sign out**.

Commands that change settings, secrets or plugins (`plexus config set`, `plexus secret set`, `plexus package add`) need you, not an agent. Run in the terminal, they print a link:

```text
Run this in the dashboard: http://127.0.0.1:7420/#/cmd/backup.create?dir=%2FVolumes%2FBackup
```

Open it and click Run. The link holds no password.

### Themes

The switch at the top of the page shows the dashboard light, dark or as your system does, for that browser. **Settings > Appearance** picks which theme is used as light (Light or Fern) and which as dark (Dark, Blueprint or Aubergine), for every browser.

**Edit your own themes** there opens `custom/themes.yaml` in your config folder:

```yaml
ocean:
  name: Ocean
  parent: dark
  colours:
    background: "#06202b"
    accent: "#4fd1c5"
```

- `parent` is one of the built-in themes: `light`, `dark`, `blueprint`, `aubergine` or `fern`. Your theme takes every colour it does not name from it, and is light or dark as it is.
- The colours are `background`, `surface`, `panel`, `card`, `text`, `muted`, `line`, `control`, `accent`, `accent-text`, `ok`, `warning`, `danger`, `info`, `focus`, `attention`, `attention-text`, `error` and `error-text`. Keep the quotes: without them YAML reads `#` as a comment.
- If you change `accent`, `attention` or `error` alone, the text on it changes when it would be hard to read.
- A mistake or a text that is hard to read is listed when you save and under Appearance. The rest of the theme still works.

A saved theme is in use at once, in every open page. If you edit the file outside Plexus, reload the page.

## Slack

`integration-slack` brings messages from channels you name, and messages that mention you, into the inbox. Turn it on in Settings > Plugins (Enable), or by listing it under `plugins:` in `plexus.yaml`; enabling it polls at once. There are two ways to give it access; use one.

**Sign in from the dashboard.** This needs a Slack app (yours, or one your workspace admin approved) that allows PKCE and a loopback redirect, `http://127.0.0.1:<port>/` with a port Plexus picks at random for each sign-in. Then:

1. Settings > Plugins > `integration-slack` > Settings: set `oauth_client_id` to the app's client id and save. If the app has a client secret, store it with `plexus secret set slack_client_secret` (a link opens the dashboard). `oauth_scopes` is optional; the default asks for read access only (`channels:history groups:history im:history mpim:history channels:read groups:read im:read mpim:read users:read`).
2. Click **Sign in**. Your browser opens the Slack sign-in page (your company's single sign-on happens there; Plexus never sees it). If it does not open, use the link shown. When you approve, the page says you can close the tab and the status line shows "Signed in as <your member id>".
3. Plexus keeps the access token and the refresh token in the OS secret store and renews the access token before it expires (about every 12 hours); the plugin restarts when it does. **Sign out** deletes both.

`member_id` is optional: left out, it is the account you signed in as. Add channel ids under `channels` to bring in every message of those channels. Without a token that can search, mentions of you are found by reading those channels plus your direct and group conversations (at most 100), so a mention in some other channel is not seen.

**Or paste a token.** Store a Slack user token with `plexus secret set slack_token`; it is used as it is and Plexus never refreshes it. A token that was set by hand wins over a sign-in: setting it ends a sign-in made earlier. With `search:read` the plugin finds mentions by search across the workspace.

**Reading history when you enable it.** The first poll normally starts at "now" and brings in no history. To read the last few hours once, set `backfill_hours` (0 to 168, default 0) before you enable the plugin; the first poll then returns the messages (and mentions) since that long ago. It is deliberate every time: the setting goes back to 0 after that first poll, and disabling the plugin clears its poll position and sets it to 0, so a later enable starts at "now" again. Items are never duplicated. To poll right away instead of waiting for the schedule, run `plexus schedule run poll:integration-slack`.

**What the poll reads.** Slack's own search is used when the token has `search:read`. Without it, the plugin reads the channels you listed, plus your direct and group conversations: the first poll only lists them and reads nothing, then conversations that moved in the last three days are read on every poll and the full list is re-read about hourly, so a mention in a conversation that was quiet can arrive up to an hour late. Reads are paced for Slack's rate limits; a poll that runs out of time continues on the next one. A failed poll shows its reason on the board's Incoming bar. The plugin only reads: it posts nothing to Slack.

## GitHub

`integration-github` brings pull requests and issues into the inbox, tells you what changed on them, and sends the actions you approve. Store a token with `plexus secret set github_token`, then list the plugin under `plugins:` in `plexus.yaml`. Options (`me` or `accounts` is required, not both):

| Option           | Meaning                                                                                                                                                                                                                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `me`             | Your GitHub login.                                                                                                                                                                                                                                                                           |
| `accounts`       | Up to three GitHub accounts, each `{me, owners, token_secret}`, used instead of `me` when repositories need different tokens (see below).                                                                                                                                                    |
| `repos`          | Limit searches to these `owner/name` repositories. Unset: every repository the token can see.                                                                                                                                                                                                |
| `issue_repos`    | Repositories (`owner/name`) whose open issues all come to the inbox, whoever has them. `repos` and `watch` do not limit it. Unset: only issues assigned to you.                                                                                                                              |
| `watch`          | Searches to run, any of `own_prs` (your pull requests, with events), `review_requested` (open PRs waiting for your review), `assigned` (open items assigned to you). Default: all three.                                                                                                     |
| `ignore_authors` | Logins to ignore, exact or with `*`, case-insensitive: `dependabot[bot]`, `renovate*`, `*[bot]`. Applies to the author of a found pull request or issue, and to who commented or reviewed (so bot comments raise no `commented` or `reviewed` event). Refs you track on a job always report. |
| `own_pr_events`  | Events reported on your own pull requests, any of `commented`, `reviewed`, `checks_failed`, `merged`, `closed`, `opened`, `review_requested`. Unset: all. The item still updates.                                                                                                            |

Your own comments and reviews never raise an event. To hear only about your own pull requests (a comment, failed checks, merged or closed) and ignore bots:

```yaml
plugins:
  integration-github:
    me: your-login
    watch: [own_prs]
    ignore_authors: ["*[bot]"]
    own_pr_events: [commented, reviewed, checks_failed, merged, closed]
```

**Several accounts.** When some repositories need a different login and token (for example a work account that can only see its organisation), list `accounts` instead of `me`. Each account has `me` (its login), `owners` (repository owners it is for, exact or with `*`, case-insensitive) and `token_secret` (`github_token`, `github_token_2` or `github_token_3`). A repository uses the first account whose `owners` match its owner; a repository no account matches uses the first account. Refs, actions and pushes use that account's token, and its `me` decides what is yours. The poll runs its searches once per account; with `repos` set, each account searches only the repositories it covers. If one account's searches fail, the others still report and the error goes to the plugin log. Set each token with `plexus secret set <name>` or on the dashboard settings page; at start the plugin checks that each token belongs to its account's `me`.

```yaml
plugins:
  integration-github:
    accounts:
      - { me: your-work-login, owners: [example-org], token_secret: github_token_2 }
      - { me: your-login, owners: ["*"], token_secret: github_token }
```

A search that is switched off reports nothing, and the inbox keeps what it brought in earlier until you dismiss it. An item from a search that stays on leaves the inbox by itself when it stops matching, for example when its author is now ignored.

**GitHub Issues as a tracker.** List the repositories to follow in `issue_repos`. An issue leaves the inbox when it is closed. This suits repositories with fewer than 1,000 open issues: GitHub's search returns no more than that, and beyond it closed issues stay in the inbox until you dismiss them. A job's issue shows its state, who has it, and whether it is blocked (it has a label with the word "blocked"). A project can follow issues too: set its `watch` to `{"system": "github"}` for the sub-issues of its primary issue, at every level, or add a `query` in GitHub's search syntax, such as `repo:example-org/app label:bug is:open`. Agents can draft four actions on issues, and each asks you first unless your send policy says otherwise:

| Action         | Target                      | Content                                                                             |
| -------------- | --------------------------- | ----------------------------------------------------------------------------------- |
| `issue.create` | `{repo}`                    | `{title, body, labels, assignees}`; only `title` is required                        |
| `issue.edit`   | `{repo, number}`            | Any of those four; `labels` and `assignees` replace the ones the issue has          |
| `issue.close`  | `{repo, number, reason}`    | Empty; `reason` is `completed` (the default) or `not_planned`                       |
| `issue.reopen` | `{repo, number}`            | Empty                                                                               |

A label must already exist in the repository. The token needs Issues: read and write.

The other actions an agent can draft are `pr.create`, `comment`, `review`, `push`, `pr.merge` and `ci.rerun`. `pr.merge` (target `{repo, number, base, head_sha}`; the integration adds `head`, the pull request's branch, so `require: [pushed_by_job]` can match; with `method` `squash`, `merge` or `rebase`, default `squash`, and `delete_branch`, default `false`) is refused at submit and again at approval unless the pull request is open and not a draft, merges into `base`, still has head `head_sha`, has every check passed and has merge state clean on GitHub. Agents cannot merge any other way: `gh pr merge` and the GitHub MCP merge tool are denied. A rule such as `{name: merge-green, action: pr.merge, target: {repo: ["example-org/*"], base: [main]}}` under `send_policy.github.auto_when` lets those merges go without asking.

`ci.rerun` (target `{repo, run_id, branch}`, content a one-line reason) reruns the failed jobs of a GitHub Actions workflow run, so that an agent can retry a flaky job. It is refused unless the run exists, is on `branch`, has finished and did not succeed. It needs the token permission Actions: read and write; a token without it makes the rerun fail with `unauthorized`. A rule such as `{name: rerun-own-branch, action: ci.rerun, target: {repo: ["example-org/*"]}, require: [pushed_by_job]}` lets an agent rerun CI on branches its job pushed.

## Jira

`integration-jira` is for a Jira-like tracker: it resolves issue refs (so a ticket's title links to its issue), polls for issues assigned to you and for changes to issues tracked by open jobs (assigned, status changed, commented by someone else), and sends five outbox actions once you approve them: `comment.add`, `issue.transition`, `issue.edit`, `issue.create` and `issue.link`. Comments and descriptions are Markdown or an ADF document, given as an object or as a JSON string (a string that parses as `{"type": "doc", ...}` is sent as the document, not as text); on Jira Cloud Markdown is converted to ADF, so `- [ ]` checklists stay checklists. `issue.create` and `issue.edit` take a summary, description, labels, an assignee account id and custom fields by id (for example `{"customfield_14038": {"id": "10123"}}`). It is off by default. With `auth: basic` (the default, Jira Cloud) it sends `me`, which must be your email address, and the secret `tracker_token`, your API token, as Basic authentication; a `tracker_token` already in the form `<email>:<api token>` is used unchanged. With `auth: bearer` (Jira Data Center) it sends `tracker_token`, a personal access token, as a Bearer token. Its settings are `base_url`, `me`, `auth`, `projects` and `assigned_query`. Treat it as a starting point for your own tracker plugin (see the [plugin author guide](plugin-author-guide.md)).

## Confluence

`integration-confluence` publishes Confluence Cloud pages once you approve them: `page.create` (target `{space, parent?}`: a space key and, optionally, the id of the parent page) and `page.update` (target `{id}`: the page id). The content of both is `{title, body, labels?}`, with the body in Markdown. Plexus converts the body to Confluence's own format, keeping headings, bold and italic, lists, checklists, links, code and tables; images and attachments are not supported. Labels are added to the page; an update never removes one. `page.update` replaces the page's title and body: it is refused if someone has changed the page since the draft, and writes the next version. `page.create` is refused when the space already has a page with that title.

The approval card names the space, the parent page (linked), the title and, for an update, the page's current title and version, and shows the page text as Markdown. Tables, panels and other Confluence features may not look exactly as they will on the page; you can edit or delete a page in Confluence afterwards.

It is off by default. It uses the same API token as `integration-jira`, the secret `tracker_token` (set it with `plexus secret set tracker_token` if Jira does not already have it). Its own settings are `base_url`, your Atlassian site without `/wiki`, and `me`, your Atlassian email. To turn it on, add it to `plugins:` in `plexus.yaml` and set the two settings in `config/settings.yaml`:

```yaml
# config/settings.yaml
plugins:
  integration-confluence:
    base_url: https://example.atlassian.net
    me: you@example.com
```

## Useful flags

- `--json` prints the full result as one line of JSON.
- `--quiet` prints nothing on success.
- `--data <dir>` uses another data folder.
- `plexus help` lists every command; `plexus job move --help` (any command) describes one.

## When something is wrong

Start with `plexus doctor`. Each finding names a fix; if the server is not running it says so (`plexus start`). Then the things that went wrong most often:

| Symptom | Cause and fix |
|---|---|
| Nothing happens after a restart, or the dashboard is unreachable | The server is not running. `plexus start`; with the login item, `launchctl kickstart -k gui/$(id -u)/plexus.server` (macOS) restarts it. The log is `.plexus/logs/server-<date>.log` in the data folder (the tray's Open log opens it). |
| `plexus` says the versions differ | An update is installed but the old server still runs. `plexus restart`. |
| Items sit in To triage | No orchestrator is running. Open Chat > **Start orchestrator**, then ask it to triage. |
| An integration shows no new items | Press **Refresh** (it polls every enabled integration) or run `plexus schedule run poll:<plugin-id>`. A failed poll shows its reason in the strip under the title and in `plexus schedule list` (`last_error`). Re-enabling a plugin polls at once. |
| A plugin is `failed` with `missing_secret` | The token is not set: Settings > Plugins > the plugin > Set (or Sign in), then Restart. |
| A worker cannot write its report ("forbidden") or has no session token | The worker did not register. On the Orca host a worker must run `plexus session register --role worker` first; `plexus role worker` should include a "Host: Orca" section saying so. If it does not, check `plexus host status` and restart the server, then start the worker again. |
| `session start` is refused for the placement | A placement in another Plexus's data folder or in an orchestrator's folder is refused on purpose. Omit `--placement` or give a worktree. |
| Two sessions look like the orchestrator | The old one shows `superseded` after a takeover; it keeps running until you close it in your host. |
| Mail seems ignored | `plexus doctor` lists overdue mail. The orchestrator may be busy; it is re-noticed every 15 minutes while live. Ask it in Chat, or check Sessions for a lost session. |
| Claude Code sessions will not start | Open `claude` once and `/login`; check `plexus host status`. |

A stray session or folder from an old setup is harmless; Plexus never deletes your folders.
