// The policy commands (api `commands/policy.md`): `policy.show` and
// `policy.set` over `send_policy` in plexus.yaml.

import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import {
  applyPlexusDefaults,
  autoWhenProblems,
  sendPolicyFor,
} from "../config/index.js";
import { reviewerLeftovers } from "../config/reviewer-mode.ts";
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
 */

/** The commands `createPolicyHandlers` answers. */
export const POLICY_COMMANDS = Object.freeze(["policy.show", "policy.set"]);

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
    chat_approval: p.chat_approval === true,
    auto_when: structuredClone(p.auto_when ?? []),
  };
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
  });

  /**
   * Applies the arguments to the parsed plexus.yaml, and resolves the
   * outlet's leftover keys of reviewer mode.
   * @param {YAML.Document} doc
   * @param {Record<string, any>} args
   */
  function apply(doc, args) {
    const at = ["send_policy", args.outlet];
    for (const { path: key, now } of reviewerLeftovers(doc.toJS())) {
      if (key[0] !== at[0] || key[1] !== at[1]) continue;
      if (now === null) doc.deleteIn(key);
      else doc.setIn(key, now);
    }
    if (!doc.hasIn(at)) doc.setIn(at, doc.createNode({}));
    if (args.mode !== undefined) doc.setIn([...at, "mode"], args.mode);
    for (const [name, mode] of Object.entries(args.actions ?? {})) {
      if (mode === null) doc.deleteIn([...at, "actions", name]);
      else doc.setIn([...at, "actions", name], mode);
    }
    if (args.chat_approval !== undefined) {
      doc.setIn([...at, "chat_approval"], args.chat_approval);
    }
    if (args.auto_when?.length === 0) doc.deleteIn([...at, "auto_when"]);
    else if (args.auto_when !== undefined) {
      doc.setIn([...at, "auto_when"], doc.createNode(args.auto_when));
    }
  }

  return {
    "policy.show"(args) {
      if (args.outlet !== undefined) known(args.outlet);
      return result(deps.plexus(), args.outlet);
    },

    async "policy.set"(args, ctx) {
      const outlet = /** @type {string} */ (args.outlet);
      known(outlet);
      if (args.actions !== undefined || args.auto_when !== undefined) {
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
          apply(doc, args);
          next = applyPlexusDefaults(doc.toJS() ?? {});
          await docs.write(file, String(doc), RAW_KIND);
        },
        rows: () => ({
          result: result(next),
          events: [
            {
              type: "policy.changed",
              actor,
              data: {
                outlet,
                before: outletView(before, outlet),
                after: outletView(next, outlet),
              },
            },
          ],
        }),
      });
      deps.setPlexus?.({ ...deps.plexus(), send_policy: next.send_policy });
      return reply;
    },
  };
}
