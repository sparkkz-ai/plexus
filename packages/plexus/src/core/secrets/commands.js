// `secret.list`, `secret.set` and `secret.delete` (API `commands/config.md`).
// Values are never returned, logged or put in an event; `secret.changed`
// carries the name only (API README 4.3).

import { CommandError } from "../registry/errors.js";
import { secretAccount } from "./store.js";

export const SECRET_COMMANDS = Object.freeze([
  "secret.list",
  "secret.set",
  "secret.delete",
]);

/**
 * @typedef {import("../server/handlers.js").HandlerContext} HandlerContext
 *
 * @typedef {object} SecretCommandDeps
 * @property {import("./store.js").SecretStore} store
 * @property {(args: Record<string, never>) => Promise<{packages: {id: string, secrets: string[]}[]}> | {packages: {id: string, secrets: string[]}[]}} listPackages
 *   The `package.list` handler: installed packages with their declared secrets.
 * @property {() => { package: string, secrets: string[] }[]} [pluginSecrets]
 *   The secrets each running plugin declares, so those of the first-party
 *   plugins (which are no installed package) are listed too.
 * @property {import("./named.ts").NamedSecrets} [named] The secrets the user
 *   named.
 * @property {(name: string) => unknown} [secretChanged] Restarts the plugins
 *   that receive the secret (plugin README 3.7).
 */

/** @param {SecretCommandDeps} deps */
export function createSecretCommands(deps) {
  /**
   * @param {HandlerContext} ctx @param {string} name
   * @param {"set" | "deleted"} op @param {{name: string, present: boolean}} result
   */
  const changed = async (ctx, name, op, result) => {
    await ctx.write({
      detail: name,
      rows: () => ({
        result,
        events: [
          {
            type: "secret.changed",
            actor: /** @type {string} */ (ctx.actor),
            data: { name, op },
          },
        ],
      }),
    });
    await deps.secretChanged?.(name);
    return result;
  };

  return {
    async "secret.list"() {
      const { packages } = await deps.listPackages({});
      /** @type {Map<string, Set<string>>} */
      const declared = new Map();
      for (const p of packages) {
        for (const name of p.secrets ?? []) {
          if (!declared.has(name)) declared.set(name, new Set());
          declared.get(name)?.add(p.id);
        }
      }
      for (const p of deps.pluginSecrets?.() ?? []) {
        for (const name of p.secrets) {
          if (!declared.has(name)) declared.set(name, new Set());
          declared.get(name)?.add(p.package);
        }
      }
      const secrets = [];
      for (const name of [...declared.keys()].sort()) {
        const { present, backend } = await deps.store.status(
          secretAccount(name),
        );
        secrets.push({
          name,
          declared_by: [...(declared.get(name) ?? [])].sort(),
          present,
          backend,
        });
      }
      return { secrets };
    },

    /** @param {{name: string, value: string}} args @param {HandlerContext} ctx */
    async "secret.set"(args, ctx) {
      deps.named?.check(args.name);
      await deps.store.set(secretAccount(args.name), args.value);
      deps.named?.add(args.name);
      return changed(ctx, args.name, "set", { name: args.name, present: true });
    },

    /** @param {{name: string}} args @param {HandlerContext} ctx */
    async "secret.delete"(args, ctx) {
      const usedBy = deps.named?.usedBy(args.name) ?? [];
      if (usedBy.length > 0) {
        throw new CommandError(
          "conflict",
          `The settings of ${usedBy.join(", ")} use ${args.name}. Change them first.`,
        );
      }
      const account = secretAccount(args.name);
      await deps.store.delete(account);
      deps.named?.remove(args.name);
      // A value in PLEXUS_SECRET_<NAME> is still there after the delete.
      const { present } = await deps.store.status(account);
      return changed(ctx, args.name, "deleted", { name: args.name, present });
    },
  };
}
