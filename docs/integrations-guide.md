# Integrations guide

An integration connects Plexus to a service such as GitHub. Four come with Plexus:

| Integration | Brings in | Agents can send, once you approve | On at first |
|---|---|---|---|
| [GitHub](#github) | Pull requests, issues, and what changed on them | Pull requests, pushes, comments, reviews, merges, CI reruns, issues | Yes |
| [Jira](#jira) | Tickets assigned to you, and changes to tickets your jobs track | Comments, status changes, edits, new tickets, links | No |
| [Confluence](#confluence) | Nothing | New pages and page updates | No |
| [Slack](#slack) | Mentions of you, and channels you choose | Nothing yet | No |

For another service, see the [extensions guide](extensions-guide.md).

## How an integration works

- **References.** An integration recognises its own links in text, such as `example-org/app#412` or `ABC-12`, and looks up the title and state. That is what the pill on a card shows.
- **Checking for news.** Every 15 minutes Plexus asks each integration what is new. What it finds goes under **To triage** on the board, until the orchestrator or you turn it into a job or dismiss it. The bar of the **Incoming** row says when each one last checked, or why it failed.
- **Sending.** An agent drafts an action, the integration checks it and shows what it will do, and the [send policy](#what-agents-may-send) decides whether it needs you. Only Plexus sends it, and it sends exactly the text you approved.
- **Blocking the side doors.** An integration also tells Plexus which commands and MCP tools would reach the same service directly, such as `gh pr merge`, and agents are refused those. An action you set to `direct` is let through. [Yolo sessions](user-guide.md#yolo-sessions) have no such limits.

Each integration runs as a separate program. It receives its own settings and secrets, and nothing else.

## Turn one on

1. Open Settings > **Plugins and packages** and press **Enable** on the integration.
2. Press **Settings** on it, fill in the form and save.
3. Set its token on the same form. Tokens go into your computer's own secret store (Keychain, Windows Credential Manager or Secret Service) and are never shown again.
4. Press **Restart**. The state should say `ready`. If it does not, the reason is shown under it.

Settings are saved under `plugins.<id>` in `config/settings.yaml` in your [config folder](user-guide.md#where-things-are), so you can also edit them in Settings > **Config files**. Every example below is part of that file. Several integrations share one `plugins:` heading:

```yaml
plugins:
  integration-github:
    me: your-login
  integration-jira:
    base_url: https://example.atlassian.net
    me: you@example.com
    projects: [ABC]
```

## Check more or less often

Press the refresh button at the top of the dashboard to check everything now. To change how often one is checked, or stop it checking, add an entry under `schedules`:

```yaml
schedules:
  poll:integration-github:
    interval: 5m
  poll:integration-slack:
    enabled: false
```

Give `interval` (such as `5m` or `2h`) or a `cron` line, not both. If you have set `working_hours`, checks wait outside them; `working_hours: false` in an entry lets it run at any time.

```sh
plexus schedule list
plexus schedule run poll:integration-github
```

The list shows when each last ran, and its last error.

## What agents may send

Each action has a mode:

| Mode | What happens |
|---|---|
| `ask` | It waits for you. This is the default. |
| `direct` | The agent does it itself, with its own tools. Only for actions that have a command line, which today means GitHub's. |
| `auto` | Plexus sends it without asking. |
| `deny` | It is refused. |

By default GitHub's `push`, `pr.create` and `ci.rerun` are `direct`, and everything else is `ask`. Change modes in Settings > **Send policy**, for every project or for one. You can also let some actions through by rule, such as merges in one organisation: see [Approving outward actions](user-guide.md#approving-outward-actions).

## GitHub

`integration-github` brings in pull requests and issues, tells you what changed on them, and sends what you approve.

### Token

Plexus can use a personal access token, or the sign-in of the GitHub CLI (`gh`). If your organisation requires single sign-on or blocks personal access tokens, use [`gh`](#signing-in-with-gh).

For a personal access token, use a fine-grained token for the repositories you work in, with Contents, Pull requests, Issues and Actions set to read and write, and Checks and Commit statuses set to read. Store it as `github_token`.

A fine-grained token only covers repositories of its **Resource owner**. For an organisation's repositories, that must be the organisation: a token owned by your personal account cannot write to them, even with **All repositories**, although it can read the public ones. To work in both, make a second token and list [several accounts](#several-accounts).

For `direct` actions, agents use your own `git` and `gh` sign-in and not this token, so `gh auth login` must have been run too.

### Signing in with gh

`gh auth login` opens your browser, where you sign in through your organisation's identity provider, and GitHub then gives `gh` a token. With `token: gh`, Plexus asks `gh` for that token and never stores it.

1. Install GitHub CLI 2.40 or later, and run `gh auth login`. Sign in to your organisation in the browser first, so that the token is authorised for its single sign-on.
2. If your pushes change files in `.github/workflows/`, run `gh auth refresh --scopes workflow`.
3. Set `me` to the login exactly as `gh auth status` shows it, and add the setting:

   ```yaml
   plugins:
     integration-github:
       me: your-login
       token: gh
   ```

Plexus uses the sign-in for `me`, whichever login is active in `gh`. It asks `gh` again every minute while it is working, so signing in again or signing out needs no restart. If `gh` has no sign-in for one of [several accounts](#several-accounts), the others keep working.

This token can do whatever `gh` can: read and write every repository your login can reach. A fine-grained token can be limited to some of them.

### Settings

Set either `me` or `accounts`, not both. Everything else is optional.

| Setting | Default | Meaning |
|---|---|---|
| `me` | | Your GitHub login. |
| `token` | | `gh` to use [the GitHub CLI's sign-in](#signing-in-with-gh) for `me`, or the name of a token you added. Left out, the token is `github_token`. |
| `accounts` | | Several accounts, used in place of `me`. See [Several accounts](#several-accounts). |
| `watch` | all three | Which searches run: `own_prs` (your pull requests and what happens on them), `review_requested` (open pull requests waiting for your review) and `assigned` (open issues and pull requests assigned to you). |
| `repos` | every repository the token can see | Limits those searches to these `owner/name` repositories. |
| `issue_repos` | none | Repositories whose open issues **all** come in, whoever has them. See [GitHub Issues as a tracker](#github-issues-as-a-tracker). |
| `ignore_authors` | none | Logins to ignore, exact or with `*`, such as `dependabot[bot]` or `*[bot]`. Covers who opened a pull request or issue, and who commented or reviewed. Anything a job tracks still reports. |
| `own_pr_events` | all | What to tell you about your own pull requests: any of `commented`, `reviewed`, `checks_failed`, `merged`, `closed`, `opened`, `review_requested`. |
| `api_url` | `https://api.github.com` | The API address, for GitHub Enterprise Server. |
| `allow_default_branch_push` | `false` | Lets a push action you approve go to the repository's default branch. |

Your own comments and reviews never raise an event. To hear only about your own pull requests, and ignore bots:

```yaml
plugins:
  integration-github:
    me: your-login
    watch: [own_prs]
    ignore_authors: ["*[bot]"]
    own_pr_events: [commented, reviewed, checks_failed, merged, closed]
```

When a search stops finding something, for example because the issue was closed or its author is now ignored, the item leaves **To triage** by itself. If you switch a search off, what it already brought in stays until you dismiss it. A dismissed item comes back when a search finds it for a new reason, such as the issue being assigned to you.

A `review` job finishes by itself when its pull request is merged (as completed) or closed (as cancelled), unless an agent is still working on it.

### GitHub Issues as a tracker

There are two ways to use issues:

- **Only the ones assigned to you.** Nothing to set: the `assigned` search does this. Assign yourself an issue when you want it on the board.
- **All open issues of a repository.** List it in `issue_repos`:

  ```yaml
  plugins:
    integration-github:
      me: your-login
      issue_repos: [example-org/app]
  ```

  This suits repositories with fewer than 1,000 open issues, because GitHub's search returns no more than that.

A card for an issue shows its state, who has it, and whether it is blocked (it has a label with the word "blocked"). A [project](user-guide.md#jobs) can follow issues without a card for each: set its `watch` to `{"system": "github"}` for the sub-issues of its main issue, or add a `query` such as `repo:example-org/app label:bug is:open`.

### Several accounts

When some repositories need a different login or token, such as an organisation's, list `accounts` in place of `me`:

```yaml
plugins:
  integration-github:
    accounts:
      - { me: your-work-login, owners: [example-org], token: gh }
      - { me: your-login, owners: ["*"], token: personal }
```

- `owners` are the repository owners an account is for, exact or with `*`. An entry can also be one repository, such as `example-org/app`. A repository uses the first account that matches, or the first in the list when none does.
- `token` is `gh`, for [the GitHub CLI's sign-in](#signing-in-with-gh) of that login, or the name of a token. Add as many tokens as you need under **Secrets** on the plugin's form: give each a name, such as `personal`, in lowercase letters, digits and `_`. From a terminal, `plexus secret set github_token_personal` does the same.
- A token that an account uses cannot be removed until you change the account.
- The older `token_secret`, with `github_token`, `github_token_2` or `github_token_3`, still works.
- `me` can be the same login in both, when only the token differs.

Each account runs its own searches. If one fails, the others still report.

### Actions

| Action | Target | Content | Default |
|---|---|---|---|
| `push` | `{repo, branch, worktree}` | Empty. Never forced. | `direct` |
| `pr.create` | `{repo, head, base}` | `# <title>` on the first line, then the description. As `direct`, it also covers editing the pull request. | `direct` |
| `ci.rerun` | `{repo, run_id, branch}` | One line saying why. The run must have finished without success. | `direct` |
| `comment` | `{repo, number}` | The comment. | `ask` |
| `review` | `{repo, number, event}` | The review. | `ask` |
| `pr.merge` | `{repo, number, base, head_sha}`, and optionally `method` (`squash`, `merge` or `rebase`; `squash` if left out) and `delete_branch` | Empty | `ask` |
| `issue.create` | `{repo}` | `{title, body, labels, assignees}`; only `title` is required | `ask` |
| `issue.edit` | `{repo, number}` | Any of those four. `labels` and `assignees` replace the ones it has. | `ask` |
| `issue.close` | `{repo, number, reason}`; `reason` is `completed` or `not_planned` | Empty | `ask` |
| `issue.reopen` | `{repo, number}` | Empty | `ask` |

A merge is refused, both when it is drafted and when you approve it, unless the pull request is open and not a draft, still has the same last commit, merges into `base`, and has passed every check. A label must already exist in the repository.

## Jira

`integration-jira` works with Jira Cloud and Jira Data Center. It shows a ticket's title and state on cards, brings in tickets assigned to you, and tells you when a ticket one of your jobs tracks is reassigned, changes status or gets a comment from someone else.

### Token

Store it as `tracker_token`:

- **Jira Cloud** (`auth: basic`): an API token from your Atlassian account. `me` must be your email address.
- **Jira Data Center** (`auth: bearer`): a personal access token.

### Settings

| Setting | Default | Meaning |
|---|---|---|
| `base_url` | required | Your Jira address, such as `https://example.atlassian.net`. |
| `me` | required | Your email address (Cloud) or account id. |
| `projects` | required | Project keys, such as `[ABC, DEF]`. Only keys of these projects are recognised in text, so `UTF-8` is not taken for a ticket. |
| `auth` | `basic` | `basic` for Jira Cloud, `bearer` for Data Center. |
| `assigned_query` | `assignee = currentUser() AND statusCategory != Done` | The JQL that decides which tickets come in. |

```yaml
plugins:
  integration-jira:
    base_url: https://example.atlassian.net
    me: you@example.com
    projects: [ABC, DEF]
    assigned_query: "assignee = currentUser() AND sprint in openSprints() AND statusCategory != Done"
```

A [project](user-guide.md#jobs) can follow the tickets of an epic, or the result of a JQL query, without a card for each.

### Actions

All of them ask you first.

| Action | Target | Content |
|---|---|---|
| `comment.add` | `{key}` | The comment |
| `issue.transition` | `{key, to}`: the ticket and the name of the transition in its workflow | A comment, or empty |
| `issue.edit` | `{key}` | Any of `summary`, `description`, `labels`, `assignee` (an account id), `parent` and `fields` |
| `issue.create` | `{project, type}`, and optionally `parent` | `summary`, and any of `description`, `labels`, `assignee` and `fields` |
| `issue.link` | `{type, inward, outward}` | Empty |

Text is written in Markdown and converted for Jira Cloud, checklists included. A document in Atlassian's own format (ADF) is sent as it is. `fields` sets custom fields by their id, such as `{"customfield_10010": {"id": "10123"}}`.

## Confluence

`integration-confluence` publishes Confluence Cloud pages. It brings nothing in.

### Token

It uses the same Atlassian API token as Jira, stored as `tracker_token`. If Jira already has it, there is nothing to set.

### Settings

| Setting | Default | Meaning |
|---|---|---|
| `base_url` | required | Your Atlassian site, without `/wiki`. |
| `me` | required | Your Atlassian email address. |

```yaml
plugins:
  integration-confluence:
    base_url: https://example.atlassian.net
    me: you@example.com
```

### Actions

Both ask you first. The content is `{title, body, labels}`, with the body in Markdown and `labels` optional.

| Action | Target | Notes |
|---|---|---|
| `page.create` | `{space}`, and optionally `parent` (a page id) | Refused when the space already has a page with that title. |
| `page.update` | `{id}` | Replaces the title and the whole body. Refused if someone has changed the page since the draft. |

Headings, bold and italic, lists, checklists, links, code and tables are kept. Images and attachments are not supported. Labels are added, never removed.

## Slack

`integration-slack` brings in messages that mention you, and every message of channels you choose. **It cannot post yet.** The send policy lists `message.post` and `message.reply` because they are planned, but a draft of either is refused.

There are two ways to give it access. Use one.

### Sign in from the dashboard

This needs a Slack app, your own or one your workspace's admin approved, that allows PKCE and the redirect address `http://127.0.0.1` on any port.

1. On the plugin's settings form, set `oauth_client_id` to the app's client id and save. If the app has a client secret, set `slack_client_secret` too.
2. Press **Sign in**. Your browser opens Slack's own page. Afterwards the form shows who you are signed in as.

Plexus renews the sign-in before it runs out. **Sign out** deletes it.

### Or paste a token

Store a Slack user token as `slack_token`. Plexus uses it as it is and does not renew it. It takes the place of an earlier sign-in.

### Settings

All are optional.

| Setting | Default | Meaning |
|---|---|---|
| `channels` | none | Ids of channels whose messages all come in, such as `C0123456789`. |
| `member_id` | the account you signed in as | Your Slack member id. |
| `backfill_hours` | `0` | Hours of history to read the first time, up to 168. Set it before you enable the plugin. It goes back to 0 afterwards. |
| `oauth_client_id` | | The Slack app used by **Sign in**. |
| `oauth_scopes` | read only | The permissions **Sign in** asks for. |

### What it can see

- With a token that has the `search:read` permission, it finds mentions of you anywhere you can read.
- Without it, it reads the channels you list and up to 100 of your direct and group conversations. A mention in any other channel is missed, and one in a quiet conversation can arrive up to an hour late.

The first check starts from now and brings in no history, unless you set `backfill_hours`. Turning the plugin off and on again starts from now again.

## When an integration does not work

| What you see | What to do |
|---|---|
| `missing_secret` | The token is not set. Set it on the plugin's form, then **Restart**. |
| `config_invalid` | A setting is missing or wrong. The form shows the problem beside the field. |
| A line naming an account, such as `your-login: gh has no sign-in` | Do what it says. The other accounts keep working. The line goes when a later check succeeds. |
| `unauthorized` | The token has expired, or lacks a permission listed above. The rest of the line says which, when the service does. |
| Nothing new arrives | Look at the **Incoming** bar, or `plexus schedule list`, for the last error. |
| Something else | Settings > **Plugins and packages** names the plugin's log file. `plexus doctor` checks everything. |
