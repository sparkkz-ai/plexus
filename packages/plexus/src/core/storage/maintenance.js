// Maintenance mode for history compaction (behaviour `storage.md`): while it
// is on, write commands and the write path refuse with `conflict`.

import { CommandError } from "../registry/errors.js";

export const MAINTENANCE_MESSAGE = "maintenance in progress";

export function createMaintenance() {
  const m = {
    active: false,
    check() {
      if (!m.active) return;
      // `maintenance` lets invoke return `conflict` for any write command.
      throw Object.assign(new CommandError("conflict", MAINTENANCE_MESSAGE), {
        maintenance: true,
      });
    },
    /**
     * Makes `writePath.run` refuse while maintenance is on, so scheduler
     * entries write nothing either.
     * @param {{ run(cmd: any): Promise<any> }} writePath
     */
    guard(writePath) {
      const run = writePath.run.bind(writePath);
      writePath.run = async (cmd) => {
        m.check();
        return run(cmd);
      };
    },
    /**
     * Every handler of a command whose effect is not `read`, refusing while
     * maintenance is on.
     * @template {(args: any, ctx: any) => unknown} H
     * @param {Record<string, H>} table
     * @param {{ get(name: string): { effect: string } | undefined }} registry
     * @returns {Record<string, (args: any, ctx: any) => unknown>}
     */
    wrap(table, registry) {
      /** @type {Record<string, (args: any, ctx: any) => unknown>} */
      const out = {};
      for (const [name, fn] of Object.entries(table)) {
        if (registry.get(name)?.effect === "read") continue;
        out[name] = (args, ctx) => {
          m.check();
          return fn(args, ctx);
        };
      }
      return out;
    },
  };
  return m;
}
