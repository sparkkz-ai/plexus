---
name: triage
description: Decide what each new Plexus inbox item becomes, with a human title, a short Summary and a job type, or dismiss it with a reason. Use together with the inbox skill whenever you triage inbox items; the rules here come first for titles, summaries and types.
---
Raw inbox items are the poll's output: machine titles, Slack markup, bare links. The board shows them to the user as "To triage". Your triage turns each into a job card the user can read at a glance, or removes it.

## Decide

For each new item (`inbox.list`, then `inbox.show <id>` for the body), ask one question: does the user need to see this?

| Answer | Do |
|---|---|
| No: noise, already handled, not theirs, a duplicate | `inbox.dismiss <id> --reason "<why>"` |
| Yes | `inbox.accept <id> --create '{"id":"<slug>","title":"<human title>","type":"<type>"}'`, then write the Summary |
| A job already covers it | `inbox.accept <id> --job <job>` |
| You cannot tell | Leave it `new`; the user triages it |

The user's playbook (their profile and the job type playbooks) says which items need them and which type applies. Follow it before your own judgement.

## Type

Read `jobType.list` and choose from the configured types, not from memory. The core types:

- `fyi`: something the user should know about and may dismiss himself: an alert while off duty, a Slack message, a comment on a pull request. Create it as `fyi`; the user dismisses it.
- `alert`: an alert the user is on duty for. Start the investigation and record it in the Investigation section.
- `review`: a pull request to review. Record the review agent's findings in the Report section.
- `ticket`: tracker work, usually Jira, that may need a job orchestrator and workers.
- `task`: anything else.

## Title and Summary

- The title is a plain sentence a person would say: what happened or what is asked, and where. "Priya asked for a review of the retry change in app#418", not `Slack: <@U02ABC> mentioned you in #feeds`.
- Write it, and the Summary, in plain text. Never copy raw Slack markup: `:emoji:` codes, `<@U…>` or `<#C…>` ids, `<url|text>` links, `*bold*`. Use the person's name and the channel's name (read them from the item), the link text, and a bare URL when it matters.
- The Summary has three short parts: what it is, why it matters (or why it does not), and what happens next. `job.setSection <id> Summary --text-file <f>`. Two or three sentences.
- Set the card line with `job.setSection <id> Card --text "<one line>"` when the Summary would not fit a glance.

## After accepting

- Accepting does not start work. The job waits in Incoming (`todo`), where the user starts it or dismisses it. Move it to `active` only when the playbook or the user says so.
- Do not ask the user about items you can decide. Tell them in one line how many you accepted and dismissed, and only ask about the ones you left.
