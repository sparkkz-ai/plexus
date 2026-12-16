# Tray app

The tray app is a separate, optional package (design, Assumptions) that uses only the HTTP API and the OS secret store. It is an Electron application (§9). It runs as a menu-bar item on macOS and a notification-area icon on Windows. Linux is out of scope for v1 of the tray app; the server and dashboard still work there, and Linux users sign in with `plexus open`.

## 1. Connection

1. At start, the tray resolves the data folder as the CLI does (API `cli.md` section 2), reads `.plexus/server.json` for the port, and reads the user credential from the OS secret store (macOS Keychain, Windows Credential Manager) under service `plexus`, account `user-token`.
2. It finds the server with the core's `findServer`: `GET /health` with no credential, and the `pid` checked against `server.json`. Only after discovery succeeds does it send the token: every `/api/*` request carries `Authorization: Bearer <user token>` and `X-Plexus-Client: tray`. The token is never sent to `/health` and never as `Bearer null`. The server records approvals made this way with `via: tray`.
3. It opens `GET /api/events` (`README.md` §9) and refetches `board.show` on each `change` frame, at most once per second. The needs-you items come from `board.show` `needs_you`.
4. The tray never writes the token anywhere and never shows it.

The tray is the one client that holds the user credential outside a browser, so it runs the user commands itself: `server.stop`, `server.restart`, `auth.pairingLink`, `outbox.approve`, `outbox.reject`, `config.applyProposal` and `config.rejectProposal`.

## 2. States

| State | Condition | Icon | Menu status line |
|---|---|---|---|
| Starting | Tray launched the server; `/health` not yet answering (up to 30 s) | Dark amber server dot | "Starting Plexus…" |
| Running | `/health` ok, stream connected, no needs-you items | Green server dot, needs-you outline | "Plexus is running · v1.0.0" |
| Needs you | Running, `needs_you` not empty | Green server dot, orange needs-you dot | "Plexus is running · 3 need you" |
| Stopped | No server: no `server.json`, no live pid, or `/health` refused, after the user stopped it from the tray or before first start | Server outline | "Plexus is stopped" |
| Crashed | `/health` stopped answering while the tray was connected, and the tray did not send `server.stop` or `server.restart` | Red server dot | "Plexus stopped unexpectedly" |
| Not signed in | No user token in the secret store, or the server answers 401 | Red server dot | "Plexus cannot find your sign-in. Run plexus init." |
| Upgrade needed | `plexus start` refused: data folder newer than the installed version | Red server dot | "Plexus needs an upgrade. See the log." |

The tray does not restart a stopped or crashed server by itself. The user chooses Start.

**Icon.** The icon is the letters "PX" with a status dot on each side. The left indicator is the server (a large filled disc: green running, dark amber starting, red failed: Crashed, Not signed in and Upgrade needed; an empty outline when stopped); the right indicator is Needs you (an empty outline when nothing waits, a large orange filled disc when something does). An outline is thin and drawn in the letter colour at low opacity, so it recedes into the menu bar; a filled disc is larger and fully opaque, so on and off read at a glance. The icon is not a macOS template image (template images are single-colour and would lose the green and orange), so the outline colour comes from the theme's letter colour instead. The icon is a bitmap drawn by the tray in code, in two themes: light letters for a dark menu bar and dark letters for a light one. macOS always uses the light-on-dark icon, because its menu bar follows the wallpaper, not the app theme; Windows follows the system theme and swaps the icon when it changes. The tooltip and accessible label are the status line.

## 3. Menu

```
┌──────────────────────────────────────────┐
│ Plexus is running · 3 need you           │  status line (disabled item)
├──────────────────────────────────────────┤
│ Needs you                              ▸ │ ┌──────────────────────────────────────────────────────┐
│                                          │ │ ⚑ Approve github pr.create: Open the PR for Node 22… │
│                                          │ │ ⚑ Review proposal release-notes: Add a release-notes…│
│                                          │ │ ⚑ Question from worker on node22                     │
│                                          │ │ ✕ github push failed: feature/node22                 │
│                                          │ │ ⚠ No backup has been made.                           │
│                                          │ └──────────────────────────────────────────────────────┘
├──────────────────────────────────────────┤
│ Open dashboard                      ⌘D   │
│ Open in app window                       │
│ Copy sign-in link                        │
├──────────────────────────────────────────┤
│ Start Plexus / Stop Plexus               │
│ Restart Plexus                           │
│ Open log                                 │
├──────────────────────────────────────────┤
│ ☑ Show notifications                     │
├──────────────────────────────────────────┤
│ Quit tray app                            │
└──────────────────────────────────────────┘
```

| Item | Enabled when | Does | Command |
|---|---|---|---|
| Status line | never (label) | — | `/health` |
| Needs you ▸ | Running and items exist | Submenu, one entry per item, at most 10, then "All in dashboard…", which opens the Board with the For your attention row expanded (`#/needs-you`, which redirects to `#/board?attention=1`) | `board.show` |
| Needs-you entry `approval`, `failed_send` | — | Opens the approval window (§4) | `outbox.show` |
| Needs-you entry `proposal` | — | Opens the proposal window (§5), or, while the app window is open, the proposal as a popup in it (§5) | `config.listProposals {id}` |
| Other needs-you entry (`failed_delivery`, `question`, `permission`, `backup`, `storage`, `plugin`, `schedule`) | — | Opens the dashboard's For your attention row, `#/needs-you` (`README.md` §3.1), which redirects to `#/board?attention=1`, where the tile has its action. Without window support, `approval`, `failed_send` and `proposal` open their dashboard routes | `auth.pairingLink`, then the browser |
| Open dashboard | Running | Gets a fresh one-time link and opens it in the default browser | `auth.pairingLink` |
| Open in app window | Running | Opens, or brings to the front, one tray window that loads the dashboard URL `http://127.0.0.1:<port>/`. It is signed in with the tray's user credential, not a pairing link: the main process adds `Authorization: Bearer <user token>` and `X-Plexus-Client: tray` to the window's requests to that origin (API `http.md` H5), so approvals made in it are recorded `via: tray`. The token never reaches the window's page. A 401 shows the Not signed in state | — |
| Copy sign-in link | Running | Gets a fresh link, puts it on the clipboard, notifies "Sign-in link copied. It works once, for 60 seconds." | `auth.pairingLink` |
| Start Plexus | Stopped, Crashed | Runs `plexus start` for the data folder | — |
| Stop Plexus | Running, Needs you | Confirm "Stop Plexus? Agent sessions cannot reach it while it is stopped.", then the server stops | `server.stop` |
| Restart Plexus | Running, Needs you | The server restarts | `server.restart` |
| Open log | always | Opens the latest file in `.plexus/logs/` with the OS default application | — |
| Show notifications | always | Per-machine tray preference | — |
| Quit tray app | always | Quits the tray with exit code 0 (§9, constraint 11); the server keeps running, and the launchd agent leaves the tray quit | — |

When the server is Stopped or Crashed, Restart Plexus is disabled and Start Plexus is the way to start it.

On macOS the menu opens on click of the menu-bar item. On Windows a left click opens the dashboard and a right click opens the menu; the first left click after install shows a balloon explaining this.

Keyboard: on macOS, `⌘D` in the open menu is Open dashboard. On Windows, the menu is reachable by `Win+B`, arrow keys and Enter, as for any notification-area icon.

## 4. Approval window

A small window that shows one action and approves or rejects it with one click. It uses `outbox.show` and follows the same rules as the approval view (`inbox-outbox.md` §3): exact content, hash verification before Approve is enabled, and the policy mode.

```
┌ Approve outward action ─────────────────────────────────────────┐
│ Open the PR for the Node 22 upgrade                             │
│ github pr.create · job node22 · mode ask · 3W1Z6Y0D             │
├ Target ─────────────────────────────────────────────────────────┤
│ repo  example-org/app                                           │
│ head  feature/node22                                            │
│ base  main                                                      │
├ Content (exact) ────────────────────────────────────────────────┤
│ Upgrades the build and CI images to Node 22. …       ▲          │
│ …                                                    ▼          │
├─────────────────────────────────────────────────────────────────┤
│ SHA-256 9f2c41…a07e ✓                                           │
│ Note (optional) [                                    ]          │
│ [Open in dashboard]                 [Reject…]  [Approve and send]│
└─────────────────────────────────────────────────────────────────┘
```

- Size 560 × 640 px, resizable, minimum 420 × 480, centred on the display the pointer is on (the one the menu or notification was used on); when the display cannot be read, the OS places it. Content scrolls inside its block.
- Approve and send is disabled until the hash check of `inbox-outbox.md` §3.3 passes. It is not the default button: Enter does not approve. Focus starts on the content block.
- Approve calls `outbox.approve {id, content_sha256, note?}`; Reject asks for a note and calls `outbox.reject {id, note}`. On success the window closes and a notification confirms "Sent: <summary>" when the send finishes, or "Send failed: <reason>" when it fails.
- If the action leaves `submitted` while the window is open (approved elsewhere, edited, rejected by the reviewer, discarded), the window replaces its buttons with the new state and "Changed elsewhere. [Open in dashboard]".
- A `conflict` result reloads the window with "The content changed. Review it again."
- Content over 200,000 characters is not shown in the window: it shows "This action is too long to review here." with Open in dashboard only.
- Edit and Discard are not offered in the tray; Open in dashboard opens the approval view, where they are.
- Open in dashboard shows the route in the app window (§3, Open in app window): an open app window changes its hash, so the view opens as a popup over the screen it shows, and is brought to the front; without one, the app window opens at the route. The approval or proposal window that handed it over then closes. The tray cannot reach a dashboard open in a browser.
- A `failed` action opens the window in its failed state: the error and Open in dashboard. Retry is in the dashboard.

## 5. Proposal window

A small window that shows one config proposal and applies or rejects it. It uses `config.listProposals {id}` and follows the proposal view (`proposals.md` §2): the reason, the files changed in plain words, and the Rendered and Changes tabs. While the app window (§3) is open, the tray opens no proposal window: it shows `#/proposal/<id>` in the app window, as a popup over the screen it shows, and brings it to the front (a proposal window already open for that proposal closes).

```
┌ Config proposal ────────────────────────────────────────────────┐
│ Add a release-notes skill                                       │
│ release-notes-skill · ASK · job node22 · run 3                  │
│  • Main configuration (plexus.yaml): changed                    │
│  • Skill release-notes: new file                                │
│ [Rendered] [Changes]                                            │
├ plexus.yaml · modify · protected ───────────────────────────────┤
│ Always needs your approval.                                     │
│ 14 -     mode: ask                                              │
│ 14 +     mode: auto                                             │
├ custom/skills/release-notes/SKILL.md · add · custom ────────────┤
│  1 + ---                                                ▲       │
│  2 + name: release-notes                                ▼       │
├─────────────────────────────────────────────────────────────────┤
│ SHA-256 9d2f6a…6a49                                             │
│ [Open in dashboard]                    [Reject…]  [Apply]       │
└─────────────────────────────────────────────────────────────────┘
```

- Size 640 × 640 px, resizable, minimum 480 × 480, centred on the display the pointer is on, as in §4. Long diff lines wrap; each file's block scrolls only up and down.
- Apply is not the default button: Enter does not apply. Focus starts on the first file block. For a proposal with a protected file, Apply opens the confirm of `proposals.md` §2.1.
- Apply calls `config.applyProposal {id, confirm: sha256}`; Reject asks for a note and calls `config.rejectProposal {id, note}`. On success the window closes and a notification confirms "Applied: <summary>" or "Rejected: <summary>".
- If the proposal leaves `proposed` while the window is open, or a `conflict` comes back, the window shows the new state or the `conflict` text of `proposals.md` §2.1, with Open in dashboard.
- Diffs over 200,000 characters in total are not shown in the window: it shows "This proposal is too long to review here." with Open in dashboard only.
- Open in dashboard works as in §4.

## 6. Stop, crash and start

| Event | Tray behaviour |
|---|---|
| `/health` fails after being connected, and the tray did not stop or restart the server | State Crashed. Notification "Plexus stopped unexpectedly" with buttons Start and Open log. No automatic restart. |
| The user chooses Start Plexus | Runs `plexus start`, waits up to 30 s for `/health`. On failure the state stays Stopped or Crashed, and the notification reads "Plexus did not start. The log says: <last line>" with Open log. |
| Start-up refused: lock held by a live process | Status line "Plexus is already running (pid <n>)". The tray connects to that server. |
| Start-up refused: data folder newer | State Upgrade needed. Notification "Plexus needs an upgrade to open this data folder." |
| Server restarted by `server.restart` or an update | While `/health` fails, the status line reads "Restarting Plexus…"; Running again when it answers. No crash notification. |
| Stream drops but `/health` answers | Reconnect as `README.md` §9; no notification |

## 7. Notifications

| Trigger (a new needs-you item of kind) | Title | Body | Buttons | Click |
|---|---|---|---|---|
| `approval` | "Approval needed" | Summary, `<integration> <action>`, target label | Review | Opens the approval window |
| `failed_send` | "Send failed" | Summary and `<code>: <reason>` | Review | Opens the approval window |
| `proposal` | "Config proposal" | Summary and the count of protected files | Review | Opens the proposal window |
| `question` | "Question from <role> on <job>" | First 120 characters | Open | Opens the dashboard chat panel |
| `permission` | "Permission needed" | First 120 characters | Open | Opens the dashboard's For your attention row, where the tile has Reply, Dismiss… and Deny… |
| `failed_delivery` | "A message was not delivered" | Kind and recipient | Open | Dashboard Sessions view |
| `plugin` | "Plugin failed" | Plugin id and reason | Open | Dashboard Settings > Plugins |
| `schedule` | "Schedule failing" | Item text | Open | Dashboard Settings > Plugins |
| `backup`, `storage` | — | — | — | Not notified; shown in the Needs you submenu and header only |
| Stop, crash and start | See §6 | | | |

Rules:

- A notification is shown once per item. Items are keyed by their `kind` and `id`; the tray keeps the shown keys for 7 days.
- No notification has an Approve or Apply button. Approval always shows the target and content, or the diff, first (design: "after showing its target and content").
- At most one notification per 10 seconds; items arriving faster are grouped: "3 approvals needed", which opens the Needs you submenu.
- Notifications follow the OS's do-not-disturb setting.
- macOS: notification `actions` for the buttons. Windows: toast notifications with the app's own AppUserModelID so buttons and clicks reach the tray (§9, constraint 5).

## 8. Accessibility

- Every menu item and window control has an accessible label; the icon's label is the status line text.
- The approval window supports the OS screen reader and keyboard: Tab order is content, note, Open in dashboard, Reject, Approve and send. The proposal window's order is the Rendered and Changes tabs and the file blocks, Open in dashboard, Reject, Apply.
- The windows follow the OS light or dark appearance, using the colours of `README.md` §13.

## 9. Tray shell

The tray app is an Electron application in the repository's `packages/tray/`, written in JavaScript ES modules with JSDoc types, with no build step for its own code (`README.md` U17). It imports the core's server discovery (API `cli.md` section 2), secret-store access, API client and JCS `content_sha256` module, so the hash check that enables Approve is the code the server runs. Its approval and proposal windows reuse the dashboard's approval-view and proposal-view modules. Native per platform (Swift and AppKit on macOS, C# on Windows) is the fallback if Electron fails a constraint below.

Constraints:

1. The main process holds the user token in memory only. It never passes the token to a renderer, writes it or logs it. Windows reach the server through headers the main process adds to their requests; the main process adds `Authorization` and `X-Plexus-Client: tray`.
2. Every window has `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, and no preload. The approval and proposal windows are on the server's loopback origin. They load `#/action/<id>` and `#/proposal/<id>` from the server, so the dashboard views are reused, not copied. The main process adds `Authorization` and `X-Plexus-Client: tray` to their requests, so the renderer never holds the token. The main process also adds a Content-Security-Policy in `onHeadersReceived`: `default-src 'self'`, no inline script, `object-src 'none'`, `frame-ancestors 'none'`. This policy replaces the page's own policy in every tray window, including the Open in app window; the server sends no policy, so this only adds restrictions. Navigation is locked to the loopback origin. The app window loads only that origin. Any other link opens in the default browser. The window-only behaviour in sections 4 and 5 (the "Changed elsewhere" text, the Open in dashboard button, the "too long to review here" text, close on success) needs a window mode in the dashboard action and proposal views.
3. The tray reads the secret store through the core's module. It does not use Electron's `safeStorage`, which encrypts the app's own data and cannot read the `plexus`/`user-token` item, nor `keytar`, which is archived.
4. Menus are native `Menu` objects. The status line is the icon's accessible label and tooltip.
5. Notifications: on macOS, `Notification` `actions`; on Windows, `toastXml` with `Notification.handleActivation`, under the tray's AppUserModelID, which the installer writes to a Start Menu shortcut together with a ToastActivatorCLSID. The AppUserModelID is derived from the package name.
6. Start at login uses the core's mechanisms (API `cli.md` section 6.2: launchd agent, Startup-folder shortcut), so `plexus uninstall` removes one set of items.
7. Electron is pinned to an exact version on a supported major (Electron supports the latest three).
8. Releases are a signed and notarised macOS `.dmg` and `.zip` and a signed Windows installer, published to GitHub Releases by the release workflow. The tray checks for updates with `electron-updater` against GitHub Releases. The tray is not published to npm as an app; `plexus init` offers the download link. Unsigned builds are acceptable for testing; on macOS an unsigned build may not show notifications.
9. **Electron state.** The tray sets Electron's `userData` folder to the operating system's cache folder (`~/Library/Caches/plexus/tray` on macOS, `%LOCALAPPDATA%\plexus\tray` on Windows, `$XDG_CACHE_HOME/plexus/tray` elsewhere), before it takes the single-instance lock. Electron's caches, locks and local state never land in the config folder, which is a git repository.
10. **Exit log.** The tray appends one line for each reason it quits to `exit.log` in that folder: its start, each signal, the menu Quit, Electron's `before-quit`, the quit's exit code and the process exit. Every line starts with the time and the process id.
11. **Exit codes and keeping it running.** The tray exits 0 only for the menu Quit and a system shutdown. Any other quit request (macOS has been seen to terminate the app about every two hours) cannot be refused, so the tray closes its windows, notifications and icon, logs "before-quit not from the menu", and exits with code 75. On macOS the launchd agent `plexus.tray` (`packages/tray/launchd/`: a plist template, and `install.mjs`, which writes `~/Library/LaunchAgents/plexus.tray.plist` and loads it with `launchctl bootstrap gui/<uid>`) runs the app's own executable with `KeepAlive` on a non-zero exit only and `ThrottleInterval` 30 s, so the tray starts again within 30 seconds of a quit it did not choose, and stays quit after the menu Quit. A second launch of the app hands over to the running tray, which opens the dashboard.

How the tray talks to the server: loopback HTTP only, to `127.0.0.1:<port>` from `.plexus/server.json`, with `GET /health`, `GET /api/events` and the commands in §1. It starts the server with `plexus start` as a detached child and stops or restarts it with `server.stop` and `server.restart`. It reads nothing in the data folder except `.plexus/server.json` and `.plexus/logs/`.

## 10. Acceptance scenarios

Scenarios run the tray against a fake server; those marked "by hand" are run once per release on each platform.

UX-tray-01. Given no `server.json`, then the state is Stopped; after Start Plexus and `/health` answering, it is Running; after `/health` stops answering without a tray stop, it is Crashed and one notification with Start and Open log shows.
UX-tray-02. Given no user token in the secret store, or a 401, then the state is Not signed in.
UX-tray-03. Given 3 needs-you items, then the status line reads "Plexus is running · 3 need you" and the Needs you submenu lists 3 entries.
UX-tray-04. Given the tray's log and the windows' renderer memory after a session, then neither contains the user token.
UX-tray-05. Given an approval whose `canonical` does not hash to `content_sha256`, then Approve and send stays disabled; given a matching hash, Approve calls `outbox.approve` and the approval is recorded `via: tray`.
UX-tray-06. Given the approval window open, when the action is approved elsewhere, then the buttons are replaced by "Changed elsewhere. [Open in dashboard]"; Enter never approves.
UX-tray-07. Given a proposal with `plexus.yaml`, when Apply is chosen, then the confirm of `proposals.md` §2.1 shows before `config.applyProposal`.
UX-tray-08. Given 4 approvals arriving within 10 seconds, then one notification "4 approvals needed" shows; no notification has an Approve or Apply button.
UX-tray-09. Given Open in app window, then the window shows the dashboard board without a pairing link, its requests carry `X-Plexus-Client: tray`, and an approval made in it is recorded `via: tray`.
UX-tray-10. Given a renderer test in each window, then it cannot read the user token or call Node APIs.
UX-tray-11. By hand, on macOS and Windows: a notification's Review button opens the approval window; on Windows, a left click opens the dashboard and a right click opens the menu.
UX-tray-12. By hand: the menu and both windows are usable with the keyboard and the OS screen reader in the Tab order of §8.
UX-tray-13. Given the tray started, then Electron's `userData` is the cache folder of §9 constraint 9 on each platform and nothing is written to the config folder.
UX-tray-14. Given a quit by the menu, a signal, Electron's `before-quit` or a system shutdown, then `exit.log` has a line for each, each starting with the time and process id.
UX-tray-15. Given a quit request that did not come from the menu or a system shutdown, then the tray exits with code 75; given the menu Quit or a system shutdown, then it exits 0.
UX-tray-16. Given the launchd template, then it runs the app's own executable, restarts on a non-zero exit only, and throttles the restart to 30 seconds.
UX-tray-17. Given each server state, the needs-you flag and the theme, then the icon is a distinct image: the left indicator follows the server (filled green, dark amber or red; an outline when stopped), the right indicator is an outline or a filled orange disc, an off indicator is a thin low-opacity outline with an empty centre and an on indicator is a larger opaque disc, the Starting colour differs from the Running colour by a contrast ratio of at least 2:1 in relative luminance in both themes, sizes and PNG are right at 1x, 2x and 3x, and macOS always uses the light-on-dark icon.
UX-tray-18. Given no app window, then a proposal opens in its own window centred on the pointer's display, and its Open in dashboard opens the app window at `#/proposal/<id>` and closes the proposal window; given the app window open, then a proposal opens as a popup in it with no new window, and an approval window's Open in dashboard navigates that same app window.
