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

## Useful flags

- `--json` prints the full result as one line of JSON.
- `--quiet` prints nothing on success.
- `--data <dir>` uses another data folder.
- `plexus help` lists every command; `plexus job move --help` (any command) describes one.

## When something is wrong

Run `plexus doctor`. Each finding names a fix. If the server is not running it says so; run `plexus start`.
