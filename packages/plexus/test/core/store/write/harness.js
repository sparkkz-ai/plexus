import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGitLayer } from "../../../../src/core/git/index.js";
import { createDocumentStore } from "../../../../src/core/store/documents/index.js";
import { openStateDb } from "../../../../src/core/store/state/index.js";
import { createWritePath } from "../../../../src/core/store/write.js";
import {
  commitFile,
  createClock,
  createIdGenerator,
  createTempFolders,
  initGitRepo,
} from "../../../helpers/index.js";

const EXAMPLES = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../../spec/data/examples",
);

/** @param {string} rel */
export function example(rel) {
  return fs.readFile(path.join(EXAMPLES, ...rel.split("/")), "utf8");
}

export const CARD = "jobs/node22/job.md";

/** Bounds every write path test, so a stuck wait fails instead of hanging. */
export const TEST_TIMEOUT_MS = 60000;
const HOOK_TIMEOUT_MS = 30000;
const GIT_TIMEOUT_MS = 30000;
export const BRIEF = "jobs/node22/runs/9/brief.md";

/**
 * @typedef {object} WriteHarness
 * @property {string} dataDir
 * @property {string} configDir
 * @property {ReturnType<typeof createClock>} clock
 * @property {import("../../../../src/core/store/state/index.js").StateDb} state
 * @property {ReturnType<typeof createDocumentStore>} store
 * @property {ReturnType<typeof createGitLayer>} git
 * @property {ReturnType<typeof createWritePath>} wp
 * @property {{ fn: () => void, ms: number, cancelled: boolean }[]} timers
 * @property {() => Promise<void>} fire Runs the scheduled timers, then waits for the flush.
 * @property {{ message: string, error: unknown }[]} logged
 * @property {{ failCommits: number }} inject Fails this many `git commit` runs.
 * @property {(rel: string, dir?: string) => string} abs
 * @property {(rel: string, dir?: string) => Promise<string | null>} read
 * @property {(rel: string, text: string, dir?: string) => Promise<void>} put
 * @property {(sql: string, ...args: any[]) => any[]} all
 * @property {(dir: string, args: string[]) => Promise<string>} gitOut
 * @property {(dir?: string) => Promise<string[]>} subjects Newest first.
 * @property {(dir?: string) => Promise<string>} status Porcelain status.
 * @property {(dir: string, rev: string) => Promise<string[]>} changed Paths a commit changed.
 * @property {(opts?: { crashed?: boolean }) => Promise<any>} restart
 *   Closes the database and starts a new write path, as a server restart.
 */

/**
 * Both folders as git repositories seeded with the node22 card and history
 * and the example `.gitignore` files, the state database, the document
 * store, the git layer and a write path with a manual timer.
 * @param {import("node:test").TestContext} t
 * @param {{ gitCommits?: boolean }} [options] `gitCommits: false` runs the
 *   git layer with `git_commits: false`: no commit and no git process per write.
 * @returns {Promise<WriteHarness>}
 */
export async function openWriteHarness(t, options = {}) {
  // Not given `t`: the database must close before the folder is removed.
  // `t.after` hooks run in the order added, and on Windows deleting the open
  // state.db fails and `fs.rm` retries at every folder level for minutes.
  const { rootDir, dataDir, configDir, cleanup } = await createTempFolders();
  const clock = createClock("2027-03-03T10:02:00.000Z");
  /** @type {WriteHarness} */
  const h = /** @type {any} */ ({
    dataDir,
    configDir,
    clock,
    timers: [],
    logged: [],
    inject: { failCommits: 0 },
  });
  t.after(
    async () => {
      try {
        if (h.state && !h.state.closed) await h.state.close();
      } finally {
        await cleanup();
      }
    },
    { timeout: HOOK_TIMEOUT_MS },
  );
  for (const dir of [dataDir, configDir]) await initGitRepo(dir);
  const seed = [
    [dataDir, ".gitignore", "gitignore.txt"],
    [dataDir, CARD, CARD],
    [dataDir, "jobs/node22/history.md", "jobs/node22/history.md"],
    [configDir, ".gitignore", "config-gitignore.txt"],
  ];
  for (const [dir, rel, src] of seed) {
    await commitFile(dir, rel, await example(src), `seed ${rel}`);
  }
  await commitFile(configDir, "plexus.yaml", "git_commits: true\n", "seed");
  const globalConfig = path.join(rootDir, "empty-gitconfig");
  await fs.writeFile(globalConfig, "");

  const idGenerator = createIdGenerator({ clock });
  const dbPath = path.join(dataDir, ".plexus", "state.db");

  /**
   * Git with stdin closed and a time limit, so no child can wait forever.
   * @type {import("../../../../src/core/git/index.js").ExecGit}
   */
  const spawnGit = (args, opts) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        "git",
        args,
        {
          cwd: opts.cwd,
          env: opts.env,
          encoding: opts.buffer ? "buffer" : "utf8",
          maxBuffer: 64 * 1024 * 1024,
          timeout: GIT_TIMEOUT_MS,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          if (err) reject(new Error(String(stderr) || err.message));
          else resolve(stdout);
        },
      );
      child.stdin?.on("error", () => {});
      child.stdin?.end(opts.input ?? "");
    });
  /** @type {import("../../../../src/core/git/index.js").ExecGit} */
  const execGit = (args, opts) => {
    if (args.includes("commit") && h.inject.failCommits > 0) {
      h.inject.failCommits -= 1;
      return Promise.reject(new Error("injected commit failure"));
    }
    return spawnGit(args, opts);
  };
  /** @type {NodeJS.ProcessEnv} */
  const readEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^GIT_/i.test(key)) readEnv[key] = value;
  }
  Object.assign(readEnv, {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_TERMINAL_PROMPT: "0",
  });

  const open = () => {
    h.state = openStateDb({ dbPath, clock, idGenerator });
    h.store = createDocumentStore({ dataDir, configDir, clock });
    h.git = createGitLayer({
      dataDir,
      configDir,
      clock,
      enabled: options.gitCommits !== false,
      env: { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: globalConfig },
      log: () => {},
      execGit,
    });
    h.wp = createWritePath({
      state: h.state,
      store: h.store,
      git: h.git,
      dataDir,
      configDir,
      timezone: "UTC",
      schedule: (fn, ms) => {
        const timer = { fn, ms, cancelled: false };
        h.timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      log: (message, error) => h.logged.push({ message, error }),
    });
  };
  open();

  h.fire = async () => {
    const due = h.timers.splice(0).filter((x) => !x.cancelled);
    for (const timer of due) timer.fn();
    await h.wp.flush();
  };
  h.abs = (rel, dir = dataDir) => path.join(dir, ...rel.split("/"));
  h.read = async (rel, dir = dataDir) => {
    try {
      return await fs.readFile(h.abs(rel, dir), "utf8");
    } catch (err) {
      if (/** @type {any} */ (err)?.code === "ENOENT") return null;
      throw err;
    }
  };
  h.put = async (rel, text, dir = dataDir) => {
    await fs.mkdir(path.dirname(h.abs(rel, dir)), { recursive: true });
    await fs.writeFile(h.abs(rel, dir), text);
  };
  h.all = (sql, ...args) => h.state.db.prepare(sql).all(...args);
  h.gitOut = async (dir, args) =>
    String(
      await spawnGit(["-c", "core.autocrlf=false", ...args], {
        cwd: dir,
        env: readEnv,
      }),
    );
  h.subjects = async (dir = dataDir) =>
    (await h.gitOut(dir, ["log", "--format=%s"])).split("\n").filter(Boolean);
  h.status = async (dir = dataDir) =>
    h.gitOut(dir, ["status", "--porcelain", "--untracked-files=all"]);
  h.changed = async (dir, rev) =>
    (await h.gitOut(dir, ["show", "--name-only", "--format=", rev]))
      .split("\n")
      .filter(Boolean)
      .sort();
  h.restart = async (opts = {}) => {
    await h.state.close();
    open();
    return h.wp.startup({ crashed: opts.crashed ?? false });
  };

  return h;
}

/**
 * A `job.log` command on node22 that also replaces the card's "Where I am"
 * section and sets one `meta` row.
 * @param {WriteHarness} h
 * @param {string} text
 * @param {Record<string, any>} [extra] Overrides command members.
 */
export function logCommand(h, text, extra = {}) {
  return {
    command: "job.log",
    actor: "user",
    job: "node22",
    detail: text,
    /** @param {any} docs */
    async documents(docs) {
      await docs.setSection(
        h.abs(CARD),
        "Job card",
        "Where I am",
        `Logged: ${text}`,
      );
    },
    /** @param {any} tx */
    rows(tx) {
      tx.db
        .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
        .run(`test:${text}`, text);
      return {
        result: { text },
        events: [
          { type: "job.log", actor: "user", job: "node22", data: { text } },
        ],
      };
    },
    ...extra,
  };
}

/**
 * Counts the lines of a text that contain `needle`.
 * @param {string | null} text
 * @param {string} needle
 */
export function count(text, needle) {
  return (text ?? "").split("\n").filter((l) => l.includes(needle)).length;
}
