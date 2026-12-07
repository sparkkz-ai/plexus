# Commands: policy

Generated from `registry.json` by `tools/render.mjs`. Do not edit. Schemas, examples and common errors are in `registry.json` and `README.md`.

| Command | CLI | Effect, callers | Idempotent | Arguments | Result |
|---|---|---|---|---|---|
| `policy.show` | `plexus policy show` | read: agent, reviewer, user | yes | `outlet`?: string | {outlets, reviewers} |
| `policy.set` | `plexus policy set <outlet>` | user: user | yes | `outlet`?: string<br>`mode`?: Mode<br>`actions`?: object<br>`reviewer`?: string or null<br>`chat_approval`?: boolean<br>`auto_when`?: AutoRule[]<br>`reviewers`?: object | {outlets, reviewers} |

## policy.show

Send policy for every installed integration, and the reviewers.

An integration with no entry in send_policy is shown with mode ask, no overrides, chat_approval false and no auto_when rules.

Errors:

- `not_found`: The outlet does not exist.

Example:

```json
{ "input": { "outlet": "github" }, "output": { "outlets": [ { "outlet": "github", "mode": "ask", "actions": { "push": "review", "comment": "auto" }, "reviewer": "code-reviewer", "chat_approval": false, "auto_when": [ { "name": "push-own-branch", "action": "push", "target": { "repo": [ "example-org/*" ], "branch": [ "iter/*" ] } } ] } ], "reviewers": { "code-reviewer": { "skill": "review-outward", "tier": "deep" } } } }
```

## policy.set

Change an outlet's mode, per-action overrides, reviewer, chat opt-in or auto_when rules, and the named reviewers.

Writes send_policy and reviewers in plexus.yaml in the config folder and commits the config repository. An outlet name is the integration plugin id without its integration- prefix. A change applies to actions submitted afterwards, and to submitted actions through the effective-mode rule (outbox.approve): a submitted action whose effective mode becomes ask gets awaiting user.

Errors:

- `usage`: Neither outlet nor reviewers is given, or an outlet arg is given without outlet.
- `not_found`: The outlet (no installed integration with that id) does not exist.
- `invalid`: An action name in actions or in an auto_when rule is not in the integration's catalog.
- `invalid`: Two auto_when rules have the same name.
- `invalid`: The resulting policy uses review anywhere and reviewer is null or not in reviewers.
- `invalid`: A reviewer's skill is not found by the layer resolver.
- `conflict`: A removed reviewer is named by an outlet; details.outlets lists them.

Example:

```json
{ "input": { "outlet": "github", "actions": { "comment": "auto" }, "reviewers": { "code-reviewer": { "skill": "review-outward", "tier": "deep" } } }, "output": "(outlets and reviewers, as policy.show)" }
```

