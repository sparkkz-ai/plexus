# Config proposals

Agents cannot write the config folder. An agent changes configuration by writing the proposed files into its workspace and calling `config.propose`. The server validates the proposal and records the hashes of the files, and the user applies or rejects it. Proposals of the `custom` tier may be applied by policy instead. The file layout and validation rules are in the data specification (`documents.md` section 13); this file gives the state machine.

## Proposal folder

| Proposer | Folder | `run` |
|---|---|---|
| A session with a run (worker) | `jobs/<job-id>/runs/<run-id>/work/proposals/<name>/` | the run |
| A coordinator session with no run (job orchestrator; the orchestrator names a job with `job`) | `jobs/<job-id>/notes/proposals/<name>/` | null |

`<name>` is a slug chosen by the session, unique in the run (or, without a run, in the job). Inside, each file sits at the path it would have in the config folder, for example `work/proposals/review-tone/custom/fragments/review-tone.md`. Each file adds a config file or replaces it whole; a proposal cannot delete a file. The session writes these files with ordinary file tools (zones.md). The folder stays after the decision as the record.

## Tiers

| Tier | A proposal is in it when it contains | Applied by |
|---|---|---|
| `protected` | `plexus.yaml` (send policy and approval modes, reviewers, plugins, packages, retention, `proposals.custom`), or `custom/ui/tokens.css` | The user, always. No setting changes this. |
| `custom` | Only `config/settings.yaml`, `config/profile.md`, and files under `custom/skills/`, `custom/fragments/`, `custom/overlays/` and `custom/job-types/` | `proposals.custom`: `ask` (default) as for protected; `auto` applies at once. |

A proposal with one protected file is protected as a whole. Agent permission rules come only from the core and enabled packages, so they change only through `plexus.yaml`. Credentials are never files, so no proposal can carry one. A change to a protected section, or any overlay of the fragment `core/rules`, is refused at propose time.

## States

```
                     config.propose [valid, tier custom, proposals.custom: auto]
 (none) -----------------------------------------------------------------------> applied
   |
   | config.propose [valid, otherwise]
   v
 proposed --config.applyProposal (user) [confirm ok, hashes unchanged]--> applied
   |
   +--config.rejectProposal (user)--> rejected
```

`applied` and `rejected` are terminal. A name already used in the run (or job) is refused `conflict`; to revise a proposal the session writes a new folder under a new name and proposes that.

## Commands

| Command | Effect | Rule |
|---|---|---|
| `config.propose {name, reason, job?, run?}` | local | Validates every file (data `documents.md` section 13, rules 1–4) and refuses `invalid` with `details.errors` if any fails; nothing is stored. Otherwise inserts the proposal with its tier and, per file, the SHA-256 of the proposed content and of the config file it replaces (null for a new file). `job` and `run` default to the caller session's. |
| `config.applyProposal {id, confirm}` | user | From `proposed`. `confirm` must equal the proposal's `sha256`, else `conflict` with `details.current`. Each proposed file and each config file it replaces must still have its recorded hash, else `conflict` with `details.paths`; the state stays `proposed` and the agent proposes again. |
| `config.rejectProposal {id, note}` | user | From `proposed`. |
| `config.listProposals {state?, job?, id?, name?}` | read | Default state `proposed`. |

Because the hashes bind the content, the user applies exactly the files the diff showed. A session that edits a proposed file after proposing makes the proposal unappliable.

## Applying

Applying, by the user or by policy, is one command step:

1. Recheck the recorded hashes (above).
2. Copy each proposed file into the config folder (atomic writes).
3. Add one `custom/CHANGES.md` entry per file under `custom/`, with the proposal's reason.
4. Set the proposal to `applied` with `decision {by, via, at, note}` (`by: user` with `via` from the transport, or `by: policy, via: auto`); record `proposal.state`, and `config.changed` or `policy.changed` for the keys changed.
5. Commit the config repository once, the message naming the proposal, job and run; store the commit id.
6. Changes that need a restart (plugins, packages) take effect as the matching user commands would.

In `auto`, `config.propose` returns with state `applied`; the user reviews the commit afterwards. A failure in steps 2–4 restores the files written in step 2 and leaves the proposal `proposed`.

## Messages

On `applied` and `rejected`, the server sends a `notice` with `data: {proposal, state, note?}` and `job` and `run` set to the proposing session's box; if that session has ended, to `role:job_orchestrator:<job>`, else `role:orchestrator`. A `proposed` proposal appears in needs-you as kind `proposal` (needs-you.md); the dashboard and tray show the diff of each file.

## Events

`proposal.state {proposal_id, name, from, to, tier, reason, commit?}`, with `from` null on creation.

## Acceptance scenarios

CP-01. Given session S writes `work/proposals/rn/custom/skills/rn/SKILL.md` and calls `config.propose {name: rn, reason: …}`, then the proposal is `proposed`, tier `custom`, the config folder is unchanged, and a `proposal` needs-you item exists.
CP-02. Given a `proposed` proposal, when the user applies it with its `sha256`, then the skill is in the config folder, one config commit exists, `custom/CHANGES.md` has one entry, the state is `applied`, and S's box has a `notice`.
CP-03. Given a `proposed` proposal, when S edits the proposed file and the user applies, then the apply is refused `conflict` with `details.paths` and the state stays `proposed`.
CP-04. Given a `proposed` proposal, when the user edits the config file it replaces and then applies, then the apply is refused `conflict` with `details.paths`.
CP-05. Given an apply with a stale `confirm`, then it is refused `conflict` with `details.current`.
CP-06. Given a proposal containing `plexus.yaml`, when `proposals.custom` is `auto`, then it is `proposed` with tier `protected`.
CP-07. Given a proposal containing only `custom/ui/tokens.css`, then its tier is `protected`; given one containing `custom/ui/card.js`, then `config.propose` fails with `invalid`.
CP-08. Given `proposals.custom: auto` and a proposal of one fragment, then `config.propose` returns state `applied` with `decision {by: policy, via: auto}` and a commit id.
CP-09. Given a proposal that changes a protected Rules section of an overlay, then `config.propose` is refused `invalid` and nothing is stored.
CP-10. Given `config.rejectProposal` with a note, then the state is `rejected` and S's box has a `notice` with the note.
CP-11. Given a proposal named `rn` in run 3, when S proposes `rn` again in run 3, then it is refused `conflict`.
CP-12. Given session S, when it calls `config.applyProposal` or `config.rejectProposal`, then each is refused `forbidden`.
CP-13. Given a job orchestrator with no run, when it writes `jobs/<job>/notes/proposals/tone/config/profile.md` and calls `config.propose {name: tone, reason: …}`, then the proposal is `proposed` with `run` null.
CP-14. Given a proposal path outside the allowed paths (for example `config/local.yaml`), then `config.propose` is refused `invalid`.
CP-15. Given a proposal of `custom/overlays/fragments/core-rules.md` targeting `core/rules` in `extend` mode with one `add` operation of a new heading, then `config.propose` is refused `invalid` and nothing is stored.
