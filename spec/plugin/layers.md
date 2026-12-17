# Customisation layers and overlays

The layer resolver builds role text, skills, job types and dashboard contributions from three kinds of layer, and checks every overlay. It is an internal server module. Schema for overlay front matter: `schemas/overlay.schema.json`.

## 1. Layers and resources

Layer order, lowest first:

1. **core**: shipped in the `plexus` package, with the core manifest.
2. **packages**: first-party packages whose plugins are in `plugins:` (in that order), then installed packages in `packages:` order.
3. **user**: `custom/` in the config folder (data spec, `documents.md` section 12).

| Kind | Identity | Contributed by | Higher layer may |
|---|---|---|---|
| role | role id (`orchestrator`, `job_orchestrator`, `worker`, `poll`, `reviewer`) | core only | overlay |
| skill | skill name | any | add, shadow (replace whole), overlay |
| fragment | `<layer>/<file stem>`, where `<layer>` is `core`, a package id or `user` | any | add, overlay |
| job type | type name | any | add, shadow |
| dashboard contribution | `(type, kind, label or module)` | packages | add |
| dashboard tokens | `ui/tokens.css` | packages, user (`custom/ui/tokens.css`) | override tokens (dashboard.md 2) |

User layer layout:

```
custom/
  skills/<name>/SKILL.md
  fragments/<stem>.md           front matter: roles: [worker, …]; optional job_types: […], modes: […]
  overlays/<kinds>/<name>.md    <kinds>: roles, skills, fragments; "/" in a fragment name becomes "--":
                                overlays/fragments/example-team-pack--review-rules.md
  job-types/<type>.yaml
  ui/tokens.css
  CHANGES.md
```

### 1.1 Resolution

- **Skills, job types:** the highest layer that defines a name wins; the lower definition is not used. Doctor lists each shadowing as information.
- **Fragments:** all are kept. Order in a role's text: layer order, then manifest order within a package, then file name order in `custom/fragments/`. A fragment is kept in the resolution whatever its conditions; the assembler decides per session whether it loads (instructions README 2.2). Conditions are `roles` (required), `job_types` (job type names) and `modes` (`standard`, `interactive`, `yolo`); the last two are optional, and a fragment without them applies to any job type or mode. A `job_types` name that no layer defines (and is not `task`) is a doctor warning; an unknown `modes` value is a schema error.
- **Overlays** apply after the base resource is chosen, in layer order, and within the user layer in file name order. Each overlay applies to the output of the previous one.
- A package or user resource that would shadow a role is refused (doctor error); roles change only by overlay.

## 2. Overlays

### 2.1 Section model

The resolver parses a Markdown resource into:

- front matter (YAML between `---` lines at the top), if any;
- the preamble: everything before the first section;
- sections: a section starts at a line matching `^## (.+?)\s*$` outside a fenced code block and runs to the next such line or the end of the file. Its heading is the captured text. Setext level-2 headings and headings with a closing `#` sequence are also section headings. Deeper headings (`###`) belong to the enclosing section.

Line endings are normalised to LF before parsing and hashing.

### 2.2 Modes and operations

An overlay file is front matter (schema) plus a body of `## ` sections.

| Mode | Effect |
|---|---|
| `extend` | Each operation changes one section of the target |
| `replace` | The overlay body replaces the target's preamble and all sections. The target's front matter is kept |

In `extend` mode, operations come from `sections:` (heading → operation) and from the body:

| Operation | Needs body section | Effect | If the heading is missing from the target |
|---|---|---|---|
| `replace` | yes | Section content replaced by the overlay's | Skipped; reported |
| `append` | yes | Overlay content added at the end of the section | Skipped; reported |
| `remove` | no | Section deleted | Skipped; reported |
| `add` | yes | New section appended at the end of the resource | Applied |

A body section not listed in `sections:` is `replace` if its heading exists in the target and `add` otherwise. `add` with a heading that already exists is skipped and reported. An overlay whose target has two sections with the same heading is invalid for that heading. Operations are independent: a skipped operation does not stop the others. A body section under a heading listed as `remove` is ignored.

`description:` in an overlay replaces the target skill's front matter `description`. No other front matter is changeable.

### 2.3 Base hash and drift

`base.sha256` is the SHA-256 of the content the overlay applies to (section 1.1), as UTF-8 with LF endings, front matter included. `base.version` is the version of the layer that supplied it. The overlay's author writes both.

- At each resolve, the resolver compares the current input's hash with `base.sha256`. A mismatch marks the overlay **drifted**. A drifted overlay is still applied.
- Doctor (check `overlays`) reports each drifted overlay as "target changed since overlay base", and each heading the overlay names that the target no longer has as "heading no longer exists". `custom.list` returns the same facts as `base_current` and `missing_headings`.
- An overlay whose target does not exist after resolution is invalid; doctor (check `overlays`) reports it as an error.
- `custom.list` returns each resource's current input hash as its `sha256`, so an author writes `base.sha256` from it.
- To accept a changed target, the overlay's `base` is set to the target's current version and hash, by the user in the config folder or by a config proposal (section 5).

### 2.4 Worked example

Target: core skill `send`, version 1.0.3:

```markdown
---
name: send
description: Draft and submit outward actions.
---
Use the outbox for anything others will see.
## Drafting a PR
Write a title and a body.
## Approval
(protected)
## Notes
Old note.
```

Overlay `custom/overlays/skills/send.md`:

```markdown
---
target: {kind: skill, name: send}
mode: extend
base: {version: 1.0.3, sha256: 4be0…}
sections: {Drafting a PR: replace, Notes: remove}
reason: Always link the job card in PR descriptions
---
## Drafting a PR
Write a title and a body. End the body with a link to the job card.
## Checklist
- Tests pass.
```

Result: `Drafting a PR` replaced, `Notes` removed, `Checklist` added at the end, `Approval` unchanged. If core 1.0.4 renames `Drafting a PR` to `Pull requests`, the overlay is drifted and doctor reports "heading no longer exists: Drafting a PR". The `replace` is skipped and reported, while `remove` and `add` still apply.

## 3. Protected sections

The core manifest's `protected` lists `(kind, name, heading)` entries; `name: "*"` matches every resource of that kind. The design names two: the Rules and the approval section of the send skill. The core instruction text unit gives the exact entries.

| # | Rule |
|---|---|
| L1 | An overlay with any operation on a protected heading is invalid as a whole and not applied |
| L2 | An overlay in `replace` mode whose target has a protected section is invalid |
| L3 | A skill or job type that would shadow a resource with a protected section is refused; the lower one is used |
| L4 | An `add` operation or a fragment containing a section whose heading equals a protected heading is invalid. Headings are compared after trimming, collapsing internal whitespace and case-folding |
| L5 | After resolution, each protected section's text must equal the core's byte for byte; otherwise the resolver fails and the server refuses to assemble that role's text |
| L6 | An overlay whose target is the fragment `core/rules` is invalid as a whole, whatever its mode and operations, so no text can be added to or after the Rules |

Invalid overlays are refused when proposed (`config.propose`), when a package is added, and at load. Doctor reports any found on disk.

## 4. Config merge

The data spec owns the settings layers, the environment variable form and the merge rules (`config.md` section 1). This unit adds:

- Each plugin's config schema (the plugin's own `config_schema`, else the package's) validates `plugins.<plugin id>` after merging. Its `default` values form the package layer of the merge.
- `init.config` is that validated subtree. A value that fails it is reported as the data spec says, with its JSON Pointer and the layer it came from.
- Keys under `plugins.` for a plugin that is neither in an installed package nor in an enabled first-party package are a doctor warning.
- Secrets are never config values. A schema property whose name ends `_token`, `_secret`, `_password` or `_key` is a manifest validation error (M8) unless it holds a secret name and the schema marks it `"x-secret-name": true`.

## 5. Changes to the user layer

The config folder is zone 1: agents read it and never write it (runtime.md 4.1). An agent changes `custom/` only with a config proposal: it writes the proposed files into its workspace, in a folder that mirrors the config layout (`jobs/<job>/runs/<run>/work/proposals/<proposal-id>/custom/…`), and calls `config.propose` (data spec, `documents.md` section 13; API spec, `config.propose`).

At `config.propose`, the server runs the layer resolver over the config folder as it would be after the proposal. A proposal fails with `invalid` when any overlay, fragment, skill or job type in it fails rules L1 to L5, the section model or its schema.

| Kind under `custom/` | Approval |
|---|---|
| `ui/` | Always the user, with the user credential. No setting changes this, because the file runs in the dashboard page |
| `skills/`, `fragments/`, `overlays/`, `job-types/` | The setting `proposals.custom`: `ask` (default) waits for the user; `auto` applies at once and the user reviews the commit afterwards |

On apply, the server writes the files into the config folder, adds one `custom/CHANGES.md` entry per file with the proposal's reason, commits the config repository, and the resolver reloads.
