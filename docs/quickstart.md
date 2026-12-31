# Quickstart

From nothing to a working board connected to GitHub.

## 1. Before you start

You need:

- [Node.js](https://nodejs.org/) 22.18 or later, and git 2.40 or later.
- **Claude Code**, installed and signed in. Run `claude` once and type `/login`.
- Optional: **Orca**, if you want your agent sessions in its windows. Its `orca` command must be on your PATH. Without it, Plexus starts sessions in Claude Code itself.
- For GitHub: the `gh` command, signed in with `gh auth login`. Agents use it to open their own pull requests.

## 2. Install

Plexus is not on npm yet, so it runs from a clone. In a terminal (PowerShell on Windows):

```sh
git clone https://github.com/sparkkz-ai/plexus.git $HOME/plexus/app
cd $HOME/plexus/app
git switch --detach
npm ci
npm install --global ./packages/plexus
```

- `git switch --detach` lets the [update command](operations-guide.md#update) move the clone forward later. Do not edit anything in this folder.
- The last line puts the `plexus` command on your PATH. It links to the clone, so an update needs no second install.

If PowerShell says that running scripts is disabled, type `plexus.cmd` instead of `plexus`.

## 3. Set it up

```sh
plexus init
```

It asks which agent host to use (`orca` or `claude-code`) and which runtime (`claude-code`). Then it creates your folders, starts the server, sets it to start when you log in, and opens the dashboard. You can run it again safely: it only repairs what is missing.

Your work is kept in `~/plexus/data` and your settings in a [separate folder](user-guide.md#where-things-are). Both are git repositories on your own computer.

Check that all is well at any time. Each problem it finds comes with a fix:

```sh
plexus doctor
```

## 4. Connect GitHub

**Make a token.** On GitHub, open Settings > Developer settings > Personal access tokens > Fine-grained tokens, and create one for the repositories you work in, with these repository permissions:

| Permission | Access |
|---|---|
| Contents | Read and write |
| Pull requests | Read and write |
| Issues | Read and write |
| Actions | Read and write |
| Checks | Read |
| Commit statuses | Read |

A token only covers repositories of its **Resource owner**. For an organisation's repositories, choose the organisation there: a token owned by your personal account cannot write to them, even with **All repositories**. If you need both, make a token for each and set up [several accounts](integrations-guide.md#several-accounts).

If your organisation requires single sign-on or blocks these tokens, use the [GitHub CLI's sign-in](integrations-guide.md#signing-in-with-gh) instead.

**Give it to Plexus.** In the dashboard, open Settings (the sliders icon) > **Plugins and packages**, and press **Settings** on GitHub:

1. Set `me` to your GitHub login and save.
2. Next to `github_token`, press **Set** and paste the token. It goes into your computer's own secret store.
3. Press **Restart**.

GitHub should now say `ready`. Press the refresh button at the top of the page. Within a minute, pull requests waiting for your review and issues assigned to you appear under **To triage** on the board.

**Protect your default branch.** Agents push their own branches without asking. Turn on branch protection, or a ruleset, for the default branch of each repository they work in, so that they cannot push to it by mistake.

To follow every open issue of a repository, use more than one GitHub account or change what comes in, see the [GitHub settings](integrations-guide.md#github).

**Other services:** [Jira](integrations-guide.md#jira), [Confluence](integrations-guide.md#confluence) and [Slack](integrations-guide.md#slack) are included but switched off. For anything else, you can [add your own](extensions-guide.md).

## 5. Start the orchestrator

Press **Chat** at the top of the dashboard, then **Start orchestrator**. This is the agent that sorts what comes in, starts other agents and answers your questions. Say what you want in plain words:

> Create a job to move our services to Node 22, and start by finding what still needs Node 20.

You can also make a job yourself, in the terminal:

```sh
plexus job create --id node22 --title "Move services to Node 22"
```

## 6. Everyday use

- **See where things are.** A card shows its state, and its `Status` and `Next` lines. Click it for the rest.
- **Ask about a job.** Type in the box at the bottom of its popup. The answer comes back there.
- **Move work along.** Drag a card to another section, or onto **Completed**, **Cancelled**, **Dismissed** or **Parked** at the bottom.
- **Decide what goes out.** When an agent wants to merge, comment or change a ticket, **For your attention** lights up at the top of the board. Press **Review** to read exactly what will be sent, then approve, edit or reject it.
- **Go to an agent.** **Open in Orca**, on a card's menu or the Sessions screen, takes you to its session. It has your own host's name on it.

## Next

- [User guide](user-guide.md): everything above in full, and every setting.
- [Teach the orchestrator your own rules](user-guide.md#tell-the-orchestrator-how-you-triage-the-playbook) for sorting what comes in.
- [Make your own theme](theme-guide.md).
- [Add the tray app, back up and update](operations-guide.md).
