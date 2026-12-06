# Plexus user guide

Plexus keeps your work as jobs, runs coding agents against them, and sends nothing outward until you approve it. This guide covers everyday use.

## Install and set up

You need Node 22.13 or later and git.

```sh
npm install -g @sparkkz-ai/plexus
plexus init
```

`plexus init` asks which agent host and runtime to use, creates the data folder (`~/plexus-data`) and the config folder, starts the server and opens the dashboard. Add `--yes` to take the defaults. It is safe to run again.

Later:

```sh
plexus start    # start the server (it also starts at login unless you ran init with --no-login-item)
plexus open     # open the dashboard in your browser
plexus doctor   # check that everything is healthy
```

## Jobs and the board

A job is a card on the board with a title, a status and notes. Statuses are `todo`, `active`, `waiting`, `parked` and `done`.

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

The job's files live in the data folder, so you can also edit them in any editor.

Reminders:

```sh
plexus reminder add --at 2026-12-10T09:00:00Z --text "Check the CI image" --job node22
plexus reminder list
```

## Working with agents

Agents act through the same commands. You start them from the dashboard, or yourself:

```sh
plexus run create node22 --brief-file brief.md
plexus session start --role worker --job node22 --run 1
plexus session list
```

Plexus starts Claude Code sessions through Claude Code's background service, so Claude Code must be installed, logged in once with `/login`, and its background service running.

An agent finishes a run by writing a report (`plexus run report`). You read it on the card.

## Approving outward actions

An agent never posts to GitHub or elsewhere itself. It drafts an action in the outbox, and you approve it.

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

The dashboard shows the exact content. Approving it sends it; rejecting it discards it. The send policy for each outlet (`ask`, `review` or `auto`) is shown by `plexus policy show` and changed in the dashboard.

## Mail and inbox

Agents leave you notes by mail and bring in outside items through the inbox.

```sh
plexus mail read --box role:orchestrator
plexus inbox list
plexus inbox accept <id>
plexus inbox dismiss <id>
```

## Settings

```sh
plexus config show <key>
plexus secret list
plexus host status
plexus plugin list
```

Commands that change settings, secrets or plugins (`plexus config set`, `plexus secret set`, `plexus package add`) need you, not an agent. Run in the terminal, they print a link:

```text
Run this in the dashboard: http://127.0.0.1:7420/#/cmd/backup.create?dir=%2FVolumes%2FBackup
```

Open it and click Run. The link holds no password.

## Slack

`integration-slack` brings messages from channels you name, and messages that mention you, into the inbox. Turn it on by listing it under `plugins:` in `plexus.yaml`. There are two ways to give it access; use one.

**Sign in from the dashboard.** This needs a Slack app (yours, or one your workspace admin approved) that allows PKCE and a loopback redirect, `http://127.0.0.1:<port>/` with a port Plexus picks at random for each sign-in. Then:

1. Settings > Plugins > `integration-slack` > Settings: set `oauth_client_id` to the app's client id and save. If the app has a client secret, store it with `plexus secret set slack_client_secret` (a link opens the dashboard). `oauth_scopes` is optional; the default asks for read access only (`channels:history groups:history im:history mpim:history channels:read groups:read im:read mpim:read users:read`).
2. Click **Sign in**. Your browser opens the Slack sign-in page (your company's single sign-on happens there; Plexus never sees it). If it does not open, use the link shown. When you approve, the page says you can close the tab and the status line shows "Signed in as <your member id>".
3. Plexus keeps the access token and the refresh token in the OS secret store and renews the access token before it expires (about every 12 hours); the plugin restarts when it does. **Sign out** deletes both.

`member_id` is optional: left out, it is the account you signed in as. Add channel ids under `channels` to bring in every message of those channels. Without a token that can search, mentions of you are found by reading those channels plus your direct and group conversations (at most 100), so a mention in some other channel is not seen.

**Or paste a token.** Store a Slack user token with `plexus secret set slack_token`; it is used as it is and Plexus never refreshes it. A token that was set by hand wins over a sign-in: setting it ends a sign-in made earlier. With `search:read` the plugin finds mentions by search across the workspace.

**Reading history when you enable it.** The first poll normally starts at "now" and brings in no history. To read the last few hours once, set `backfill_hours` (0 to 168, default 0) before you enable the plugin; the first poll then returns the messages (and mentions) since that long ago. It is deliberate every time: the setting goes back to 0 after that first poll, and disabling the plugin clears its poll position and sets it to 0, so a later enable starts at "now" again. Items are never duplicated. To poll right away instead of waiting for the schedule, run `plexus schedule run poll:integration-slack`.

## GitHub

`integration-github` brings pull requests and issues into the inbox, tells you what changed on them, and sends the actions you approve. Store a token with `plexus secret set github_token`, then list the plugin under `plugins:` in `plexus.yaml`. Options (`me` is required):

| Option           | Meaning                                                                                                                                                                                                                                                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `me`             | Your GitHub login.                                                                                                                                                                                                                                                                           |
| `repos`          | Limit searches to these `owner/name` repositories. Unset: every repository the token can see.                                                                                                                                                                                                |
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

A search that is switched off reports nothing, and the inbox keeps what it brought in earlier until you dismiss it. An item from a search that stays on leaves the inbox by itself when it stops matching, for example when its author is now ignored.

## Useful flags

- `--json` prints the full result as one line of JSON.
- `--quiet` prints nothing on success.
- `--data <dir>` uses another data folder.
- `plexus help` lists every command; `plexus job move --help` (any command) describes one.

## When something is wrong

Run `plexus doctor`. Each finding names a fix. If the server is not running it says so; run `plexus start`.
