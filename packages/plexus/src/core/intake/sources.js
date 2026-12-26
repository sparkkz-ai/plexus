// Agent-run sources (behaviour `intake.md` "Agent-run sources"; plugin
// README `schedules[]`, `runtime.md` section 3): the `source:<package-id>/<name>`
// scheduler job runs one headless session with role `poll` as a child
// process. Its token goes only into the child's environment; the poll role's
// restrictions (api README 2.4) apply to every call it makes.

import { spawn } from "node:child_process";
import fs from "node:fs";
import { resolveCommand } from "plexus-plugin-sdk/command";
import { mintToken, PREFIX, sha256Hex } from "../auth/tokens.js";
import { endRows, stateEvent } from "../sessions/commands.js";

/**
 * @typedef {import("../scheduler/runner.js").JobRun} JobRun
 * @typedef {{ id: string, skill?: string, prompt?: string, tier?: string, mcp_read?: { server: string, tools: string[] }[] }} Schedule
 *
 * @typedef {object} SourceDeps
 * @property {{ call(id: string, method: string, params?: Record<string, unknown>): Promise<Record<string, any>> }} plugins
 * @property {string} dataDir The poll session's folder.
 * @property {{ nowMs(): number }} clock
 * @property {() => string} ids Session ids.
 * @property {(size: number) => Buffer} randomBytes
 * @property {() => { host: string, runtime: string }} plexus
 * @property {(a: { runtime: string, role: string, mcp_read?: { server: string, tools: string[] }[] }) => { permission_argv: string[] } | Promise<{ permission_argv: string[] }>} permissionsFor
 * @property {(source: string) => Schedule | null | undefined} schedules The
 *   manifest `schedules[]` item of a source `<package-id>/<name>`.
 * @property {(message: string, error: unknown) => void} [log]
 * @property {string} [prompts] Overrides the text of `prompts.md`.
 */

const PROMPTS_FILE = new URL(
  "../../../content/templates/prompts.md",
  import.meta.url,
);

/**
 * The first user turn of a poll run: the `poll` section of `prompts.md`.
 * @param {string | undefined} override
 * @param {Record<string, string>} values
 */
function pollPrompt(override, values) {
  const text = (override ?? fs.readFileSync(PROMPTS_FILE, "utf8")).replace(
    /\r\n?/g,
    "\n",
  );
  const parts = text.split(/^## (\S+)[ \t]*\n/m);
  const i = parts.indexOf("poll");
  if (i < 1 || i % 2 === 0) throw new Error("prompts.md has no section poll");
  return parts[i + 1]
    .replace(/\{\{(\w+)\}\}/g, (_m, key) => values[key] ?? "")
    .trim();
}

/**
 * Calls a plugin method; throws unless it answers ok.
 * @param {SourceDeps} deps
 * @param {string} plugin
 * @param {string} method
 * @param {Record<string, unknown>} params
 */
async function callOk(deps, plugin, method, params) {
  const res = await deps.plugins.call(plugin, method, params);
  if (res?.ok !== true) {
    throw new Error(
      `${plugin} ${method} failed: ${res?.code ?? "invalid"}: ${res?.reason ?? ""}`.trim(),
    );
  }
  return res;
}

/**
 * The agent-run source jobs and the source each live poll session runs.
 * @param {SourceDeps} deps
 */
export function createSources(deps) {
  /** @type {Map<string, string>} Session id to source. */
  const running = new Map();

  /**
   * The job of `source:<source>`.
   * @param {string} source `<package-id>/<name>`.
   * @returns {(run: JobRun) => Promise<void>}
   */
  function job(source) {
    const entry = `source:${source}`;
    const actor = `schedule:${entry}`;
    return async (run) => {
      const schedule = deps.schedules(source);
      if (!schedule) throw new Error(`${entry} is not declared by a package`);
      const { host, runtime } = deps.plexus();
      const hostId = `host-${host}`;
      const runtimeId = `runtime-${runtime}`;
      const tier = schedule.tier ?? "cheap";
      const model = String(
        (await callOk(deps, runtimeId, "model", { tier })).id,
      );
      const perms = await deps.permissionsFor({
        runtime: runtimeId,
        role: "poll",
        ...(schedule.mcp_read?.length ? { mcp_read: schedule.mcp_read } : {}),
      });
      const name = `poll-${source.replace("/", "-")}`;
      const prompt = pollPrompt(deps.prompts, {
        skill: schedule.skill ?? "",
        source,
        prompt: schedule.prompt ?? "",
      });
      const launch = await callOk(deps, runtimeId, "launch", {
        role: "poll",
        prompt,
        model,
        cwd: deps.dataDir,
        name,
        interactive: false,
        permission_argv: perms.permission_argv,
      });
      const argv = /** @type {string[]} */ (launch.argv);
      if (!Array.isArray(argv) || argv.length === 0) {
        throw new Error(`${runtimeId} launch returned no argv`);
      }

      const id = deps.ids();
      const token = mintToken(PREFIX.agent, deps.randomBytes);
      await run.writePath.run({
        command: "schedule.run",
        schedule: entry,
        actor,
        detail: "start",
        rows(tx) {
          tx.db
            .prepare(
              `INSERT INTO sessions (id, role, name, host, runtime, cwd, tier, model, report_to,
                 credential, token_sha256, state, created_at)
               VALUES (?, 'poll', ?, ?, ?, ?, ?, ?, 'user', 'agent', ?, 'starting', ?)`,
            )
            .run(
              id,
              name,
              hostId,
              runtimeId,
              deps.dataDir,
              tier,
              model,
              sha256Hex(token),
              tx.nowMs,
            );
          return {
            events: [
              {
                type: "session.started",
                actor,
                session: id,
                data: { role: "poll", host: hostId, name },
              },
            ],
          };
        },
      });
      running.set(id, source);
      try {
        await runChild(run, id, argv, launch, token);
      } finally {
        running.delete(id);
      }
    };

    /**
     * Runs the child, moves the session to `live` once it has started and
     * ends it when the process exits. Exit code 0 resolves.
     * @param {JobRun} run
     * @param {string} id
     * @param {string[]} argv
     * @param {Record<string, any>} launch
     * @param {string} token
     */
    async function runChild(run, id, argv, launch, token) {
      const stdin = typeof launch.stdin === "string" ? launch.stdin : null;
      const env = { ...process.env, ...launch.env, PLEXUS_TOKEN: token };
      const { command, args, windowsVerbatimArguments } = resolveCommand(
        argv,
        env,
      );
      const child = spawn(command, args, {
        cwd: deps.dataDir,
        env,
        windowsVerbatimArguments,
        stdio: [stdin === null ? "ignore" : "pipe", "ignore", "ignore"],
        signal: run.signal,
        windowsHide: true,
      });
      /** @type {Error | null} */
      let failure = null;
      /** @type {Promise<number | null>} */
      const exited = new Promise((resolve) => {
        child.once("close", (code) => resolve(code));
        child.once("error", (err) => {
          failure = err;
          if (child.pid === undefined) resolve(null);
        });
      });
      const started = await new Promise((resolve) => {
        child.once("spawn", () => resolve(true));
        child.once("error", () => resolve(false));
      });
      /** @param {import("node:sqlite").DatabaseSync} db */
      const row = (db) =>
        /** @type {any} */ (
          db.prepare("SELECT * FROM sessions WHERE id = ?").get(id)
        );
      if (started) {
        if (stdin !== null) {
          child.stdin?.on("error", () => {});
          child.stdin?.end(stdin);
        }
        await run.writePath.run({
          command: "schedule.run",
          schedule: entry,
          actor,
          detail: "live",
          rows(tx) {
            const r = row(tx.db);
            tx.db
              .prepare(
                "UPDATE sessions SET state = 'live', started_at = ?, last_seen_at = ?, rev = rev + 1 WHERE id = ?",
              )
              .run(tx.nowMs, tx.nowMs, id);
            return { events: [stateEvent(r, "starting", "live", actor)] };
          },
        });
      }
      const code = await exited;
      await run.writePath.run({
        command: "schedule.run",
        schedule: entry,
        actor,
        detail: "end",
        rows: (tx) => ({
          events: [
            endRows(
              /** @type {any} */ (deps),
              tx,
              row(tx.db),
              started ? "exited" : "spawn_failed",
              actor,
            ),
          ],
        }),
      });
      if (!started) {
        throw new Error(
          `${entry}: could not start ${argv[0]}: ${/** @type {Error | null} */ (failure)?.message ?? "error"}`,
        );
      }
      if (run.signal.aborted) throw new Error(`${entry} was stopped`);
      if (code !== 0) throw new Error(`${entry} exited with code ${code}`);
    }
  }

  return {
    job,
    /**
     * The source a live poll session runs, for the credential check of
     * `inbox.add` and `cursor.set`; null for any other session.
     * @param {string} session
     */
    pollSource: (session) => running.get(session) ?? null,
  };
}
