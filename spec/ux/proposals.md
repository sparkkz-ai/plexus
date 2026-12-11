# Config proposals

The config folder (`plexus.yaml`, `config/`, `custom/`) is outside the data folder, in its own git repository. Agents read it and never write it. An agent changes configuration with `config.propose`: it writes the proposed files into its own workspace, in a folder that mirrors the config layout, and the server validates them and records the proposal (data specification, documents section 13). This file specifies how the dashboard and the tray show a proposal and how the user approves or rejects it.

A proposal has the state `proposed`, `applied` or `rejected`, and the tier `protected` or `custom` (API `Proposal`):

| Tier | Files | Who decides |
|---|---|---|
| `protected` | Any file is `plexus.yaml` (send policy and approval modes, reviewers, plugins, packages, `proposals.custom`, retention) or `custom/ui/tokens.css` | The user, with `config.applyProposal` or `config.rejectProposal`. No setting changes this. |
| `custom` | Only `config/settings.yaml`, `config/profile.md`, skills, role fragments, overlays and job types | With `proposals.custom: ask` (default), the user. With `auto`, the server applies and commits at once (`decision {by: policy, via: auto}`); the user reviews the commit afterwards. |

A proposal that would change a protected Rules section is refused at `config.propose` and never appears here.

## 1. List

Route `#/settings/proposals` (Settings tab "Config proposals"). Data: `config.listProposals {state}`.

```
┌ Config proposals              Custom proposals: [ask ▾]   ← proposals.custom ┐
│ [Proposed 1] [Applied] [Rejected]                                            │
├──────────────────────────────────────────────────────────────────────────────┤
│ release-notes-skill   Add a release-notes skill        CUSTOM  1 file         │
│   job node22 · run 3 · proposed by session 01JQ8M · 4 min ago      [Review]  │
│ review-tone           Change the review tone fragment  AUTO    1 file applied │
│   job parser-flake · applied by policy · commit 4f2a9c1            [View]    │
└──────────────────────────────────────────────────────────────────────────────┘
```

| Field | Source (`Proposal`) |
|---|---|
| Name, reason | `name`, `reason` |
| Tier badge | `tier`: `PROTECTED` or `CUSTOM`, with a text label; `AUTO` instead when `decision.via` is `auto` |
| Files | Number of `files` |
| Job, run, session | `job`, `run` (omitted when null), `proposed_by.session` (linked to the Sessions view) |
| Age | `created` |
| Decision | `decision.by` (`user` or `policy`), `decision.at`, `commit` for applied proposals |

Tabs: Proposed (`state: [proposed]`, oldest first), Applied and Rejected (newest first). Empty Proposed tab: "No config proposals waiting. Agents propose changes to your configuration here."

**The `proposals.custom` control.** The select next to the title shows the current value (`config.show {key: proposals.custom}`) and sets it with `config.set {key: proposals.custom, value}`, a user command. Choosing `auto` opens a confirm: "Agents will add or change skills, role fragments, overlays, job types and ordinary settings without asking you. Send policy, plugins, packages, retention and dashboard colours always need your approval. Each change is a commit in the config folder that you can review and revert." While the value is `auto`, the tab shows a notice with the same text in `--px-warn`.

## 2. Proposal view

Route `#/proposal/<id>`. It opens as a popup over the screen it was opened from (the proposals list, the Board, a card popup), like the approval view of `inbox-outbox.md` §3: the `×`, Esc and a click outside close it and return to that screen. A link opened directly shows the popup over the Board. A decision that succeeds (Apply, Reject) closes the popup. In the tray's window mode (`?window=1`, `tray.md` §5) the view is the page itself, not a popup. Data: `config.listProposals {id}` (the `Proposal` with its diffs). The tray's proposal window shows the same parts (`tray.md` §5).

```
┌ Add a release-notes skill                                                   [×] ┐
│ release-notes-skill · proposed · PROTECTED · job node22 · run 3 · session 01JQ8M│
│ Always needs your approval: this proposal changes plexus.yaml.                  │
│  • Main configuration (plexus.yaml): changed                                    │
│  • Skill release-notes: new file                                                │
│ [Rendered] [Changes]                                                            │
├ plexus.yaml ─────────────────────────────────── modify · protected ─────────────┤
│ Send policy, plugins, packages, approval or retention settings.                 │
│ Open current file ↗   Open proposed file ↗                                      │
│ Only the changed parts, with three lines around each. Open the proposed file …  │
│ send_policy:                                                                    │
│   github:                                                                       │
│     mode: auto                                                                  │
├ custom/skills/release-notes/SKILL.md ──────────────────────── add ──────────────┤
│ Open proposed file ↗                                                            │
│ name: release-notes                                                             │
│ description: Draft release notes from merged pull requests.                     │
│ Release notes                                                                   │
│ Draft the notes from the pull requests merged since the last tag. …             │
├─────────────────────────────────────────────────────────────────────────────────┤
│ SHA-256 9d2f6a…6a49  covers every proposed file                                 │
│ [Apply]   [Reject…]                                                              │
├ History ────────────────────────────────────────────────────────────────────────┤
│ 11:02 proposed by session 01JQ8M                                                │
└─────────────────────────────────────────────────────────────────────────────────┘
```

| Part | Data | Rule |
|---|---|---|
| Header | `reason`, `name`, `state`, `tier`, `job`, `run`, `proposed_by` | The reason is the title. The tier line reads: protected "Always needs your approval"; custom with `proposals.custom: ask` "Needs your approval"; applied by policy "Applied by policy: custom proposals are set to auto" |
| Files changed | Each `files[]`: `path`, `change`, and for a fragment the `roles` of its proposed front matter | A list under the header, one line per file in file block order, in plain words: what the file is ("Main configuration (plexus.yaml)", "Settings", "Your profile", "Dashboard colours", "Skill <name>", "Role fragment <name>", "Overlay of <kind> <name>", "Job type <name>", else the path), ", for role(s) <roles>" for a fragment whose front matter names them, then ": new file" or ": changed" |
| Tabs | — | Rendered (the default) and Changes switch every file block between the proposed text and the diff. Not in the `config.applyProposal` command preview, which shows the diff |
| File block | Each `files[]`: `path`, `change` (`add` or `modify`), `diff` | Files in the order the server returns them; `plexus.yaml` and `custom/ui/tokens.css` first, marked `protected`. A block's heading repeats `change` as text. |
| Rendered | The new side of `diff` (context and added lines) | A Markdown file (`.md`) as Markdown, with the renderer of `inbox-outbox.md` §3.3, its front matter first as monospace text; any other file as monospace text. Lines wrap. A new file's diff is the whole file. For a changed file the diff holds only the changed lines and three around each: each hunk shows as one part, parts are separated by "…", and the line "Only the changed parts, with three lines around each. Open the proposed file to read it whole." comes first |
| Diff (Changes) | `diff`, a unified diff against the config file now | Monospace, line numbers, `+` and `-` markers as text as well as colour (`--px-ok`, `--px-danger`). Long lines wrap inside the block, so nothing scrolls sideways; the path in the block heading wraps too. A new file is all additions. The diff is text, never rendered as Markdown or HTML. |
| Protected note | Fixed text per file | `plexus.yaml`: "Send policy, plugins, packages, approval or retention settings."; `custom/ui/tokens.css`: "Dashboard colours used in this page." |
| Links | `file.open {path, folder: config}` for a file that exists; `file.open {path}` for the proposed file in `jobs/<job>/runs/<run>/work/proposals/<name>/`, or `jobs/<job>/notes/proposals/<name>/` when `run` is null | The links open the files in the user's editor. The proposed files are in the agent workspace; the server recorded their hashes, so an edit to one makes Apply fail with `conflict`. |
| Hash | `sha256` | Shown as the first 6 and last 4 characters; full value in `title` and a Copy button. It covers each proposed file's hash and the hash of the file it replaces. The page cannot recompute it; it sends the value it fetched. |
| Decision | `decision {by, via, at, note}`, `commit` | Shown for `applied` and `rejected` |
| History | `event.list {type: "proposal.state"}` events whose `data.proposal_id` is this proposal | `at`, `from → to`; oldest first |

### 2.1 Actions

| State | Buttons (command) |
|---|---|
| `proposed` | Apply (`config.applyProposal {id, confirm: sha256}`), Reject… (`config.rejectProposal {id, note}`) |
| `applied` | none; the view shows `commit` and, for `decision.by: policy`, "Applied automatically. To review it, run `git show <commit>` in the config folder. To undo it, run `git revert <commit>`." with Copy for each command |
| `rejected` | none; the view shows the note |

- Apply is a single click for a `custom` proposal. For a `protected` proposal it opens a confirm that lists each protected file with its fixed text from the table above.
- Reject opens a confirm with a required note ("Tell the proposing session why"). The note goes to the proposing session as a notice.
- Apply and Reject are not bound to any key. Neither is available to contributions (`contributions.md` §3.3).
- `conflict` on Apply:
  - `details.current` set (the proposal changed since the page fetched it): the view reloads and shows "The proposal changed after you opened it. Review it again."
  - `details.paths` set (a proposed file or a config file changed since the proposal was made): "These files changed since the proposal: <paths>. The agent must propose again." Reject stays available, and the note tells the agent why.
- After Apply succeeds the popup closes; the proposal then appears in the Applied tab with its commit id. In the tray window the window closes. Changes to plugins or packages take effect as the matching user commands would; the page refetches `plugin.list` through the live feed.

### 2.2 States

| State | Shown |
|---|---|
| Loading | Skeleton blocks for the header and two files |
| Not found | "Not found", with a link to the list |
| Offline | Apply and Reject disabled |

## 3. Needs-you and notifications

An item of kind `proposal` (`README.md` §3.1) appears while the proposal is `proposed` and clears when it is applied or rejected. It opens `#/proposal/<id>`. A proposal applied by policy creates no item; it appears in the Applied tab. The tray notifies for `proposal` items (`tray.md` §7).

## 4. Worked example

1. A worker writes `jobs/node22/runs/3/work/proposals/release-notes-skill/custom/skills/release-notes/SKILL.md` with its file tools and calls `config.propose {name: "release-notes-skill", reason: "Add a release-notes skill"}`. The server validates the file and records the proposal with tier `custom`; `proposals.custom` is `ask`, so it waits.
2. The header flag counts 1 (`proposal`); the tray notifies. The user opens the proposal, reads the diff (a new file), and clicks Apply. The page calls `config.applyProposal {id, confirm: <sha256>}`. The server writes `custom/skills/release-notes/SKILL.md` into the config folder, commits it, and sends the worker a notice.
3. The user later sets `proposals.custom` to `auto`. A worker proposes a change to `custom/fragments/review-tone.md`. The server applies and commits it at once; the Applied tab shows it with AUTO and the commit id.
4. A worker proposes a change to `plexus.yaml` that sets an outlet to `auto`. The proposal's tier is `protected`, so it waits even though `proposals.custom` is `auto`. The user reads the diff, rejects it with the note "Keep github on ask", and the worker receives the note.

## 5. Acceptance scenarios

UX-proposals-01. Given proposals in each state, then the Proposed tab lists the `proposed` ones oldest first, with tier badges as text, and the empty tab shows its text.
UX-proposals-02. Given `proposals.custom` set to `auto` in the list's select, then a confirm shows before `config.set`.
UX-proposals-03. Given a proposal with `plexus.yaml` and a skill, then `plexus.yaml` is the first file block, marked protected with its fixed text, and diffs are text with `+` and `-` markers.
UX-proposals-04. Given Apply on a `custom` proposal, then `config.applyProposal` is called with the fetched `sha256`; on a `protected` one, a confirm lists the protected files first.
UX-proposals-05. Given a `conflict` with `details.paths`, then the view names the paths, says the agent must propose again, and Reject stays available.
UX-proposals-06. Given Reject, then a note is required before `config.rejectProposal`.
UX-proposals-07. Given a proposal applied by policy, then it appears only in the Applied tab with AUTO and its commit, and the view offers the `git show` and `git revert` commands to copy.
UX-proposals-08. Given offline, then Apply and Reject are disabled; no key applies or rejects.
UX-proposals-09. Given a contributed renderer for an `action:*` kind, then the proposal view is still drawn by the core.
UX-proposals-10. Given a proposal link on the proposals list, then the view opens as a popup over the list with the reason as the popup title, and closing it returns to `#/settings/proposals`.
UX-proposals-11. Given a direct link `#/proposal/<id>`, then the popup shows over the Board; given Reject confirmed, then the popup closes and the hash is `#/board`.
UX-proposals-12. Given a proposal that adds a fragment with roles, a heading, a list, a link and a line longer than the window, and changes `plexus.yaml`, in a 640 px wide window, then the reason is the title, the files-changed list names each file in plain words with the fragment's roles, Rendered (selected) shows the fragment as Markdown with its front matter as text and the `plexus.yaml` part with its "Only the changed parts" line, and Changes shows the diff with the long line wrapped and no sideways scroll.
