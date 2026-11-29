// Server commands (`commands/server.md`, `events.md`, `jobs.md` file.open):
// `server.stop`, `server.restart`, `event.list` and `file.open`.

import { execFile as nodeExecFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { actorView } from "../../outbox/view.js";
import { CommandError } from "../../registry/errors.js";
import { DEFAULT_LIMIT, encodeCursor } from "../../registry/paging.js";
import { openerFor } from "./opener.js";

export { createServerLog, logPath } from "./log.js";
export { openerFor } from "./opener.js";

/** The commands this module handles. */
export const SERVER_COMMANDS = Object.freeze([
  "server.stop",
  "server.restart",
  "event.list",
  "file.open",
]);

/**
 * @typedef {(file: string, args: string[]) => Promise<unknown>} ExecFile
 *
 * @typedef {object} ServerCommandsDeps
 * @property {() => Promise<unknown>} stop The server's shutdown; resolves
 *   once `server.json` and the lock are gone.
 * @property {() => void} [respawn] Starts a new server process after a
 *   restart's shutdown. Default: this process's command line, detached.
 * @property {{ db: import("node:sqlite").DatabaseSync }} state
 * @property {string} dataDir
 * @property {string} configDir
 * @property {string} [platform]
 * @property {ExecFile} [execFile] Runs the OS opener.
 * @property {(message: string, error: unknown) => void} [log]
 */

/** Starts this process's command line again, detached. */
function respawnSelf() {
  const child = spawn(
    process.execPath,
    [...process.execArgv, ...process.argv.slice(1)],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  child.unref();
}

/** @param {number} ms */
const timestamp = (ms) => `${new Date(ms).toISOString().slice(0, 19)}+00:00`;

/** @param {Record<string, any>} row */
function eventView(row) {
  return {
    id: row.id,
    rev: Number(row.seq),
    ts: timestamp(Number(row.ts)),
    type: row.type,
    actor: actorView(row.actor),
    job: row.job ?? null,
    run: row.run ?? null,
    session: row.session ?? null,
    data: JSON.parse(row.data),
  };
}

/**
 * @param {ServerCommandsDeps} deps
 * @returns {Record<string, import("../../registry/handlers.js").Handler>}
 */
export function createServerCommands(deps) {
  const platform = deps.platform ?? process.platform;
  const run = promisify(nodeExecFile);
  /** @type {ExecFile} */
  const execFile =
    deps.execFile ?? ((file, args) => run(file, args, { windowsHide: true }));
  const respawn = deps.respawn ?? respawnSelf;
  const log = deps.log ?? (() => {});

  /** @param {() => unknown} fn Runs after the reply is sent. */
  const later = (fn) => {
    setImmediate(() => {
      Promise.resolve()
        .then(fn)
        .catch((err) => log(`server command failed: ${err}`, err));
    });
  };

  return {
    "server.stop"() {
      later(() => deps.stop());
      return { stopping: true };
    },

    "server.restart"() {
      later(async () => {
        await deps.stop();
        respawn();
      });
      return { restarting: true };
    },

    /**
     * @param {{ after_rev?: number, job?: string, run?: string, session?: string, type?: string }} args
     * @param {import("../../registry/handlers.js").HandlerContext} ctx
     */
    "event.list"(args, ctx) {
      const limit = ctx.page?.limit ?? DEFAULT_LIMIT;
      const after = Number(ctx.page?.after?.[0] ?? 0);
      const where = ["seq > ?"];
      /** @type {(string | number)[]} */
      const params = [Math.max(after, args.after_rev ?? 0)];
      if (args.job !== undefined) {
        where.push("job = ?");
        params.push(args.job);
      }
      if (args.run !== undefined) {
        where.push("run = ?");
        params.push(args.run);
      }
      if (args.session !== undefined) {
        if (args.session.length === 8) {
          where.push("upper(substr(session, -8)) = ?");
        } else where.push("upper(session) = ?");
        params.push(args.session.toUpperCase());
      }
      if (args.type !== undefined) {
        if (args.type.endsWith(".")) {
          where.push("substr(type, 1, ?) = ?");
          params.push(args.type.length, args.type);
        } else {
          where.push("type = ?");
          params.push(args.type);
        }
      }
      const rows = deps.state.db
        .prepare(
          `SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY seq LIMIT ?`,
        )
        .all(...params, limit + 1);
      const items = rows.slice(0, limit).map(eventView);
      const last = items.at(-1);
      return {
        items,
        next_cursor:
          rows.length > limit && last
            ? encodeCursor("event.list", [last.rev])
            : null,
      };
    },

    /** @param {{ path: string, folder?: "data" | "config" }} args */
    async "file.open"(args) {
      const root = path.resolve(
        args.folder === "config" ? deps.configDir : deps.dataDir,
      );
      const invalid = (/** @type {string} */ why) =>
        new CommandError("invalid", `${args.path} ${why}.`);
      if (path.isAbsolute(args.path) || /^[A-Za-z]:/.test(args.path)) {
        throw invalid("is not a path relative to the folder");
      }
      const abs = path.resolve(root, ...args.path.split(/[\\/]/));
      const fold = platform === "darwin" || platform === "win32";
      /** @param {string} base @param {string} target */
      const contain = (base, target) => {
        const rel = path.relative(base, target);
        const parts = rel
          .split(path.sep)
          .map((p) => (fold ? p.toLowerCase() : p));
        if (rel === "" || parts[0] === ".." || path.isAbsolute(rel)) {
          throw invalid("leaves the folder");
        }
        if (parts[0] === ".plexus" || parts[0] === ".git") {
          throw invalid(`is under ${parts[0]}/`);
        }
        if (
          parts.some((p, i) => p === "runs" && parts[i + 2] === "attachments")
        ) {
          throw invalid("is under a run's attachments/");
        }
      };
      contain(root, abs);
      let real;
      let stat;
      try {
        real = await fs.realpath(abs);
        stat = await fs.stat(real);
      } catch {
        throw new CommandError("not_found", `${args.path} does not exist.`);
      }
      // A symlink must not lead outside the folder or into a refused part.
      contain(await fs.realpath(root), real);
      if (!stat.isFile()) throw invalid("is not a regular file");
      const [file, argv] = openerFor(platform, abs);
      await execFile(file, argv);
      return { path: abs };
    },
  };
}
