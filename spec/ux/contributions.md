# Dashboard contribution points

The design defines two contribution types in an extension package's `dashboard` list: `cardRenderer` and `action`. The plugin specification (`plugin/dashboard.md`) owns the manifest fields and the module contract. This file specifies how the page loads and uses them.

Contributions only draw. A renderer receives a card model and returns DOM nodes; it has no way to call a command. An `action` binds one command that the page calls when the user chooses it. The core always draws the approval view, the proposal view and the install preview, so a package cannot change what the user sees when approving.

## 1. Loading

1. On load, the page reads `contributions` from `board.show`: the resolved list of enabled packages' `dashboard` entries. Each entry is the manifest contribution object plus `package` (the package id) and, for a `cardRenderer`, `url` (`/ext/<package>/<module>`). The server lists entries lowest layer first, so on equal specificity the later entry wins. Entries of a disabled or removed package are absent.
2. For each `cardRenderer`, the page imports its module (`/ext/<package id>/<module path>`) with dynamic `import()`. Imports run in parallel; the board renders with core renderers first and re-renders cards when their module arrives.
3. A module that fails to import is skipped. The page logs the error to the console, and Settings > Plugins shows "Renderer <module> from <package> failed to load: <message>".
4. The server serves `/ext/` and `/custom/ui/tokens.css` as the API spec's `http.md` section 1 says, which also gives the order in which the page links the token sheets.
5. A package's renderer modules are listed in its install preview (`settings.md` §1.2). The user sees each module path before the package is installed.

## 2. cardRenderer

### 2.1 Matching

A renderer's `kind` is compared with the card's `kind` by the plugin specification's grammar (`<type>` or `job:<type>` for job cards, `inbox:<system>[/<item kind>]`, `action:<integration>[/<action>]`, `ref:<system>/<ref kind>` for ref chips). The most specific match wins (`x/y` before `x`); between packages with equal specificity, the higher layer wins (`plugin/dashboard.md` section 1).

A renderer may not apply to the approval view or the proposal view. For cards of kind `action:*`, a contributed renderer replaces the tile only; the approval view (`inbox-outbox.md` §3) is always drawn by the core, so the target, content, hash and buttons cannot be changed by a package.

### 2.2 Module API

```js
// ui/review-card.js — served at /ext/example-team-pack/ui/review-card.js
export function tile(model, ui) {
  const pr = model.refs.find(r => r.role === "primary");
  return ui.h("div", {class: "review-tile"},
    ui.h("strong", {}, model.title),
    ui.h("span", {class: "chip", style: `color: ${ui.token("info")}`}, pr ? pr.id : "no PR"),
    ui.h("small", {}, model.tile));
}

export function popup(model, ui) {
  return ui.h("section", {},
    ui.h("h3", {}, "Review"),
    ui.h("p", {}, model.ext["integration-github"]?.review_summary ?? "No summary yet"));
}
```

| Export | Required | Called with | Returns |
|---|---|---|---|
| `tile(model, ui)` | for kinds other than `ref:` | The card model (`schemas/card-model.schema.json`) | A DOM `Node`. It replaces the tile's inner content; the page keeps the tile's frame, focus handling, attention border, drag behaviour and `⋯` menu |
| `popup(model, ui)` | no | The card model | A DOM `Node`. It replaces the popup body below the header and action row; the header, action row, attention and pending rows, the at-a-glance part (`board.md` §3.2), and the Sessions, Outbox, Runs and Files parts stay core |
| `chip(model, ui)` | for `ref:` kinds | A copy of the card model whose `refs` holds only the ref being drawn | A DOM `Node` shown in place of the core chip for that ref |

Rules:

- Functions must be synchronous. A function that throws, returns something other than a `Node`, or takes longer than 50 ms is treated as failed for that card: the page draws the core renderer, adds a `⚠` marker with title "Renderer error: <message>", and logs the error. One failing card does not affect others.
- Functions are called again on every model change; they must not keep state between calls.
- The model is a frozen copy; changes to it have no effect. All model text is untrusted: a renderer builds nodes with `ui.h` or `document.createElement` and sets text with `textContent`, never `innerHTML`. The page refuses attributes that start with `on` in `ui.h`.
- A renderer runs in the page with the user's cookie. This is a convention that cannot be enforced in v1: a package is code the user installed (design, Out of scope), and the install preview lists each renderer module so that the user chooses to trust it. A renderer must not call `fetch` or open connections.

### 2.3 The `ui` argument

| Member | Signature | Behaviour |
|---|---|---|
| `h` | `(tag, attrs?, ...children) → Element` | Creates an element. String children become text nodes. Attributes starting with `on` are refused. |
| `token` | `(name) → string` | `var(--px-<name>)` for a colour token of `README.md` §13 |
| `link` | `(ref) → Element` | An anchor for a ref `{system, kind, id}`, to the `url` from `ref.get` when known, else the ref id as plain text |

There is no `invoke`, `open`, `toast` or `fetch` member. A renderer cannot call a command.

## 3. action

### 3.1 Manifest fields

```yaml
dashboard:
  - type: action
    kind: review
    label: Re-review
    command: run.create
    params:
      job: {$from: /id}
      brief: {$ask: "What should the reviewer look at?", multiline: true}
    confirm: false
  - type: action
    kind: job:review
    label: Wait for author
    command: job.move
    params:
      id: {$from: /id}
      status: waiting
      waiting_on: PR author
    confirm: true
```

| Field | Required | Meaning |
|---|---|---|
| `kind` | yes | Matched as in §2.1; the action is offered on every card that matches, not only the most specific |
| `label` | yes | Menu text, at most 40 characters |
| `command` | yes | A registry command name |
| `params` | no | The command's arguments. A value is a literal, `{$from: <JSON Pointer>}` read from the card model, or `{$ask: <label>, multiline?}` asked from the user |
| `confirm` | no | `true` shows "Run <label>?" first |

### 3.2 Invocation

1. The action appears in the popup action row after the core actions, and in the tile's `⋯` menu under a separator, labelled with `label`.
2. A `$from` pointer reads the card model. For `/id`, the value is the id without its `job:`, `inbox:`, `action:` or `reminder:` prefix. If any pointer resolves to nothing, the item is disabled for that card with the reason "Not available for this card".
3. Each `$ask` opens a dialog before the call, with a text field (a text area when `multiline` is true) labelled with the `$ask` text.
4. If `confirm` is true, the confirm dialog is shown after the dialogs.
5. The page calls the command with the user credential: `POST /api/cmd/<command>`. If the call is refused for a missing required argument (`usage`), the toast says "This action is missing an argument; tell the package author."
6. The result's `message`, if any, is shown as a toast; an error is shown by `README.md` §8. The page refetches on the next `change` frame.

### 3.3 Commands an action may bind

An action may bind only a command that meets both rules:

- its effect is `read` or `local`, and
- `user` is among its callers.

The server checks both when it loads a package's manifest and at `package.add` (plugin specification README M10, `dashboard.md` section 3). It does not refuse the manifest: an action that fails is reported with `disabled: true` and the package installs. The page drops disabled actions. A command of effect `user`, `review`, `outward` or `client` can never be bound; that excludes approving, rejecting, retrying, send policy, secrets, packages, plugins, authentication, config changes and applying proposals. The core draws the approval view and the proposal view, with their buttons.

### 3.4 Worked example

The package `example-team-pack` declares the `Re-review` action on kind `review`. The user opens job `pr-418` (type `review`) and clicks Re-review.

1. `params.job` resolves from `/id` to `pr-418`.
2. The page shows a dialog with one text area, "What should the reviewer look at?"
3. The user writes the brief and presses Run. The page calls `POST /api/cmd/run.create` with `{job: "pr-418", brief: "…"}`.
4. The run appears in the popup's Runs section through the live feed.

## 4. Acceptance scenarios

UX-contributions-01. Given a renderer module that fails to import, then the board draws core tiles and Settings > Plugins shows "Renderer <module> from <package> failed to load: <message>".
UX-contributions-02. Given a `tile` that throws, returns a non-`Node` or takes over 50 ms, then the core tile is drawn with the `⚠` marker.
UX-contributions-03. Given the `ui` argument, then it has only `h`, `token` and `link`, and `ui.h` refuses attributes starting with `on`.
UX-contributions-04. Given a renderer for `action:github`, then it replaces the tile only; the approval view is the core's.
UX-contributions-05. Given an `action` whose `$from` pointer resolves to nothing, then the item is disabled with "Not available for this card".
UX-contributions-06. Given a manifest whose `action` binds a command of effect `user`, `review`, `outward` or `client`, then `package.add` installs the package, the action is reported with `disabled: true`, and the page does not show it.
UX-contributions-07. Given the Re-review example, then the dialog asks for the text and `run.create` is called with `job` from the card id.
