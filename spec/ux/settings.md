# Settings, sign-in and first-run setup

## 1. Settings

Route `#/settings/<tab>`. A tab list on the left (a select on phones). Every change needs the user credential, which the page always has. Settings live in the config folder; agents cannot write it and can only propose changes (`proposals.md`).

| Tab | Route | Contents |
|---|---|---|
| Send policy | `policy` | §1.1 |
| Plugins and packages | `plugins` | §1.2 |
| Credentials | `credentials` | §1.3 |
| Storage | `storage` | §1.4 |
| Backup | `backup` | §1.5 |
| Doctor | `doctor` | §2 |
| Board | `board` | Work columns: a YAML editor of the `board.columns` value validated against `schemas/board-config.schema.json`, saved with `config.set {key: board.columns, value}`. The tab shows the columns as the board would draw them beside the editor. |
| Config proposals | `proposals` | `proposals.md` §1 |
| Appearance | `appearance` | Theme: System, Light, Dark (per browser) |

### 1.1 Send policy

Data: `policy.show` returns `outlets: [{outlet, mode, actions, reviewer, chat_approval}]` and `reviewers: {<name>: {skill, tier}}`. Each outlet's action list comes from `outbox.catalog {integration}`.

```
┌ Send policy ────────────────────────────────────────────────────────────────┐
│ Outlet github                         Mode [ask ▾]   Reviewer [code-reviewer ▾] │
│   Chat approval [ off ]                                                       │
│   Action        Mode                                                          │
│   pr.create     [inherit (ask) ▾]                                             │
│   comment       [auto ▾]           Sent without approval                      │
│   push          [review ▾]         Approved by code-reviewer                  │
│ Outlet slack                          Mode [ask ▾]   Reviewer [none ▾]        │
│   Chat approval [ on ]  ⚠ an agent's report of your words approves sends      │
├ Reviewers ──────────────────────────────────────────────────────────────────┤
│ code-reviewer   skill review-outward   tier deep                 [Edit]      │
│ [+ Add reviewer]                                                            │
├─────────────────────────────────────────────────────────────────────────────┤
│ Send policy is stored in plexus.yaml in the config folder. Agents cannot    │
│ change it; an agent's proposal to change it needs your approval.            │
└─────────────────────────────────────────────────────────────────────────────┘
```

Rules:

- Mode choices are `ask`, `review`, `auto`; an action row adds `inherit (<outlet mode>)`, which sends `null` for that action.
- Each mode shows the "What it trusts" text of the design's security table under the control when selected.
- `review` needs a reviewer: choosing `review` on an outlet or action with no reviewer set shows "Choose a reviewer" and Save stays disabled.
- Any change that moves an outlet or action from `ask` to `review` or `auto`, or turns chat approval on, opens a confirm that quotes the trust text and names the outlet and action. Changes towards `ask` need no confirm.
- Save calls `policy.set {outlet, mode, actions, reviewer, chat_approval}`. The server writes `plexus.yaml` and commits the config repository. A change applies to actions submitted afterwards, and to submitted actions through the stricter-mode rule (`inbox-outbox.md` §3.2).
- Reviewers: Add and Edit open a form `{name, skill, tier}`; skill suggestions come from the skills in `custom.list`, tier from `cheap`, `default`, `deep`. Saved with `policy.set {reviewers: {<name>: {skill, tier}}}`. Delete sends `{reviewers: {<name>: null}}`. Deleting a reviewer used by an outlet returns `conflict`, and the message names the outlets (`details.outlets`).

### 1.2 Plugins and packages

Data: `plugin.list` → `plugins: [{id, interface, package, version, protocol, state, crashes_10m, last_error}]`; `package.list` → `packages: [{id, version, source, plugins, secrets, installed}]`.

```
┌ Plugins ────────────────────────────────────────────────────────────────────┐
│ host-orca             host         1.0.0  ready     protocol 1              │
│ runtime-claude-code   runtime      1.0.0  ready     protocol 1              │
│ integration-github    integration  1.0.0  disabled  3 crashes in 10 min     │
│   last error: spawn failed                                                  │
│   log: .plexus/logs/plugins/integration-github.log  [Copy]  [Enable]        │
├ Packages ───────────────────────────────────────────────────────────────────┤
│ example-team-pack  1.2.0  npm  plugins 1 · secrets 1             [Remove]   │
│ [Add package…]                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

| Action | Command | Notes |
|---|---|---|
| Enable, Disable, Restart | `plugin.enable {id}`, `plugin.disable {id}`, `plugin.restart {id}` | Enable resets the crash count |
| Add package… | `package.inspect {source}`, then `package.add {source, confirm}` | Two steps, below |
| Remove | `package.remove {id}` | Confirm lists the package's plugins and secrets |

Plugin `state` is `stopped`, `starting`, `ready`, `failed` or `disabled`. A plugin log is under `.plexus/`, which `file.open` refuses; the row shows the path to copy.

Add package flow:

1. The user enters an npm name, a local path or a git URL.
2. `package.inspect` returns `{id, version, requires, plugins: [{id, interface}], secrets, skills, job_types, renderers: [{kind, module}], env_passthrough: [{plugin, names}], agent_policy: [{action, effect, roles}], schedules: [{id, skill, interval, cron, mcp_read}], overlays, plan_sha256}`.
3. The page shows all of it. Above the plugin list: "This package runs code as you. It is not sandboxed." Beside the secrets: "These secrets will be passed to the plugin." Under Renderers, one line per module with its `kind` and `module` path: "These modules run in this page with your session." Under Environment, each plugin's variable names: "These variables from your environment will be passed to the plugin." Under Agent rules, each rule with its effect and roles. Under Scheduled agents, each entry with its skill, timing and the MCP tools it may read: "These run agent sessions on a schedule." Under Overlays, each overlay path: "These change the text of skills or role instructions." Install is enabled only after the preview loads.
4. Install calls `package.add {source, confirm: plan_sha256}`. The server refuses with `conflict` if the package changed since the preview, and the page shows the new plan.
5. On success, missing secrets appear on the Credentials tab and in a toast.

### 1.3 Credentials

Data: `secret.list` → `secrets: [{name, declared_by, present, backend}]`. Values are never returned.

| Action | Command | Notes |
|---|---|---|
| Set | `secret.set {name, value}` | Password field; the value is cleared from the page after the call returns. Plugins that declare the name restart. |
| Remove | `secret.delete {name}` | Confirm names the plugins that use it |

The tab also offers:

| Control | Command | Confirm |
|---|---|---|
| Rotate agent token | `auth.rotate {credential: agent}` | "Sessions you started by hand need a new token (`plexus session register`). Sessions that Plexus started keep theirs." |
| Rotate user token | `auth.rotate {credential: user}` | "This signs out every browser, including this one. The tray app reads the new token from the secret store." |
| Sign out this browser | `auth.signOut` | none |
| Sign out all browsers | `auth.signOut {all: true}` | "Sign out every browser?" |

The tab shows no token and offers no way to copy one.

### 1.4 Storage

Data: `storage.report` → `{areas: {git, attachments, database, logs}, total, threshold, warn}` in bytes; `config.show {key: retention}`.

```
┌ Storage ────────────────────────────────────────────────────────────────────┐
│ Data folder 1.4 GB of 2 GB warning threshold                                │
│ ████████████████████░░░░░░  git 0.3 GB · attachments 0.9 GB · db 0.1 · logs 0.1 │
│ Warning threshold [2] GB                                  [Save]            │
│ Retention (plexus.yaml): attachments [90] logs [90] mail [90] … days  [Save]   │
│ Reclaiming git space: run `plexus compact --history` in a terminal; it      │
│ prints a link to the dashboard that shows the dry run first.                │
└─────────────────────────────────────────────────────────────────────────────┘
```

The bar is a stacked bar with a text legend; each area's value is also in the legend as text. Save calls `config.set {key: storage.warn_size_gb, value}`. Retention values are edited in place; Save calls `config.set {key: retention.<name>_days, value}` for each changed value, a user command that writes `plexus.yaml`. `storage.compactHistory` is run from its command link (`README.md` §2.1), which shows the dry run before the confirm.

### 1.5 Backup

Data: `board.show` `backup {last, warn}`; `config.show {key: backup.warn_after_days}`.

- Shows the last backup time, or "No backup yet" in `--px-warn`.
- "Back up now" opens `{dir, include attachments ☑}` and calls `backup.create {dir, no_attachments}`. Progress is shown as a running state; the result shows the backup folder and the file names it holds (`bundle`, `config_bundle`, `database`). A backup covers both the data and the config folders.
- Threshold field (`[7] days`) saved with `config.set {key: backup.warn_after_days, value}`.
- "Restore" is not offered; the page states that `plexus restore <dir>` restores into empty data and config folders from a terminal.

## 2. Doctor

Data: `doctor.run` on open; "Run now" calls it again. It returns `{ok, findings: [{check, severity, message, fix}]}` with `severity` `error`, `warn` or `info`. Doctor writes nothing.

```
┌ Doctor                                                     [Run now]  ┐
│ ✕ error  plugin integration-github disabled after 3 crashes            │
│          Fix: plexus plugin enable integration-github        [Copy]    │
│ ⚠ warn   overlay skills/send: heading "Drafting a PR" no longer exists │
│          Fix: plexus custom list                             [Copy]    │
│ ⚠ warn   last backup 9 days ago (threshold 7)                          │
│          Fix: plexus backup <dir>                            [Copy]    │
│ ✓ info   22 checks passed                              [Show all]      │
│ [Restart server]  [Setup checklist]                                    │
└────────────────────────────────────────────────────────────────────────┘
```

- Findings sort error, warn, then info; info findings are collapsed into one line.
- `fix` is a command line; Copy puts it on the clipboard. The page never runs a fix itself. A fix that is a `user` command prints a command link when run in a terminal (`README.md` §2.1).
- Config findings show the layer each value came from (`config.show`: `core`, `package <id>`, `user`, `local`, `env`).
- Restart server calls `server.restart`, after a confirm. The page then enters the reconnecting state (`README.md` §9).

## 3. Sign-in and pairing

### 3.1 Sign-in screen

Route `/signin`. Served for any page request without a valid cookie. It loads no data.

```
┌──────────────────────────────────────────────────────────────┐
│ Plexus                                                       │
│ This browser is not signed in.                               │
│ To sign in, do one of these:                                 │
│  • In the tray app, choose Open dashboard.                   │
│  • In the tray app, choose Copy sign-in link and paste it    │
│    here within 60 seconds.                                   │
│  • In a terminal, run:  plexus open                          │
│ Paste a sign-in link [                              ] [Go]   │
└──────────────────────────────────────────────────────────────┘
```

`plexus open` opens the browser with a one-time pairing link itself; it prints no link. Pasting a link and pressing Go navigates to it. The field accepts only links whose origin is the page's origin and whose path is `/pair`.

### 3.2 Pairing

Route `/pair?code=<code>`. The server handles it before serving any page:

| Case | Server response | Screen |
|---|---|---|
| Valid code, first use, within 60 s | 200 page that sets the cookie `plexus_session` (HttpOnly, SameSite=Strict) and navigates to `/` with `location.replace` (api `http.md` §5) | The board; first-run setup when it applies (§4) |
| Code already used, expired, or unknown | 403, no cookie | "This sign-in link has expired or was already used. Open a new one from the tray menu or with `plexus open`." plus the §3.1 instructions |

The code is removed from the address bar by `location.replace`, so it does not stay in history.

### 3.3 Signed-out state

If any request returns 401 while the page is open, the page shows a modal "You have been signed out" with the §3.1 instructions, and keeps the screen behind it greyed. It does not redirect while the user has unsaved edits in a section or message; the text stays so it can be copied.

## 4. First-run setup

Route `#/setup`. `plexus init` opens the dashboard with a pairing link at its last step. On the first load in a browser, the page opens `#/setup` when any check below is `⚠`, and does not open it again once the user chooses Done or Skip (`localStorage` key `px.setup.seen`). Settings > Doctor "Setup checklist" opens it at any time. The checks use existing commands only:

```
┌ Set up Plexus ─────────────────────────────────────────────────────┐
│ ✓ Host          host-orca ready                                    │
│ ✓ Runtime       runtime-claude-code ready                          │
│ ⚠ GitHub        secret github_token missing     [Set secret]       │
│ ⚠ Backup        no backup yet                   [Back up now]      │
│ Send policy: every outlet is ask (you approve).  [Review policy]   │
│ Doctor: 0 errors, 1 warning                      [Open Doctor]     │
│                                       [Skip for now]  [Done]       │
└────────────────────────────────────────────────────────────────────┘
```

| Check | Source | Action |
|---|---|---|
| Host, Runtime | `plugin.list` (the plugins named by `host.status`) | Open Settings > Plugins |
| Each integration's secrets | `secret.list` | Set secret: inline `secret.set` form |
| Backup | `board.show` `backup` | Back up now: the §1.5 dialog |
| Send policy | `policy.show` | Opens Settings > Send policy |
| Doctor | `doctor.run` | Opens Settings > Doctor |

Done is enabled when no check is `✕`; warnings may remain. Done and Skip both set `px.setup.seen`. Start at login is chosen by `plexus init` (`--no-login-item` skips it); the page has no control for it.

## 5. Acceptance scenarios

UX-settings-01. Given an outlet moved from `ask` to `auto`, then a confirm quotes the trust text before `policy.set`; a move towards `ask` needs no confirm.
UX-settings-02. Given `review` chosen with no reviewer, then "Choose a reviewer" shows and Save is disabled.
UX-settings-03. Given Add package, then the preview shows plugins, secrets, each renderer module, environment variables, agent policy rules and schedules, and Install sends `package.add` with the plan hash; a `conflict` shows the new plan.
UX-settings-04. Given the Credentials tab, then no token value is shown or copyable, and a secret value is cleared from the page after `secret.set` returns.
UX-settings-05. Given Rotate user token, then the confirm says every browser is signed out, and after `auth.rotate` this page shows the signed-out modal.
UX-settings-06. Given Back up now, then `backup.create` is called with the chosen folder and the result lists the files; Restore is not offered.
UX-settings-07. Given doctor findings, then they sort error, warn, info, and Copy copies a `fix` without running it.
UX-settings-08. Given a valid pairing link, then the cookie is set and the address bar holds no code; given a used or expired link, then the expired text shows and no cookie is set.
UX-settings-09. Given the sign-in screen, then a pasted link with another origin or a path other than `/pair` is refused.
UX-settings-10. Given a 401 while a section edit is unsaved, then the signed-out modal shows and the text is kept.
UX-settings-11. Given a first load with a missing integration secret, then `#/setup` opens, Done is enabled when no check is `✕`, and the setup does not open again after Done or Skip.
UX-settings-12. Given the Board tab, then `board.columns` that fail `schemas/board-config.schema.json` cannot be saved, and valid ones are saved with `config.set`.
