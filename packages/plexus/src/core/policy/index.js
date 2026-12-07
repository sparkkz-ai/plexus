// The policy commands (api `commands/policy.md`): `policy.show` and
// `policy.set` over `send_policy` and `reviewers` in plexus.yaml (data
// `config.md` section 2).

import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import {
  applyPlexusDefaults,
  autoWhenProblems,
  REVIEWER_TIER_DEFAULT,
  sendPolicyFor,
} from "../config/index.js";
import { actionDefs, integrationIds } from "../outbox/plugins.js";
import { CommandError } from "../registry/errors.js";

/**
 * @typedef {import("../registry/handlers.js").Handler} Handler
 *
 * @typedef {object} PolicyDeps
 * @property {string} configDir Holds plexus.yaml.
 * @property {import("../outbox/plugins.js").PluginCaller} [plugins] The
 *   plugin supervisor; its integrations are the outlets.
 * @property {() => Record<string, any>} plexus The current `plexus.yaml`.
 * @property {(next: Record<string, any>) => void} [setPlexus] Receives
 *   `plexus.yaml` after a change, for the outbox and the rest of the server.
 * @property {(skill: string) => boolean | Promise<boolean>} [skillExists]
 *   Whether the layer resolver finds a skill; every skill is taken as found
 *   when absent.
 */

/** The commands `createPolicyHandlers` answers. */
export const POLICY_COMMANDS = Object.freeze(["policy.show", "policy.set"]);

/** The `policy.set` arguments that need `outlet`. */
const OUTLET_ARGS = [
  "mode",
  "actions",
  "reviewer",
  "chat_approval",
  "auto_when",
];

// plexus.yaml is not a front matter document: a kind with no grammar has the
// store write the text as given.
const RAW_KIND = "Run record";

/**
 * The registry `OutletPolicy` of an outlet.
 * @param {Record<string, any>} plexus
 * @param {string} outlet
 */
export function outletView(plexus, outlet) {
  const p = sendPolicyFor(plexus, outlet);
  return {
    outlet,
    mode: p.mode,
    actions: { ...p.actions },
    reviewer: p.reviewer ?? null,
    chat_approval: p.chat_approval === true,
    auto_when: structuredClone(p.auto_when ?? []),
  };
}

/** @param {Record<string, any>} plexus */
function reviewersView(plexus) {
  /** @type {Record<string, { skill: string, tier: string }>} */
  const out = {};
  for (const [name, r] of Object.entries(plexus.reviewers ?? {})) {
    out[name] = { skill: r.skill, tier: r.tier ?? REVIEWER_TIER_DEFAULT };
  }
  return out;
}

/**
 * Refuses a policy that names a removed reviewer, uses `review` without a
 * known reviewer, or names an unknown reviewer.
 * @param {Record<string, any>} next
 * @param {string[]} removed Reviewer names this call removes.
 */
function checkPolicy(next, removed) {
  const naming = Object.entries(next.send_policy)
    .filter(([, p]) => removed.includes(p.reviewer))
    .map(([outlet]) => outlet)
    .sort();
  if (naming.length > 0) {
    throw new CommandError(
      "conflict",
      "A removed reviewer is still named by an outlet.",
      { outlets: naming },
    );
  }
  for (const [outlet, p] of Object.entries(next.send_policy)) {
    const usesReview =
      p.mode === "review" || Object.values(p.actions).includes("review");
    const known =
      typeof p.reviewer === "string" &&
      Object.hasOwn(next.reviewers, p.reviewer);
    if ((usesReview || p.reviewer !== undefined) && !known) {
      throw new CommandError(
        "invalid",
        `Outlet ${outlet} needs a reviewer named in reviewers.`,
      );
    }
  }
}

/**
 * @param {PolicyDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createPolicyHandlers(deps) {
  const file = path.join(deps.configDir, "plexus.yaml");
  const outlets = () =>
    integrationIds(deps.plugins).map((id) => id.slice("integration-".length));

  /** @param {string} outlet */
  function known(outlet) {
    if (!outlets().includes(outlet)) {
      throw new CommandError("not_found", `Outlet ${outlet} does not exist.`);
    }
  }

  /**
   * @param {Record<string, any>} plexus
   * @param {string} [only]
   */
  const result = (plexus, only) => ({
    outlets: (only === undefined ? outlets() : [only]).map((o) =>
      outletView(plexus, o),
    ),
    reviewers: reviewersView(plexus),
  });

  /**
   * Applies the arguments to the parsed plexus.yaml.
   * @param {YAML.Document} doc
   * @param {Record<string, any>} args
   * @returns {string[]} The reviewer names removed.
   */
  function apply(doc, args) {
    if (args.outlet !== undefined) {
      const at = ["send_policy", args.outlet];
      if (!doc.hasIn(at)) doc.setIn(at, doc.createNode({}));
      if (args.mode !== undefined) doc.setIn([...at, "mode"], args.mode);
      for (const [name, mode] of Object.entries(args.actions ?? {})) {
        if (mode === null) doc.deleteIn([...at, "actions", name]);
        else doc.setIn([...at, "actions", name], mode);
      }
      if (args.reviewer === null) doc.deleteIn([...at, "reviewer"]);
      else if (args.reviewer !== undefined) {
        doc.setIn([...at, "reviewer"], args.reviewer);
      }
      if (args.chat_approval !== undefined) {
        doc.setIn([...at, "chat_approval"], args.chat_approval);
      }
      if (args.auto_when?.length === 0) doc.deleteIn([...at, "auto_when"]);
      else if (args.auto_when !== undefined) {
        doc.setIn([...at, "auto_when"], doc.createNode(args.auto_when));
      }
    }
    /** @type {string[]} */
    const removed = [];
    for (const [name, r] of Object.entries(args.reviewers ?? {})) {
      if (r === null) {
        doc.deleteIn(["reviewers", name]);
        removed.push(name);
      } else {
        doc.setIn(["reviewers", name], doc.createNode(r));
      }
    }
    return removed;
  }

  return {
    "policy.show"(args) {
      if (args.outlet !== undefined) known(args.outlet);
      return result(deps.plexus(), args.outlet);
    },

    async "policy.set"(args, ctx) {
      const outlet = /** @type {string | undefined} */ (args.outlet);
      if (outlet === undefined && args.reviewers === undefined) {
        throw new CommandError("usage", "Give outlet or reviewers.");
      }
      if (outlet === undefined && OUTLET_ARGS.some((k) => k in args)) {
        throw new CommandError("usage", "These arguments need outlet.");
      }
      if (outlet !== undefined) known(outlet);
      if (
        outlet !== undefined &&
        (args.actions !== undefined || args.auto_when !== undefined)
      ) {
        const names = (await actionDefs(deps.plugins, outlet)).map(
          (/** @type {any} */ d) => d.name,
        );
        const used = [
          ...Object.keys(args.actions ?? {}),
          ...(args.auto_when ?? []).map((/** @type {any} */ r) => r.action),
        ];
        for (const name of used) {
          if (!names.includes(name)) {
            throw new CommandError(
              "invalid",
              `Integration ${outlet} has no action ${name}.`,
            );
          }
        }
        const [dup] = autoWhenProblems({ [outlet]: args });
        if (dup)
          throw new CommandError("invalid", `${dup.key} ${dup.message}.`);
      }
      for (const r of Object.values(args.reviewers ?? {})) {
        if (
          r !== null &&
          deps.skillExists &&
          !(await deps.skillExists(r.skill))
        ) {
          throw new CommandError("invalid", `Skill ${r.skill} is not found.`);
        }
      }

      const actor = /** @type {string} */ (ctx.actor);
      /** @type {Record<string, any>} */
      let before = {};
      /** @type {Record<string, any>} */
      let next = {};
      const reply = await ctx.write({
        detail: outlet,
        async documents(docs) {
          const doc = YAML.parseDocument(await fs.readFile(file, "utf8"), {
            version: "1.2",
          });
          if (!YAML.isMap(doc.contents)) {
            doc.contents = /** @type {any} */ (doc.createNode({}));
          }
          before = applyPlexusDefaults(doc.toJS() ?? {});
          const removed = apply(doc, args);
          next = applyPlexusDefaults(doc.toJS() ?? {});
          checkPolicy(next, removed);
          await docs.write(file, String(doc), RAW_KIND);
        },
        rows: () => ({
          result: result(next),
          events: [
            {
              type: "policy.changed",
              actor,
              data:
                outlet === undefined
                  ? {
                      outlet: null,
                      before: { reviewers: reviewersView(before) },
                      after: { reviewers: reviewersView(next) },
                    }
                  : {
                      outlet,
                      before: outletView(before, outlet),
                      after: outletView(next, outlet),
                    },
            },
          ],
        }),
      });
      deps.setPlexus?.({
        ...deps.plexus(),
        send_policy: next.send_policy,
        reviewers: next.reviewers,
      });
      return reply;
    },
  };
}
