// `plexus init` (api cli.md section 6.1): check Node and git, create the
// config folder and the data folder as git repositories by running migration
// step `0001-initial` and adding the chosen plugins to `plexus.yaml`,
// write both credentials, start the server (which writes the permission files
// and installs the skills), install the login item and open the dashboard.
// Each step skips when its result is already in place, so a re-run changes
// nothing. No token is printed or logged.

import { execFile } from "node:child_process";
import { randomBytes as nodeRandomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import {
  agentTokenPath,
  ensureAgentToken,
  mintToken,
  PREFIX,
  readAgentToken,
} from "../../../../core/auth/index.js";
import { createGitLayer } from "../../../../core/git/index.js";
import { applyStep, loadSteps } from "../../../../core/migrations/index.js";
import {
  createSecretStore,
  USER_TOKEN,
} from "../../../../core/secrets/index.js";
import { atomicWrite } from "../../../../core/store/documents/index.js";
import { GITIGNORE_LINES } from "../../../../core/store/write.js";
import { configDir, dataDir } from "../../folders.js";
import { findServer } from "../../server.js";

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
 *   secrets?: Pick<import("../../../../core/secrets/store.js").SecretStore, "has" | "set">,
 *   randomBytes?: (size: number) => Buffer,
 *   loginItem?: LoginItem,
 *   desktop?: boolean,
 * }} InitDeps
 *
 * The start-at-login item (cli.md section 6.2), built by PK-2.
 * @typedef {object} LoginItem
 * @property {(folders: { data: string, config: string }) => Promise<boolean>} exists
 * @property {(folders: { data: string, config: string }) => Promise<void>} install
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
 * Whether a desktop session is present, for opening the dashboard.
 * @param {string} platform
 * @param {Record<string, string | undefined>} env
 */
function hasDesktop(platform, env) {
  if (platform === "win32") return true;
  if (platform === "darwin") return !env.SSH_CONNECTION;
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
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
      // The step writes plexus.yaml, both .gitignore files, the empty folders
      // and state.db; init adds what only it knows.
      const initial = (await loadSteps()).find((x) => x.id === "0001-initial");
      await applyStep({
        step: /** @type {import("../../../../core/migrations/index.js").Step} */ (
          initial
        ),
        dataDir: data,
        configDir: config,
        clock,
        nextId: d.ids,
      });
      const yamlPath = path.join(config, "plexus.yaml");
      const doc = YAML.parseDocument(await fs.readFile(yamlPath, "utf8"));
      doc.set("host", host);
      doc.set("runtime", runtime);
      doc.set("plugins", [
        `host-${host}`,
        `runtime-${runtime}`,
        ...DEFAULT_INTEGRATIONS,
      ]);
      doc.set("send_policy", { github: { mode: "ask" } });
      await atomicWrite(yamlPath, String(doc));
      const settings = path.join(config, "config", "settings.yaml");
      if (!(await exists(settings))) await atomicWrite(settings, "");
      await commit(
        "config",
        folders,
        [path.join(config, ".gitignore"), settings, yamlPath],
        clock,
      );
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

    // Step 4: the agent file token, owner-only.
    step = 4;
    const platform = /** @type {NodeJS.Platform} */ (d.platform);
    const randomBytes = d.randomBytes ?? nodeRandomBytes;
    const agentFile = agentTokenPath(data);
    const hadToken = (await readAgentToken(data)) !== null;
    await fs.mkdir(path.dirname(agentFile), { recursive: true });
    await ensureAgentToken(data, {
      platform,
      execFile: d.execFile,
      randomBytes,
    });
    if (!hadToken) {
      await log(4, "agent file written, owner-only");
    } else if (
      platform !== "win32" &&
      ((await fs.stat(agentFile)).mode & 0o777) !== 0o600
    ) {
      await fs.chmod(agentFile, 0o600);
      await log(4, "agent file made owner-only");
    } else {
      await log(4, "agent file already in place");
    }

    // Step 5: the user token in the OS secret store.
    step = 5;
    const secrets = d.secrets ?? createSecretStore({ platform, env: d.env });
    if (await secrets.has(USER_TOKEN)) {
      await log(5, "user token already in the OS secret store");
    } else {
      try {
        await secrets.set(USER_TOKEN, mintToken(PREFIX.user, randomBytes));
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        throw new StepError(
          `the OS secret store refused the user token: ${why}`,
        );
      }
      await log(5, "user token created in the OS secret store");
    }

    // Steps 6 and 8 run `plexus start` and `plexus open` for these folders.
    const sub = {
      ...d,
      env: { ...d.env, PLEXUS_CONFIG_DIR: config },
      dataFlag: data,
    };

    // Step 6: the server; at start-up it writes the permission files and
    // installs the skills.
    step = 6;
    if (await findServer(data)) {
      await log(6, "server already running");
    } else {
      const code = await d.clientCommands.start({}, sub);
      if (code !== 0) throw new StepError(`plexus start exited ${code}`);
      await log(6, "server started");
    }

    // Step 7: start at login.
    step = 7;
    const loginItem = input.login_item ?? answers.login_item;
    if (loginItem === false) {
      await log(7, "login item skipped (--no-login-item)");
    } else if (!d.loginItem) {
      await log(7, "login item skipped: not available in this version");
    } else if (await d.loginItem.exists(folders)) {
      await log(7, "login item already in place");
    } else {
      await d.loginItem.install(folders);
      await log(7, "login item installed");
    }

    // Step 8: the dashboard, as `plexus open` does; the link is not printed.
    step = 8;
    if (!(d.desktop ?? hasDesktop(d.platform, d.env))) {
      await log(8, "no desktop session; run plexus open to sign in");
    } else {
      const code = await d.clientCommands.open({}, sub);
      if (code === 0) {
        await log(8, "dashboard opened");
      } else {
        const port = (await findServer(data))?.port;
        const msg = `could not open the dashboard; open http://127.0.0.1:${port}/ or run plexus open`;
        d.stderr.write(`plexus: init: step 8: ${msg}\n`);
        await log(8, msg, "warn");
      }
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
