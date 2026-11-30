// Settings > Credentials (ux/settings.md section 1.3): the secrets packages
// declare, with Set and Remove, and the token and sign-out controls. No
// secret or token value is ever shown, and a typed value is cleared from the
// page once `secret.set` returns.

import { ApiError, stayOnSignOut } from "./api.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import { showSignedOut } from "./signed-out.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {{ name: string, declared_by: string[], present: boolean, backend: string }} Secret
 */

/**
 * A confirm with one action button.
 * @param {string} title
 * @param {string} text
 * @param {string} label
 * @param {() => void} confirmed
 */
function confirm(title, text, label, confirmed) {
  const dialog = openDialog({
    title,
    content: [
      h("p", {}, text),
      h(
        "div",
        { class: "px-dialog-actions" },
        h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            onclick: () => {
              dialog.close();
              confirmed();
            },
          },
          label,
        ),
        h(
          "button",
          { type: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
      ),
    ],
  });
}

/**
 * Runs a command that signs this browser out, then shows the signed-out
 * modal. A 401 from other requests meanwhile does not leave the page.
 * @param {ViewContext} ctx
 * @param {string} name
 * @param {Record<string, unknown>} args
 */
async function signOutBy(ctx, name, args) {
  stayOnSignOut(true);
  try {
    await ctx.api.write(name, args);
  } catch (err) {
    stayOnSignOut(false);
    if (err instanceof ApiError && err.status !== 401) {
      showToast(errorText(err), { error: true });
    }
    return;
  }
  showSignedOut();
}

/**
 * @param {Secret} secret
 * @param {ViewContext} ctx
 * @param {() => void} refetch
 */
function secretRow(secret, ctx, refetch) {
  const value = /** @type {HTMLInputElement} */ (
    h("input", {
      type: "password",
      autocomplete: "off",
      "aria-label": `Value for ${secret.name}`,
    })
  );
  async function set() {
    if (value.value === "") return;
    const args = { name: secret.name, value: value.value };
    try {
      await ctx.run("secret.set", args, { thing: `Secret ${secret.name}` });
    } finally {
      value.value = "";
      args.value = "";
    }
    refetch();
  }
  return h(
    "tr",
    {},
    h("td", {}, h("code", {}, secret.name)),
    h("td", {}, secret.declared_by.join(", ")),
    h(
      "td",
      { class: secret.present ? null : "px-warn-text" },
      secret.present ? "set" : "missing",
    ),
    h("td", {}, secret.backend),
    h(
      "td",
      {},
      value,
      " ",
      h(
        "button",
        {
          type: "button",
          "data-px-write": true,
          "aria-label": `Set ${secret.name}`,
          onclick: () => void set(),
        },
        "Set",
      ),
      " ",
      secret.present
        ? h(
            "button",
            {
              type: "button",
              "data-px-write": true,
              "aria-label": `Remove ${secret.name}`,
              onclick: () =>
                confirm(
                  `Remove ${secret.name}?`,
                  `Plugins that use it: ${secret.declared_by.join(", ") || "none"}.`,
                  "Remove",
                  async () => {
                    await ctx.run("secret.delete", { name: secret.name });
                    refetch();
                  },
                ),
            },
            "Remove",
          )
        : null,
    ),
  );
}

/**
 * The token and sign-out controls.
 * @param {ViewContext} ctx
 */
function tokenControls(ctx) {
  /**
   * @param {string} label
   * @param {() => void} onclick
   */
  const button = (label, onclick) =>
    h("button", { type: "button", "data-px-write": true, onclick }, label);
  return h(
    "section",
    { "aria-label": "Tokens and sign-in" },
    h("h2", {}, "Tokens and sign-in"),
    h(
      "div",
      { class: "px-dialog-actions" },
      button("Rotate agent token", () =>
        confirm(
          "Rotate agent token",
          "Sessions you started by hand need a new token (plexus session register). Sessions that Plexus started keep theirs.",
          "Rotate",
          async () => {
            const done = await ctx.run("auth.rotate", { credential: "agent" });
            if (done) showToast("Agent token rotated.");
          },
        ),
      ),
      button("Rotate user token", () =>
        confirm(
          "Rotate user token",
          "This signs out every browser, including this one. The tray app reads the new token from the secret store.",
          "Rotate",
          () => void signOutBy(ctx, "auth.rotate", { credential: "user" }),
        ),
      ),
      button(
        "Sign out this browser",
        () => void signOutBy(ctx, "auth.signOut", {}),
      ),
      button("Sign out all browsers", () =>
        confirm(
          "Sign out all browsers",
          "Sign out every browser?",
          "Sign out",
          () => void signOutBy(ctx, "auth.signOut", { all: true }),
        ),
      ),
    ),
  );
}

/** @type {import("./settings.js").SettingsTab} */
export const credentialsTab = {
  title: "Credentials",
  mount(el, ctx) {
    const body = h("div");
    el.append(body, tokenControls(ctx));
    const screen = ctx.screen({
      container: body,
      load: () => ctx.api.read("secret.list"),
      isEmpty: (r) => r.secrets.length === 0,
      emptyText: "No installed package declares a secret.",
      render: (r) => [
        h(
          "table",
          { "aria-label": "Secrets" },
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              ["Secret", "Declared by", "Status", "Store", ""].map((t) =>
                h("th", {}, t),
              ),
            ),
          ),
          h(
            "tbody",
            {},
            r.secrets.map((/** @type {Secret} */ s) =>
              secretRow(s, ctx, () => void screen.refetch()),
            ),
          ),
        ),
      ],
    });
    void screen.refetch();
    return { refetch: () => void screen.refetch() };
  },
};
