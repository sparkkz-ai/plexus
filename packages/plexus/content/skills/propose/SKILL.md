---
name: propose
description: Propose a change to Plexus configuration or customisation - a skill, a role's instructions, an instruction fragment, a job type, settings, the user's profile, or plexus.yaml - as a config proposal the user approves. Use when the user asks to change how Plexus or any of its agents works ("from now on, when you…"), or when a task needs a config change. Agents never write the config folder directly.
---
The config folder is read only to agents. To change it, edit a copy in your workspace and propose the result. The server validates it; the user approves the diff, or, for the custom tier with `proposals.custom: auto`, the server applies it at once. Any setting can be changed this way: propose it, do not ask the user to edit a file.

## Write the proposal

1. Pick a slug `<name>` for the change, unique in the run or job.
2. `config.edit <name>` copies the config folder into your proposal folder and returns its path. Add `--job <job>` when you have no job of your own. The folder is:
   - a worker: `jobs/<job>/runs/<run>/work/proposals/<name>/`;
   - an orchestrator: `jobs/<job>/notes/proposals/<name>/`.
3. Edit the files there with your file tools. Change only what the request needs; delete a file to have it deleted; leave the rest as it is.
4. What the files are:

| Path | Holds | Tier |
|---|---|---|
| `custom/skills/<name>/SKILL.md` | A skill: a new one, or the whole text of a built-in one of that name | custom |
| `custom/roles/<role>.md` (`orchestrator`, `job_orchestrator`, `worker`, `poll`) | The whole text of a built-in role | custom |
| `custom/fragments/<name>.md` | Instruction text added to roles; front matter `roles: [...]`, optional `job_types: [...]` and `modes: [...]` | custom |
| `custom/job-types/<name>.yaml` | A job type | custom |
| `config/settings.yaml`, `config/profile.md` | Settings; the user's profile, which holds their lasting preferences about how they work | custom |
| `plexus.yaml` | Send policy, plugins, packages, proposal approval, retention | protected: always the user |
| `custom/themes.yaml` | The user's dashboard themes: by id, `name`, `parent` (`light`, `dark`, `blueprint`, `aubergine`, `fern`) and `colours`, quoted, that differ from it. Saving says what is wrong | protected: always the user |

5. To add instructions, prefer a fragment: it stays small and keeps getting built-in updates.

## Change a built-in skill or role

- `custom.list <name>` returns the built-in text as `text`. Copy the whole of it into the file named above, front matter included, and change only what the request needs: your file replaces the built-in one completely. If the user already has a version, change that one.
- Keep protected sections exactly as they are: the Approval section of the `send` skill. Do not add a `## Approval` or `## Rules` section anywhere. A file that breaks this is refused. The Rules themselves and other built-in fragments cannot be replaced.
- When the built-in text changes later, the user is told and keeps their version until someone updates it.

## Propose

- `config.propose <name> --reason "<one line>"`, plus `--job <job>` when you have no run, and `--run <run>` when you have one. Fill the reason from the proposal reason template.
- `invalid`: the error names the file and rule. Fix and propose again under the same name.
- The decision arrives as a `notice` with the proposal set. `rejected` carries the user's note. `changed since`, or an apply that fails with `conflict`, means the config file changed after you copied it: `config.edit` under a new name and redo the change.

## Rules

- A change to send policy, approval modes, plugins or packages is the user's decision. Propose it only when the user asked for it, and say what it loosens.
- Never put a secret value in a proposal. Secrets are entered on the dashboard's settings page (`secret.set` prints the link).
- Never write the config folder with file or shell tools, even when a permission prompt would allow it.
- Upstream sharing of user-layer files is an outward action: `custom.propose` drafts it.
