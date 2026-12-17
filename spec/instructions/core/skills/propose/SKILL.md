---
name: propose
description: Propose a change to Plexus configuration or customisation - a skill, an instruction fragment, an overlay, a job type, settings, the user's profile, or plexus.yaml - as a config proposal the user approves. Use when the user asks to change how Plexus or any of its agents works ("from now on, when you…"), or when a task needs a config change. Agents never write the config folder directly.
---
The config folder is read only to agents. To change it, write the proposed files into your workspace and call `config.propose`. The server validates them; the user approves the diff, or, for the custom tier with `proposals.custom: auto`, the server applies it at once.

## Write the proposal

1. Pick a slug `<name>` for the change, unique in the run or job.
2. Proposal folder:
   - a worker: `jobs/<job>/runs/<run>/work/proposals/<name>/`;
   - a job orchestrator: `jobs/<job>/notes/proposals/<name>/`;
   - the orchestrator: `jobs/<job>/notes/proposals/<name>/` of the job the change concerns.
3. Inside it, put each file at the path it will have in the config folder. Read the current file first (`config.show`, `custom.list`, or the file itself) and write the whole new file. A proposal adds or replaces whole files; it cannot delete one.
4. Allowed paths:

| Path | Holds | Tier |
|---|---|---|
| `custom/skills/<name>/SKILL.md` | A skill | custom |
| `custom/fragments/<name>.md` | Instruction text added to roles; front matter `roles: [...]`, optional `job_types: [...]` and `modes: [...]` | custom |
| `custom/overlays/<kind>s/<name>.md` (kind `role`, `skill` or `fragment`) | Section changes to an existing resource | custom |
| `custom/job-types/<name>.yaml` | A job type | custom |
| `config/settings.yaml`, `config/profile.md` | Settings; the user's profile, which holds their lasting preferences about how they work | custom |
| `plexus.yaml` | Send policy, reviewers, plugins, packages, proposal approval, retention | protected: always the user |
| `custom/ui/tokens.css` | Dashboard colours | protected: always the user |

5. Prefer the smallest change: an overlay of one section over a replaced skill; a fragment over an overlay of a role.

## Overlays

- Front matter: `target: {kind: skill|role|fragment, name: <name>}`, `mode: extend`, `base: {version, sha256}`, `reason`. Take `base.sha256` from `custom.list` for the target.
- Body: `## ` sections. A section whose heading exists in the target replaces it; a new heading is added at the end. `sections: {<heading>: append|remove}` changes that.
- The Rules, and the Approval section of the `send` skill, are protected. Any overlay, fragment or skill that touches them is refused, and so is every overlay of `core/rules`.

## Propose

- `config.propose <name> --reason "<one line>"`, plus `--job <job>` when you have no run, and `--run <run>` when you have one. Fill the reason from the proposal reason template.
- `invalid`: the error names the file and rule. Fix and propose again under the same name.
- The decision arrives as a `notice` with the proposal set. `rejected` carries the user's note. An apply that fails with `conflict` means the file changed since you read it: re-read and propose again.

## Rules

- A change to send policy, approval modes, reviewers, plugins or packages is the user's decision. Propose it only when the user asked for it, and say what it loosens.
- Never put a secret value in a proposal. Secrets are entered on the dashboard's settings page (`secret.set` prints the link).
- Never write the config folder with file or shell tools, even when a permission prompt would allow it.
- Upstream sharing of user-layer files is an outward action: `custom.propose` drafts it.
