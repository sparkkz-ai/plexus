// `plexus uninstall [--yes]` (cli.md section 6.4): asks unless `--yes`, stops
// the server with the user token, removes the login item, calls the runtime
// plugin's `installSkills` with an empty list, deletes the permission files,
// `location.json`, the agent file, the session token cache folder and the
// user token. The data and config folders are kept.

import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { DatabaseSync } from "node:sqlite";
import {
  installedPackages,
  readPlexus,
} from "../../../../core/assembler/assembly.js";
import { agentTokenPath } from "../../../../core/auth/index.js";
import { MCP_COMMAND } from "../../../../core/permissions/index.js";
import {
  createSecretStore,
  USER_TOKEN,
} from "../../../../core/secrets/index.js";
import { pluginDefs, SKILLS_KEY } from "../../../../core/server/plugins.js";
import {
  createSupervisor,
  osCacheDir,
} from "../../../../core/supervisor/index.js";
import { configDir, dataDir, sessionsDir } from "../../folders.js";
import { callCommand, findServer } from "../../server.js";

const QUESTION =
  "Uninstall Plexus? The data and config folders are kept. [y/N] ";
/** How long uninstall waits for the server to stop, as `plexus start` waits. */
const STOP_WAIT_MS = 15000;
const POLL_MS = 200;
/** The question was answered no (cli.md section 5). */
const DECLINED = 4;

/**
 * @typedef {{ data: string, config: string }} Folders
 *
 * The CLI's dependencies plus the ones only `uninstall` uses.
 * @typedef {import("../../index.js").Deps & {
 *   clock?: { nowMs(): number },
 *   sleep?: (ms: number) => Promise<unknown>,
 *   isTTY?: boolean,
 *   prompt?: (question: string) => Promise<string>,
 *   secrets?: { get(account: string): Promise<string | null>, delete(account: string): Promise<void> },
 *   removeSkills?: (o: RemoveSkillsOptions) => Promise<void>,
 * }} UninstallDeps
 *
 * @typedef {Folders & {
 *   env: Record<string, string | undefined>,
 *   platform: string,
 *   homedir: string,
 *   defs?: import("../../../../core/supervisor/index.js").PluginDef[],
 * }} RemoveSkillsOptions
 *   `defs`: the plugin definitions; default: the bundled and installed ones.
 */

/** @param {string} question */
async function terminalPrompt(question) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** @param {unknown} err */
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/**
 * Starts the configured runtime plugin, calls `installSkills` with an empty
 * list, and forgets that plugin's last install hash so a later `init`
 * installs the skills again.
 * @param {RemoveSkillsOptions} o
 */
export async function removeSkills(o) {
  const plexus = await readPlexus(o.config);
  const runtime = `runtime-${plexus.runtime}`;
  const log = () => {};
  const defs =
    o.defs ??
    (await pluginDefs(await installedPackages(o.data, plexus, log), log));
  const def = defs.find((x) => x.id === runtime);
  if (!def) throw new Error(`plugin ${runtime} is not installed`);
  const platform = /** @type {NodeJS.Platform} */ (o.platform);
  const supervisor = createSupervisor({
    plugins: [def],
    env: o.env,
    platform,
    cacheDir: osCacheDir({ env: o.env, platform, home: o.homedir }),
    dataDir: o.data,
    plexusVersion: "",
    clock: {
      nowMs: () => Date.now(),
      toISOString: () => new Date().toISOString(),
    },
    timers: { setTimeout, clearTimeout },
    resolveSecret: () => null,
  });
  try {
    await supervisor.startAll();
    const res = await supervisor.call(runtime, "installSkills", {
      skills: [],
      mcp_command: [...MCP_COMMAND],
    });
    if (res?.ok !== true) {
      throw new Error(
        `${res?.code ?? "internal"}: ${res?.reason ?? ""}`.trim(),
      );
    }
  } finally {
    await supervisor.shutdown();
  }
  const stateDb = path.join(o.data, ".plexus", "state.db");
  if (await fs.stat(stateDb).catch(() => null)) {
    const db = new DatabaseSync(stateDb);
    try {
      db.prepare("DELETE FROM plugin_state WHERE key = ? AND plugin = ?").run(
        SKILLS_KEY,
        runtime,
      );
    } finally {
      db.close();
    }
  }
}

/**
 * @param {{ yes?: boolean }} input
 * @param {UninstallDeps} d
 * @returns {Promise<number>}
 */
export async function runUninstall(input, d) {
  const data = await dataDir({ ...d, flag: d.dataFlag });
  const config = configDir(d);
  const folders = { data, config };

  if (input.yes !== true) {
    if (!(d.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY))) {
      d.stderr.write(
        "plexus: uninstall: no terminal to confirm; run plexus uninstall --yes\n",
      );
      return DECLINED;
    }
    const answer = await (d.prompt ?? terminalPrompt)(QUESTION);
    if (!/^y(es)?$/i.test(answer.trim())) return DECLINED;
  }

  const secrets =
    d.secrets ??
    createSecretStore({
      platform: /** @type {NodeJS.Platform} */ (d.platform),
      env: d.env,
    });
  let failed = false;
  /** @param {string} what @param {() => Promise<unknown>} fn */
  const step = async (what, fn) => {
    try {
      await fn();
    } catch (err) {
      failed = true;
      d.stderr.write(`plexus: uninstall: ${what} failed: ${errorText(err)}\n`);
    }
  };
  /** @param {string} p */
  const rm = (p) => fs.rm(p, { recursive: true, force: true, maxRetries: 3 });

  await step("stopping the server", async () => {
    const server = await findServer(data);
    if (!server) return;
    const token = await secrets.get(USER_TOKEN);
    if (!token) throw new Error("no user token in the OS secret store");
    const { json } = await callCommand(server.port, "server.stop", {}, token);
    if (json?.ok !== true) {
      throw new Error(`${json?.error?.code}: ${json?.error?.message}`);
    }
    const clock = d.clock ?? { nowMs: () => Date.now() };
    const sleep =
      d.sleep ??
      ((/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms)));
    const until = clock.nowMs() + STOP_WAIT_MS;
    while (await findServer(data)) {
      if (clock.nowMs() >= until) throw new Error("the server did not stop");
      await sleep(POLL_MS);
    }
  });
  await step("removing the login item", async () => {
    await d.loginItem?.remove(folders);
    await rm(path.join(data, ".plexus", "start-login.mjs"));
  });
  await step("removing the skills", () =>
    (d.removeSkills ?? removeSkills)({
      ...folders,
      env: d.env,
      platform: d.platform,
      homedir: d.homedir,
    }),
  );
  await step("deleting the permission files", () =>
    rm(path.join(data, ".plexus", "permissions")),
  );
  await step("deleting location.json", () =>
    rm(path.join(config, "location.json")),
  );
  await step("deleting the agent file", () => rm(agentTokenPath(data)));
  await step("deleting the session token cache", () => rm(sessionsDir(d)));
  await step("deleting the user token", () => secrets.delete(USER_TOKEN));

  d.stdout.write(
    `Plexus uninstalled. Kept the data folder ${data} and the config folder ${config}.\n`,
  );
  return failed ? 1 : 0;
}
