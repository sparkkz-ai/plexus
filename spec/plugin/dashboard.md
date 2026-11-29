# Dashboard contributions

A package contributes to the dashboard only through `dashboard[]` entries in its manifest. Two types exist. Schema: `schemas/extension-manifest.schema.json` (`$defs/contribution`).

Contributions only draw and offer menu items. A `cardRenderer` module runs in the dashboard page with the user's sign-in, so it is trusted as the package is: the install preview (`package.inspect`) lists each renderer module with its kind before the user confirms. No contribution can reach a `user`-effect command, and the core always draws the approval view.

## 1. Card kinds

`kind` selects the cards a contribution applies to.

| `kind` | Applies to |
|---|---|
| `<type>` (bare name) | Job cards whose job type is `<type>` |
| `job:<type>` | The same |
| `inbox:<system>` or `inbox:<system>/<item kind>` | Inbox cards from that integration |
| `inbox:<package-id>/<name>` | Inbox cards from that agent-run source. A kind whose part before `/` is an integration's `Ref.system` is the integration form above |
| `action:<integration>` or `action:<integration>/<action>` | Outbox action cards |
| `ref:<system>/<ref kind>` | Ref chips on any card |

The most specific match wins: `x/y` before `x`. Between packages with equal specificity, the higher layer wins.

## 2. cardRenderer

```yaml
- {type: cardRenderer, kind: review, module: ui/review-card.js}
```

- The server serves the module at `/ext/<package id>/<module path>`; the API spec (`http.md` section 1) owns the route. Only files under the package's `ui/` folder are served.
- The module is an ES module that exports `tile(model, ui)` and `popup(model, ui)`. For `ref:` kinds it exports `chip(model, ui)` instead. Each returns a DOM `Node`.
- `chip(model, ui)` is called once for each ref of a card whose `system` and `kind` match the contribution's `ref:<system>/<ref kind>`. `model` is a copy of that card's model whose `refs` holds only the ref being drawn. The returned node replaces the core chip for that ref only.
- `model` is the card model the server builds (API spec, `$defs/CardModel`); plugin fields are under `model.ext.<plugin id>`. The renderer must treat all model text as untrusted: it must build nodes with `ui.h` or `document.createElement` and set text with `textContent`, never `innerHTML`.
- `ui` is `{h(tag, attrs, ...children), token(name), link(ref)}`. `token(name)` returns `var(--px-<name>)` for a colour token; `link(ref)` returns an anchor for a ref. `ui` has no way to call commands, and a renderer must not call the HTTP API itself.
- For `action:` kinds a renderer draws the card's tile and popup body only. The approval view (target, content, preview, content hash, and the Approve, Reject, Edit and Discard controls) is always drawn by the core and cannot be replaced.
- Fallback: if the module fails to load, a function is missing, throws, or returns a non-Node, the page uses the core renderer for that card and logs the error to the console. One failing card does not affect others.
- Colours are CSS custom properties `--px-<name>` on `:root`. A package may override tokens by shipping `ui/tokens.css`; the user layer may do the same with `custom/ui/tokens.css` in the config folder. `http.md` section 1 gives both routes and the link order. `tokens.css` is the only user-layer file under `custom/ui/` the dashboard uses: the user layer has no manifest, so it cannot declare a `cardRenderer`.

## 3. action

```yaml
- type: action
  kind: review
  label: Re-review
  command: run.create
  params:
    job: {$from: /id}
    brief: {$ask: "What should the reviewer look at?", multiline: true}
  confirm: false
```

- The page adds a menu item `label` to matching cards. Choosing it calls `command` through the HTTP API with the user's cookie, so the normal credential and effect check applies (design section 6).
- `command` must be a registry command whose effect class is `read` or `local` and whose `callers` include `user` (README M10). A contribution naming any other command is disabled at load.
- `params` is an object. Each value is a literal; `{$from: <JSON Pointer>}`, taken from the card model (`/id` gives the id without its `<kind>:` prefix, so `job:node22` gives `node22`); `{$ask: <label>}`, which the page asks the user for in a dialog before calling; or an object whose values follow the same rule. If any `$from` pointer resolves to nothing, the menu item is disabled for that card.
- `confirm: true` shows "Run <label>?" first.
- The page shows the command's result or error as a toast, and refetches on the next revision event.
