// `plexus init`, the folder steps (api cli.md section 6.1, steps 1 to 3):
// check Node and git, create the config folder and the data folder as git
// repositories, write `plexus.yaml`, and log each step. Each step skips when
// its result is already in place, so a re-run changes nothing.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { createGitLayer } from "../../../../core/git/index.js";
import { atomicWrite } from "../../../../core/store/documents/index.js";
import { FORMAT_VERSION } from "../../../../core/store/state/index.js";
import { GITIGNORE_LINES } from "../../../../core/store/write.js";
import { configDir, dataDir } from "../../folders.js";

const PLUGINS_DIR = fileURLToPath(
  new URL("../../../../../plugins/", import.meta.url),
);
const ANSWER_KEYS = ["data", "config", "host", "runtime", "login_item"];
/** Enabled by default besides the host and runtime plugins (PD8). */
const DEFAULT_INTEGRATIONS = ["integration-github"];
const MIN_NODE_MAJOR = 22;

/**
 * The CLI's dependencies plus the ones only `init` uses.
 * @typedef {import("../../index.js").Deps & {
 *   clock?: { nowMs(): number },
 *   isTTY?: boolean,
 *   prompt?: (question: string) => Promise<string>,
 *   nodeVersion?: string,
 *   pluginsDir?: string,
 * }} InitDeps
 */

class StepError extends Error {}

/** Design order of the defaults; the first installed one is the default. */
const PREFERRED = ["orca", "claude-code"];

/** @param {string} name */
const rank = (name) => {
  const i = PREFERRED.indexOf(name);
  return i === -1 ? PREFERRED.length : i;
};

/**
 * Names of the bundled plugins with this prefix, preferred ones first, then
 * by name.
 * @param {string} dir
 * @param {string} prefix
 */
async function installed(dir, prefix) {
  const names = await fs.readdir(dir).catch(() => []);
  return names
    .filter((n) => n.startsWith(prefix))
    .map((n) => n.slice(prefix.length))
    .sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
}

/** @param {string} file */
async function exists(file) {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

/**
 * Runs git with every `GIT_*` variable of this process removed.
 * @param {string[]} args
 * @returns {Promise<string>}
 */
function git(args) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!/^GIT_/i.test(k)) env[k] = v;
  }
  return new Promise((resolve, reject) => {
    execFile("git", args, { env, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout)),
    );
  });
}

/**
 * `20270303T100000Z`: the `<ts>` of `init-<ts>.log`.
 * @param {number} ms
 */
function stamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
}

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

/**
 * Commits the files a step wrote, as the server does.
 * @param {"data" | "config"} repo
 * @param {{ data: string, config: string }} folders
 * @param {string[]} paths
 * @param {{ nowMs(): number }} clock
 */
async function commit(repo, folders, paths, clock) {
  const layer = createGitLayer({
    dataDir: folders.data,
    configDir: folders.config,
    clock,
    log: () => {},
  });
  /** @type {import("../../../../core/git/index.js").CommitResult} */
  const r = await layer.commit(repo, { paths, command: "init", actor: "user" });
  if (!r.ok) throw new StepError(`git commit failed: ${r.error}`);
}

/**
 * @param {Record<string, unknown>} input The parsed `init` args.
 * @param {InitDeps} d
 * @returns {Promise<number>} 0, or 1 with the failed step named.
 */
export async function runInit(input, d) {
  const clock = d.clock ?? { nowMs: () => Date.now() };
  const nowMs = clock.nowMs();
  const ts = new Date(nowMs).toISOString();
  /** @type {string[]} */
  const pending = [];
  /** @type {string | null} */
  let logFile = null;

  // Lines wait in `pending` until the data folder exists.
  /** @param {number} step @param {string} msg @param {string} [level] */
  const log = async (step, msg, level = "info") => {
    d.stdout.write(`init: step ${step}: ${msg}\n`);
    pending.push(`${JSON.stringify({ ts, level, msg, step })}\n`);
    if (logFile) {
      await fs.mkdir(path.dirname(logFile), { recursive: true });
      await fs.appendFile(logFile, pending.splice(0).join(""));
    }
  };

  let step = 1;
  try {
    // Step 1: Node 22 or later and git on PATH.
    const nodeVersion = d.nodeVersion ?? process.versions.node;
    if (Number(nodeVersion.split(".")[0]) < MIN_NODE_MAJOR) {
      throw new StepError(
        `Node ${MIN_NODE_MAJOR} or later is needed; this is Node ${nodeVersion}`,
      );
    }
    try {
      await git(["--version"]);
    } catch {
      throw new StepError("git was not found on PATH");
    }
    await log(1, `Node ${nodeVersion} and git found`);

    // Step 2 starts with the answers; a flag wins over the answers file.
    step = 2;
    /** @type {Record<string, unknown>} */
    let answers = {};
    const unattended = input.yes === true || typeof input.answers === "string";
    if (typeof input.answers === "string") {
      const text = await fs.readFile(
        path.resolve(d.cwd, input.answers),
        "utf8",
      );
      answers = YAML.parse(text) ?? {};
      const unknown = Object.keys(answers).filter(
        (k) => !ANSWER_KEYS.includes(k),
      );
      if (unknown.length) {
        throw new StepError(
          `unknown keys in the answers file: ${unknown.join(", ")}`,
        );
      }
    }
    /** @param {string} key @returns {string | undefined} */
    const given = (key) => {
      const v = input[key] ?? answers[key];
      return typeof v === "string" && v ? v : undefined;
    };
    /** @param {string} p */
    const folder = (p) =>
      path.resolve(
        d.cwd,
        p === "~" || /^~[\\/]/.test(p) ? path.join(d.homedir, p.slice(1)) : p,
      );
    const configFlag = given("config");
    const dataFlag = given("data");
    const folders = {
      config: configFlag ? folder(configFlag) : configDir(d),
      data: dataFlag ? folder(dataFlag) : await dataDir(d),
    };

    // Step 2: the config folder.
    const { config, data } = folders;
    if (await exists(path.join(config, "plexus.yaml"))) {
      await log(2, `config folder ${config} already in place`);
    } else {
      const interactive =
        !unattended &&
        (d.isTTY ?? Boolean(process.stdin.isTTY && process.stdout.isTTY));
      const ask = d.prompt ?? terminalPrompt;
      const pluginsDir = d.pluginsDir ?? PLUGINS_DIR;
      /** @param {"host" | "runtime"} kind */
      const choose = async (kind) => {
        const names = await installed(pluginsDir, `${kind}-`);
        let value = given(kind);
        if (!value && input.yes === true) value = names[0];
        if (!value && interactive) {
          const label = `${kind[0].toUpperCase()}${kind.slice(1)}`;
          const reply = await ask(
            `${label} (${names.join(", ")}) [${names[0]}]: `,
          );
          value = reply.trim() || names[0];
        }
        if (!value) {
          throw new StepError(
            `no ${kind} given; use --${kind}, --yes or --answers`,
          );
        }
        if (!names.includes(value)) {
          throw new StepError(
            `${kind} ${value} is not installed; installed: ${names.join(", ")}`,
          );
        }
        return value;
      };
      const host = await choose("host");
      const runtime = await choose("runtime");

      if (!(await exists(path.join(config, ".git")))) {
        await git(["init", "--quiet", config]);
      }
      /** @type {[string, string][]} */
      const files = [
        [".gitignore", `${GITIGNORE_LINES.config.join("\n")}\n`],
        [path.join("config", "settings.yaml"), ""],
        [
          "plexus.yaml",
          YAML.stringify({
            format_version: FORMAT_VERSION,
            migrations: ["0001-initial"],
            host,
            runtime,
            plugins: [
              `host-${host}`,
              `runtime-${runtime}`,
              ...DEFAULT_INTEGRATIONS,
            ],
            send_policy: { github: { mode: "ask" } },
          }),
        ],
      ];
      const written = [];
      for (const [rel, text] of files) {
        const target = path.join(config, rel);
        if (await exists(target)) continue;
        await atomicWrite(target, text);
        written.push(target);
      }
      await commit("config", folders, written, clock);
      await log(
        2,
        `config folder ${config} created with host ${host} and runtime ${runtime}`,
      );
    }

    // Step 3: the data folder.
    step = 3;
    const gitignore = path.join(data, ".gitignore");
    const old = await fs.readFile(gitignore, "utf8").catch(() => "");
    const have = new Set(old.split(/\r?\n/));
    const missing = GITIGNORE_LINES.data.filter((l) => !have.has(l));
    const isRepo = await exists(path.join(data, ".git"));
    logFile = path.join(data, ".plexus", "logs", `init-${stamp(nowMs)}.log`);
    if (isRepo && missing.length === 0) {
      await log(3, `data folder ${data} already in place`);
    } else {
      if (!isRepo) await git(["init", "--quiet", data]);
      if (missing.length) {
        const sep = old && !old.endsWith("\n") ? "\n" : "";
        await atomicWrite(gitignore, `${old}${sep}${missing.join("\n")}\n`);
      }
      await commit("data", folders, [gitignore], clock);
      await log(3, `data folder ${data} created`);
    }
    const location = path.join(config, "location.json");
    if (
      data !== path.join(d.homedir, "plexus-data") &&
      !(await exists(location))
    ) {
      await atomicWrite(location, `${JSON.stringify({ data })}\n`);
      await log(3, `location.json points at ${data}`);
    }
    return 0;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    d.stderr.write(`plexus: init: step ${step} failed: ${msg}\n`);
    try {
      await log(step, `failed: ${msg}`, "error");
    } catch {}
    return 1;
  }
}
