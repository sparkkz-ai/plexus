// Settings > Send policy (ux/settings.md section 1.1): each outlet's mode,
// action overrides, reviewer and chat approval, and the named reviewers.
// Loosening a mode asks for a confirm that quotes what it trusts.

import { ApiError } from "./api.js";
import { openDialog } from "./dialog.js";
import { h } from "./dom.js";
import { errorText } from "./errors.js";
import {
  confirmLines,
  loosening,
  MODES,
  needsReviewer,
  parseRule,
  policyArgs,
  ruleConfirmLine,
  ruleExpired,
  ruleLoosens,
  TRUST,
  withRule,
} from "./settings-data.js";
import { showToast } from "./toasts.js";

/**
 * @typedef {import("./settings-data.js").OutletPolicy} OutletPolicy
 * @typedef {import("./settings-data.js").Mode} Mode
 * @typedef {import("./views.js").ViewContext} ViewContext
 * @typedef {{ skill: string, tier: string }} Reviewer
 */

const TIERS = ["cheap", "default", "deep"];
const CHAT_WARNING = "⚠ an agent's report of your words approves sends";

/**
 * A labelled select.
 * @param {string} label
 * @param {[string, string][]} options value, text
 * @param {string} value
 * @param {() => void} onchange
 */
function select(label, options, value, onchange) {
  return h(
    "select",
    { "aria-label": label, onchange },
    options.map(([v, text]) =>
      h("option", { value: v, selected: v === value }, text),
    ),
  );
}

/**
 * Shows an error toast for a failed command (not for 401 or offline).
 * @param {unknown} err
 */
function toastError(err) {
  if (err instanceof ApiError && err.status !== 401) {
    showToast(errorText(err), { error: true });
  }
}

/**
 * The loosening confirm: the lines quote what the change trusts, and
 * Confirm runs `proceed`.
 * @param {string[]} lines
 * @param {() => void} proceed
 */
function confirmLoosening(lines, proceed) {
  const dialog = openDialog({
    title: "Loosen send policy?",
    content: [
      ...lines.map((line) => h("p", {}, line)),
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
              proceed();
            },
          },
          "Confirm",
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
 * The Add or Edit auto-send rule form: the rule as JSON. Saving sends the
 * outlet's whole new list in `policy.set {outlet, auto_when}`.
 * @param {ViewContext} ctx
 * @param {OutletPolicy} outlet
 * @param {string[]} actions
 * @param {number | null} index The rule being edited, or null for a new one.
 * @param {() => void} saved
 */
function ruleForm(ctx, outlet, actions, index, saved) {
  const rules = outlet.auto_when ?? [];
  const current = index === null ? null : rules[index];
  const text = /** @type {HTMLTextAreaElement} */ (
    h(
      "textarea",
      { rows: 12, "aria-label": "Rule", spellcheck: false },
      JSON.stringify(
        current ?? { name: "", action: actions[0] ?? "", target: {} },
        null,
        2,
      ),
    )
  );
  const error = h("p", { class: "px-warn-text", role: "alert" });
  const dialog = openDialog({
    title: current ? `Edit rule ${current.name}` : "Add auto-send rule",
    content: [
      h(
        "p",
        { class: "px-muted" },
        "Fields: name, action, target (field to globs), jobs, until (ISO time), require.",
      ),
      text,
      error,
      h(
        "div",
        { class: "px-dialog-actions" },
        h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            onclick: async () => {
              const others = rules
                .filter((_, i) => i !== index)
                .map((r) => r.name);
              const parsed = parseRule(text.value, actions, others);
              if ("error" in parsed) {
                error.textContent = parsed.error;
                return;
              }
              const save = async () => {
                try {
                  await ctx.api.write("policy.set", {
                    outlet: outlet.outlet,
                    auto_when: withRule(rules, index, parsed.rule),
                  });
                  dialog.close();
                  saved();
                } catch (err) {
                  toastError(err);
                }
              };
              if (ruleLoosens(current ?? null, parsed.rule)) {
                confirmLoosening(
                  [ruleConfirmLine(outlet.outlet, parsed.rule)],
                  () => void save(),
                );
              } else {
                await save();
              }
            },
          },
          "Save",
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
 * An outlet's auto-send rules: a table with Add, Edit and Remove. Each
 * change saves at once, apart from the outlet's own Save.
 * @param {OutletPolicy} outlet
 * @param {string[]} actions
 * @param {ViewContext} ctx
 * @param {() => void} refetch
 */
function rulesSection(outlet, actions, ctx, refetch) {
  const rules = outlet.auto_when ?? [];
  const now = new Date();
  /** @param {number} index */
  async function remove(index) {
    try {
      await ctx.api.write("policy.set", {
        outlet: outlet.outlet,
        auto_when: withRule(rules, index, null),
      });
      refetch();
    } catch (err) {
      toastError(err);
    }
  }
  /** @param {string[] | undefined} list */
  const join = (list) => (list && list.length > 0 ? list.join(", ") : "any");
  return h(
    "div",
    {
      class: "px-rules",
      role: "group",
      "aria-label": `Rules ${outlet.outlet}`,
    },
    h("h3", {}, "Send without approval when"),
    rules.length > 0
      ? h(
          "table",
          {},
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              ["Name", "Action", "Target", "Jobs", "Until", "Require", ""].map(
                (t) => h("th", {}, t),
              ),
            ),
          ),
          h(
            "tbody",
            {},
            rules.map((rule, i) =>
              h(
                "tr",
                {},
                h("td", {}, rule.name),
                h("td", {}, rule.action),
                h(
                  "td",
                  {},
                  Object.entries(rule.target ?? {})
                    .map(([field, globs]) => `${field}: ${join(globs)}`)
                    .join("; ") || "any",
                ),
                h("td", {}, join(rule.jobs)),
                h(
                  "td",
                  {},
                  rule.until ?? "none",
                  ruleExpired(rule, now)
                    ? h("span", { class: "px-warn-text" }, " expired")
                    : null,
                ),
                h(
                  "td",
                  {},
                  rule.require?.length ? rule.require.join(", ") : "none",
                ),
                h(
                  "td",
                  {},
                  h(
                    "button",
                    {
                      type: "button",
                      "aria-label": `Edit rule ${rule.name}`,
                      onclick: () => ruleForm(ctx, outlet, actions, i, refetch),
                    },
                    "Edit",
                  ),
                  " ",
                  h(
                    "button",
                    {
                      type: "button",
                      "data-px-write": true,
                      "aria-label": `Remove rule ${rule.name}`,
                      onclick: () => void remove(i),
                    },
                    "Remove",
                  ),
                ),
              ),
            ),
          ),
        )
      : h("p", { class: "px-muted" }, "No rules."),
    h(
      "button",
      {
        type: "button",
        onclick: () => ruleForm(ctx, outlet, actions, null, refetch),
      },
      "+ Add rule",
    ),
  );
}

/**
 * One outlet's section, with its own Save.
 * @param {OutletPolicy} shown The saved policy.
 * @param {string[]} catalog The outlet's action names.
 * @param {string[]} reviewers Reviewer names.
 * @param {ViewContext} ctx
 * @param {() => void} refetch Reloads the page after a rule change.
 */
function outletSection(shown, catalog, reviewers, ctx, refetch) {
  let before = structuredClone(shown);
  /** @type {OutletPolicy} */
  let draft = structuredClone(shown);
  const actionNames = [
    ...new Set([...catalog, ...Object.keys(shown.actions)]),
  ].sort();

  const modeOptions = /** @type {[string, string][]} */ (
    MODES.map((m) => [m, m])
  );
  const mode = select("Mode", modeOptions, draft.mode, update);
  const modeTrust = h("p", { class: "px-trust" });
  const rulesBox = rulesSection(shown, actionNames, ctx, refetch);
  const reviewer = select(
    "Reviewer",
    [
      ["", "none"],
      ...reviewers.map((r) => /** @type {[string, string]} */ ([r, r])),
    ],
    draft.reviewer ?? "",
    update,
  );
  const chat = h("input", {
    type: "checkbox",
    checked: draft.chat_approval,
    onchange: update,
  });
  const chatWarn = h("span", { class: "px-warn-text" });
  const hint = h("div");
  const save = h(
    "button",
    { type: "button", "data-px-write": true, onclick: () => void submit() },
    "Save",
  );

  /** @type {{ name: string, el: HTMLSelectElement, inherit: HTMLOptionElement, trust: HTMLElement }[]} */
  const rows = actionNames.map((name) => {
    const inherit = /** @type {HTMLOptionElement} */ (
      h("option", { value: "" }, "")
    );
    const el = /** @type {HTMLSelectElement} */ (
      h(
        "select",
        { "aria-label": `Mode for ${name}`, onchange: update },
        inherit,
        MODES.map((m) =>
          h("option", { value: m, selected: draft.actions[name] === m }, m),
        ),
      )
    );
    return { name, el, inherit, trust: h("span", { class: "px-trust" }) };
  });

  function read() {
    /** @type {Record<string, Mode>} */
    const actions = {};
    for (const row of rows) {
      if (row.el.value) actions[row.name] = /** @type {Mode} */ (row.el.value);
    }
    draft = {
      outlet: before.outlet,
      mode: /** @type {Mode} */ (/** @type {HTMLSelectElement} */ (mode).value),
      actions,
      reviewer: /** @type {HTMLSelectElement} */ (reviewer).value || null,
      chat_approval: /** @type {HTMLInputElement} */ (chat).checked,
    };
  }

  function changed() {
    const args = policyArgs(before, draft);
    return (
      draft.mode !== before.mode ||
      draft.reviewer !== before.reviewer ||
      draft.chat_approval !== before.chat_approval ||
      Object.keys(args.actions).length > 0
    );
  }

  function update() {
    read();
    modeTrust.textContent = TRUST[draft.mode];
    chatWarn.textContent = draft.chat_approval ? CHAT_WARNING : "";
    for (const row of rows) {
      row.inherit.textContent = `inherit (${draft.mode})`;
      const own = draft.actions[row.name];
      row.trust.textContent = own ? TRUST[own] : "";
    }
    const missing = needsReviewer(draft);
    hint.replaceChildren(
      missing ? h("p", { class: "px-warn-text" }, "Choose a reviewer") : "",
    );
    const dirty = changed();
    /** @type {HTMLButtonElement} */ (save).disabled = missing || !dirty;
    section.toggleAttribute("data-dirty", dirty);
  }

  async function send() {
    const sent = structuredClone(draft);
    try {
      await ctx.api.write("policy.set", policyArgs(before, sent));
      before = sent;
      update();
    } catch (err) {
      toastError(err);
    }
  }

  function submit() {
    if (needsReviewer(draft) || !changed()) return;
    const changes = loosening(before, draft, actionNames);
    if (changes.length === 0) {
      void send();
      return;
    }
    confirmLoosening(confirmLines(changes), () => void send());
  }

  const section = h(
    "section",
    { class: "px-outlet", "aria-label": `Outlet ${shown.outlet}` },
    h("h2", {}, `Outlet ${shown.outlet}`),
    h(
      "div",
      { class: "px-outlet-row" },
      h("label", {}, "Mode ", mode),
      h("label", {}, "Reviewer ", reviewer),
      h("label", {}, chat, " Chat approval"),
      chatWarn,
    ),
    modeTrust,
    rows.length > 0
      ? h(
          "table",
          {},
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              h("th", {}, "Action"),
              h("th", {}, "Mode"),
              h("th", {}, ""),
            ),
          ),
          h(
            "tbody",
            {},
            rows.map((row) =>
              h(
                "tr",
                {},
                h("td", {}, row.name),
                h("td", {}, row.el),
                h("td", {}, row.trust),
              ),
            ),
          ),
        )
      : null,
    hint,
    save,
    rulesBox,
  );
  update();
  return section;
}

/**
 * The Add or Edit reviewer form.
 * @param {ViewContext} ctx
 * @param {{ name: string, reviewer: Reviewer } | null} editing
 * @param {() => void} saved
 */
async function reviewerForm(ctx, editing, saved) {
  /** @type {string[]} */
  let skills = [];
  try {
    const reply = await ctx.api.read("custom.list");
    skills = reply.result.resources
      .filter((/** @type {any} */ r) => r.kind === "skill")
      .map((/** @type {any} */ r) => r.name);
  } catch {}
  const name = /** @type {HTMLInputElement} */ (
    h("input", { value: editing?.name ?? "", disabled: editing !== null })
  );
  const skill = /** @type {HTMLInputElement} */ (
    h("input", { value: editing?.reviewer.skill ?? "", list: "px-skill-list" })
  );
  const tier = select(
    "Tier",
    TIERS.map((t) => /** @type {[string, string]} */ ([t, t])),
    editing?.reviewer.tier ?? "default",
    () => {},
  );
  const dialog = openDialog({
    title: editing ? `Edit reviewer ${editing.name}` : "Add reviewer",
    content: [
      h("label", {}, "Name ", name),
      h("label", {}, "Skill ", skill),
      h(
        "datalist",
        { id: "px-skill-list" },
        skills.map((s) => h("option", { value: s })),
      ),
      h("label", {}, "Tier ", tier),
      h(
        "div",
        { class: "px-dialog-actions" },
        h(
          "button",
          {
            type: "button",
            "data-px-write": true,
            onclick: async () => {
              const n = name.value.trim();
              if (!n || !skill.value.trim()) return;
              try {
                await ctx.api.write("policy.set", {
                  reviewers: {
                    [n]: {
                      skill: skill.value.trim(),
                      tier: /** @type {HTMLSelectElement} */ (tier).value,
                    },
                  },
                });
                dialog.close();
                saved();
              } catch (err) {
                toastError(err);
              }
            },
          },
          "Save",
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
 * @param {Record<string, Reviewer>} reviewers
 * @param {ViewContext} ctx
 * @param {() => void} refetch
 */
function reviewersSection(reviewers, ctx, refetch) {
  /** @param {string} name */
  async function remove(name) {
    try {
      await ctx.api.write("policy.set", { reviewers: { [name]: null } });
      refetch();
    } catch (err) {
      const outlets =
        err instanceof ApiError && err.code === "conflict"
          ? err.details.outlets
          : null;
      if (Array.isArray(outlets)) {
        showToast(
          `Reviewer ${name} is used by ${outlets.join(", ")}. Choose another reviewer there first.`,
          { error: true },
        );
      } else toastError(err);
    }
  }
  return h(
    "section",
    { class: "px-reviewers", "aria-label": "Reviewers" },
    h("h2", {}, "Reviewers"),
    h(
      "table",
      {},
      h(
        "tbody",
        {},
        Object.entries(reviewers).map(([name, r]) =>
          h(
            "tr",
            {},
            h("td", {}, name),
            h("td", {}, `skill ${r.skill}`),
            h("td", {}, `tier ${r.tier}`),
            h(
              "td",
              {},
              h(
                "button",
                {
                  type: "button",
                  "aria-label": `Edit ${name}`,
                  onclick: () =>
                    void reviewerForm(ctx, { name, reviewer: r }, refetch),
                },
                "Edit",
              ),
              " ",
              h(
                "button",
                {
                  type: "button",
                  "data-px-write": true,
                  "aria-label": `Delete ${name}`,
                  onclick: () => void remove(name),
                },
                "Delete",
              ),
            ),
          ),
        ),
      ),
    ),
    h(
      "button",
      {
        type: "button",
        onclick: () => void reviewerForm(ctx, null, refetch),
      },
      "+ Add reviewer",
    ),
  );
}

/** @type {import("./settings.js").SettingsTab} */
export const policyTab = {
  title: "Send policy",
  mount(el, ctx) {
    const body = h("div");
    el.append(
      body,
      h(
        "p",
        { class: "px-muted" },
        "Send policy is stored in plexus.yaml in the config folder. Agents cannot change it; an agent's proposal to change it needs your approval.",
      ),
    );
    const screen = ctx.screen({
      container: body,
      load: async () => {
        const reply = await ctx.api.read("policy.show");
        const catalogs = await Promise.all(
          reply.result.outlets.map((/** @type {OutletPolicy} */ o) =>
            ctx.api
              .read("outbox.catalog", { integration: o.outlet })
              .then((r) =>
                r.result.actions.map((/** @type {any} */ a) => a.action),
              )
              .catch(() => []),
          ),
        );
        return { rev: reply.rev, result: { ...reply.result, catalogs } };
      },
      render: (data) => {
        const names = Object.keys(data.reviewers);
        const autoOutlets = data.outlets
          .filter((/** @type {OutletPolicy} */ o) => o.mode === "auto")
          .map((/** @type {OutletPolicy} */ o) => o.outlet);
        return [
          ...(autoOutlets.length > 0
            ? [
                h(
                  "div",
                  { class: "px-auto-banner", role: "alert" },
                  `⚠ Actions on ${autoOutlets.join(", ")} are sent without approval: the outlet's mode is auto.`,
                ),
              ]
            : []),
          ...(data.outlets.length === 0
            ? [h("p", { class: "px-empty" }, "No outlets are installed.")]
            : data.outlets.map(
                (/** @type {OutletPolicy} */ o, /** @type {number} */ i) =>
                  outletSection(
                    o,
                    data.catalogs[i],
                    names,
                    ctx,
                    () => void screen.refetch(),
                  ),
              )),
          reviewersSection(data.reviewers, ctx, () => void screen.refetch()),
        ];
      },
    });
    void screen.refetch();
    return {
      // An unsaved outlet edit is kept rather than redrawn.
      refetch: () => {
        if (!body.querySelector("[data-dirty]")) void screen.refetch();
      },
    };
  },
};
