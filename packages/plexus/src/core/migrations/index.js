// The start-up format check and migration runner (behaviour migrations.md,
// data operations.md section 1).

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";
import { appendEvents } from "../events/index.js";
import { formatCommitMessage } from "../git/index.js";
import { createUlidGenerator } from "../ids/index.js";
import {
  atomicWrite,
  normaliseBody,
  normaliseText,
  renderDocument,
  serialiseFrontMatter,
} from "../store/documents/index.js";
import { scanSections } from "../store/documents/parse.js";
import { FORMAT_VERSION, stateDbPath } from "../store/state/index.js";

/** The core's step folder (operations.md section 1.3). */
export const STEPS_DIR = fileURLToPath(
  new URL("../../../migrations/", import.meta.url),
);

/**
 * @typedef {{ target: string, op: string, detail?: string }} Change
 *
 * @typedef {object} ParsedFile
 * @property {string} raw
 * @property {Record<string, any> | null} frontMatter
 * @property {string} preamble
 * @property {{ name: string, body: string }[]} sections
 *
 * @typedef {object} FolderAccess
 * @property {string} root Absolute path of the folder.
 * @property {(glob: string) => Promise<string[]>} list
 * @property {(file: string) => Promise<ParsedFile>} read
 * @property {(file: string, doc: string | Partial<ParsedFile>) => Promise<void>} write
 * @property {(from: string, to: string) => Promise<void>} move
 * @property {(file: string) => Promise<void>} remove
 *
 * @typedef {object} StepContext
 * @property {boolean} dryRun
 * @property {FolderAccess} docs
 * @property {FolderAccess} config
 * @property {DatabaseSync} db
 * @property {(line: string) => void} log
 *
 * @typedef {object} Step
 * @property {string} id
 * @property {number} from
 * @property {number} to
 * @property {string} describe
 * @property {(ctx: StepContext) => Promise<{ changes: Change[] }>} apply
 *
 * @typedef {(args: string[], opts: { cwd: string, env: NodeJS.ProcessEnv }) => Promise<string | Buffer>} ExecGit
 */

/** A refusal to start: `invalid` with the three versions (operations.md 1.2). */
export class MigrationError extends Error {
  /**
   * @param {string} message
   * @param {{ format_version: number | null, server_format_version: number, user_version: number }} details
   */
  constructor(message, details) {
    super(message);
    this.name = "MigrationError";
    this.code = "invalid";
    this.details = details;
  }
}

/**
 * Converts a glob (`*`, `?`, `**`, `{a,b}`) to a regular expression source.
 * @param {string} glob
 * @returns {string}
 */
function globSource(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      const slash = glob[i + 2] === "/";
      out += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (c === "*") {
      out += "[^/]*";
    } else if (c === "?") {
      out += "[^/]";
    } else if (c === "{") {
      let depth = 1;
      let start = i + 1;
      let j = i + 1;
      const parts = [];
      for (; j < glob.length; j++) {
        if (glob[j] === "{") depth++;
        else if (glob[j] === "}") depth--;
        if (depth === 0 || (depth === 1 && glob[j] === ",")) {
          parts.push(glob.slice(start, j));
          start = j + 1;
          if (depth === 0) break;
        }
      }
      out += `(?:${parts.map(globSource).join("|")})`;
      i = j;
    } else {
      out += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
  }
  return out;
}

/**
 * Splits text into front matter, preamble and sections, with no schema check.
 * @param {string} raw
 * @returns {ParsedFile}
 */
function parseFile(raw) {
  const text = normaliseText(raw);
  /** @type {Record<string, any> | null} */
  let frontMatter = null;
  let body = text;
  if (text.startsWith("---\n")) {
    const close = text.indexOf("\n---\n", 3);
    if (close !== -1) {
      frontMatter = YAML.parse(text.slice(4, close + 1)) ?? {};
      body = text.slice(close + 5);
    }
  }
  const scan = scanSections(body);
  return {
    raw,
    frontMatter,
    preamble: body.slice(0, scan.preambleEnd),
    sections: scan.sections.map((s) => ({
      name: s.name,
      body: normaliseBody(s.raw),
    })),
  };
}

/**
 * Renders parts; front matter keeps the step's key order.
 * @param {Partial<ParsedFile>} doc
 */
function renderFile(doc) {
  const fm =
    doc.frontMatter == null
      ? ""
      : `---\n${serialiseFrontMatter(doc.frontMatter, "Note")}---\n`;
  const body = renderDocument(
    {
      frontMatter: null,
      preamble: doc.preamble ?? "",
      sections: doc.sections ?? [],
    },
    "Note",
  );
  return fm + body;
}

/** @type {ExecGit} */
function defaultExecGit(args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, env, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        reject(new Error(String(stderr ?? "").trim() || err.message));
      },
    );
  });
}

/**
 * Runs git in `dir` as Plexus, with commit dates from the clock.
 * @param {ExecGit} execGit
 * @param {string} dir
 * @param {string[]} args
 * @param {{ gitEnv?: Record<string, string>, clock?: { nowMs(): number } }} [opts]
 */
function runGit(execGit, dir, args, opts = {}) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^GIT_/i.test(key)) env[key] = value;
  }
  Object.assign(env, opts.gitEnv, {
    GIT_TERMINAL_PROMPT: "0",
    GIT_LITERAL_PATHSPECS: "1",
  });
  if (opts.clock) {
    const date = `@${Math.floor(opts.clock.nowMs() / 1000)} +0000`;
    env.GIT_AUTHOR_DATE = date;
    env.GIT_COMMITTER_DATE = date;
  }
  const config = [
    ["user.name", "Plexus"],
    ["user.email", "plexus@localhost"],
    ["commit.gpgsign", "false"],
    ["core.hooksPath", os.devNull],
    ["core.autocrlf", "false"],
    ["core.quotePath", "false"],
    ["core.safecrlf", "false"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ["core.fsmonitor", "false"],
  ].flatMap(([k, v]) => ["-c", `${k}=${v}`]);
  return execGit([...config, ...args], { cwd: dir, env });
}

/** @param {string} file */
async function exists(file) {
  try {
    await fs.stat(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * File access for one folder, with paths relative to it (`ctx.docs`).
 * @param {string} root
 * @param {boolean} dryRun
 * @returns {FolderAccess}
 */
function folderAccess(root, dryRun) {
  /** @param {string} rel */
  const abs = (rel) => path.join(root, ...rel.split("/"));
  const guard = () => {
    if (dryRun) throw new Error("a migration dry run must not write");
  };
  /** @returns {Promise<string[]>} Every file that git does not ignore. */
  async function files() {
    if (await exists(path.join(root, ".git"))) {
      const out = await runGit(defaultExecGit, root, [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
      ]);
      const listed = [...new Set(String(out).split("\0").filter(Boolean))];
      const present = [];
      for (const f of listed) if (await exists(abs(f))) present.push(f);
      return present;
    }
    /** @type {string[]} */
    const found = [];
    /** @param {string} rel */
    const walk = async (rel) => {
      const entries = await fs.readdir(rel ? abs(rel) : root, {
        withFileTypes: true,
      });
      for (const e of entries) {
        const child = rel ? `${rel}/${e.name}` : e.name;
        if (child === ".git" || child === ".plexus") continue;
        if (e.isDirectory()) await walk(child);
        else found.push(child);
      }
    };
    await walk("");
    return found;
  }
  return {
    root,
    async list(glob) {
      const re = new RegExp(`^${globSource(glob)}$`);
      return (await files()).filter((f) => re.test(f)).sort();
    },
    async read(file) {
      return parseFile(await fs.readFile(abs(file), "utf8"));
    },
    async write(file, doc) {
      guard();
      let text;
      if (typeof doc === "string") text = doc;
      else if ("frontMatter" in doc || "preamble" in doc || "sections" in doc)
        text = renderFile(doc);
      else text = doc.raw ?? "";
      await atomicWrite(abs(file), text);
    },
    async move(from, to) {
      guard();
      await fs.mkdir(path.dirname(abs(to)), { recursive: true });
      await fs.rename(abs(from), abs(to));
    },
    async remove(file) {
      guard();
      await fs.rm(abs(file), { force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

/**
 * The `ctx` a step's `apply` receives (operations.md section 1.3).
 * @param {{ dataDir: string, configDir: string, db: DatabaseSync, dryRun: boolean, log: (line: string) => void }} options
 * @returns {StepContext}
 */
export function createStepContext({ dataDir, configDir, db, dryRun, log }) {
  return {
    dryRun,
    docs: folderAccess(dataDir, dryRun),
    config: folderAccess(configDir, dryRun),
    db,
    log,
  };
}

/**
 * Loads every step module in `dir`.
 * @param {string} [dir]
 * @returns {Promise<Step[]>}
 */
export async function loadSteps(dir = STEPS_DIR) {
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".mjs"));
  const steps = [];
  for (const name of names.sort()) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    steps.push(/** @type {Step} */ (mod.default));
  }
  return steps;
}

/** @param {DatabaseSync} db */
function rollbackQuietly(db) {
  try {
    db.exec("ROLLBACK");
  } catch {
    // No transaction was open.
  }
}

/**
 * `user_version` of `state.db`, or null when the database is missing or
 * empty (a fresh folder).
 * @param {string} dbPath
 * @returns {number | null}
 */
function readUserVersion(dbPath) {
  if (!existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const version = Number(
      db.prepare("PRAGMA user_version").get()?.user_version,
    );
    const tables = Number(
      db
        .prepare(
          "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )
        .get()?.n,
    );
    return version === 0 && tables === 0 ? null : version;
  } finally {
    db.close();
  }
}

/** @param {Change} c */
function changeLine(c) {
  return [c.op, c.target, c.detail].filter(Boolean).join(" ");
}

/** @param {number} ms */
const isoSeconds = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

/**
 * Runs one step (operations.md section 1.4 step 3): a dry run, then the real
 * apply inside a database transaction that also sets `user_version`, appends
 * `migration.applied` and records the step in `plexus.yaml`. On failure the
 * transaction is rolled back and `plexus.yaml` is left as it was. Commits are
 * the caller's.
 *
 * @param {object} options
 * @param {Step} options.step
 * @param {string} options.dataDir
 * @param {string} options.configDir
 * @param {{ nowMs(): number }} options.clock
 * @param {() => string} options.nextId
 * @param {DatabaseSync} [options.db] Default: `state.db`, opened and closed here.
 * @param {(line: string) => void} [options.log] Dry-run lines and step log lines.
 * @returns {Promise<Change[]>} The real apply's changes.
 */
export async function applyStep(options) {
  const { step, dataDir, configDir, clock, nextId } = options;
  const log = options.log ?? (() => {});
  const yamlPath = path.join(configDir, "plexus.yaml");
  let db = options.db;
  if (!db) {
    const dbPath = stateDbPath(dataDir);
    await fs.mkdir(path.dirname(dbPath), { recursive: true });
    db = new DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 5000;");
  }
  /** @param {boolean} dryRun */
  const ctx = (dryRun) =>
    createStepContext({
      dataDir,
      configDir,
      db: /** @type {DatabaseSync} */ (db),
      dryRun,
      log,
    });
  try {
    // The dry run's transaction is always rolled back.
    db.exec("BEGIN IMMEDIATE");
    let dry;
    try {
      dry = await step.apply(ctx(true));
    } finally {
      rollbackQuietly(db);
    }
    const dryChanges = dry?.changes ?? [];
    if (dryChanges.length === 0) {
      log(`dry run ${step.id}: 0 changes`);
    } else {
      log(`dry run ${step.id}: ${step.describe}`);
      for (const c of dryChanges) log(changeLine(c));
    }

    const old = await fs.readFile(yamlPath, "utf8").catch(() => null);
    const restore = () =>
      old === null
        ? fs.rm(yamlPath, { force: true })
        : atomicWrite(yamlPath, old);
    db.exec("BEGIN IMMEDIATE");
    try {
      const changes = (await step.apply(ctx(false)))?.changes ?? [];
      db.exec(`PRAGMA user_version = ${Number(step.to)}`);
      appendEvents({ db, nowMs: clock.nowMs(), nextId }, [
        {
          type: "migration.applied",
          actor: "server",
          data: { step: step.id, from: step.from, to: step.to },
        },
      ]);
      const next = YAML.parseDocument(old ?? "");
      next.set("format_version", step.to);
      const list = /** @type {string[]} */ (next.toJS()?.migrations ?? []);
      if (!list.includes(step.id)) next.set("migrations", [...list, step.id]);
      await atomicWrite(yamlPath, String(next));
      db.exec("COMMIT");
      return changes;
    } catch (err) {
      rollbackQuietly(db);
      await restore();
      throw err;
    }
  } finally {
    if (!options.db) db.close();
  }
}

/**
 * Brings the folders to this server's format at start-up (step `migrating`).
 * A refusal throws MigrationError and writes nothing; a failed step throws
 * its own error after logging it.
 *
 * @param {object} options
 * @param {string} options.dataDir
 * @param {string} options.configDir
 * @param {{ nowMs(): number }} options.clock
 * @param {() => string} [options.nextId] Event ids; a ULID generator on `clock` by default.
 * @param {(message: string, error: unknown) => void} [options.log]
 * @param {Step[]} [options.steps] Default: the core's `migrations/` folder.
 * @param {number} [options.formatVersion] C; default FORMAT_VERSION.
 * @param {Record<string, string>} [options.gitEnv] Added to git's environment.
 * @param {ExecGit} [options.execGit]
 * @returns {Promise<void>}
 */
export async function migrate(options) {
  const { dataDir, configDir, clock } = options;
  const C = options.formatVersion ?? FORMAT_VERSION;
  const execGit = options.execGit ?? defaultExecGit;
  const ids = options.nextId ? null : createUlidGenerator({ clock });
  const nextId = options.nextId ?? (() => /** @type {any} */ (ids).next());
  const yamlPath = path.join(configDir, "plexus.yaml");
  const dbPath = stateDbPath(dataDir);

  const yamlText = await fs.readFile(yamlPath, "utf8").catch(() => null);
  const yamlDoc = yamlText === null ? null : YAML.parseDocument(yamlText);
  const F = Number(yamlDoc?.get("format_version"));
  const U = readUserVersion(dbPath);
  const details = {
    format_version: Number.isInteger(F) ? F : null,
    server_format_version: C,
    user_version: U ?? 0,
  };
  if (!yamlDoc || !Number.isInteger(F)) {
    throw new MigrationError(
      `the folders are not initialised: ${yamlPath} has no format_version; run: plexus init`,
      details,
    );
  }
  if (F > C) {
    throw new MigrationError(
      `data is format ${F}; this Plexus supports ${C}; upgrade Plexus`,
      details,
    );
  }
  // A fresh folder: `opening_store` creates state.db.
  if (U === null && F === C) return;
  if (F !== U) {
    throw new MigrationError(
      `plexus.yaml is format ${F} but state.db is format ${U ?? 0}`,
      details,
    );
  }
  if (F === C) return;

  const applied = new Set(
    /** @type {string[]} */ (yamlDoc.toJS()?.migrations ?? []),
  );
  const available = options.steps ?? (await loadSteps());
  /** @type {Step[]} */
  const pending = [];
  for (let v = F; v < C; v++) {
    const step = available.find(
      (s) => s.from === v && s.to === v + 1 && !applied.has(s.id),
    );
    if (!step) {
      throw new MigrationError(
        `no migration step from format ${v} to ${v + 1}`,
        details,
      );
    }
    pending.push(step);
  }

  const ts = isoSeconds(clock.nowMs()).replace(/[-:]/g, "");
  const logPath = path.join(dataDir, ".plexus", "logs", `migrate-${ts}.log`);
  await fs.mkdir(path.dirname(logPath), { recursive: true });
  /** @type {string[]} */
  let buffered = [];
  /**
   * @param {"info" | "error"} level
   * @param {string} msg
   */
  const note = (level, msg) => {
    buffered.push(
      `${JSON.stringify({ ts: isoSeconds(clock.nowMs()), level, msg })}\n`,
    );
  };
  const flush = async () => {
    const text = buffered.join("");
    buffered = [];
    if (text) await fs.appendFile(logPath, text);
  };
  const plural = pending.length === 1 ? "" : "s";
  note("info", `format_version ${F} → ${C} (${pending.length} step${plural})`);
  await flush();

  const repos = [];
  if (yamlDoc.get("git_commits") !== false) {
    for (const dir of [dataDir, configDir]) {
      if (await exists(path.join(dir, ".git"))) repos.push(dir);
    }
  }
  /**
   * Commits every change in `dir`; with `allowEmpty`, even when there is none.
   * @param {string} dir
   * @param {string} message
   * @param {boolean} allowEmpty
   */
  const commit = async (dir, message, allowEmpty) => {
    /** @param {string[]} args */
    const git = (args) =>
      runGit(execGit, dir, args, { gitEnv: options.gitEnv, clock });
    await git(["add", "-A"]);
    const staged = String(await git(["status", "--porcelain"]));
    if (!staged && !allowEmpty) return;
    await git([
      "commit",
      "--quiet",
      "--no-verify",
      "--cleanup=verbatim",
      ...(allowEmpty ? ["--allow-empty"] : []),
      "-m",
      message,
    ]);
  };

  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000;");
    const backup = path.join(
      dataDir,
      ".plexus",
      "backups",
      `state-${F}-${ts}.db`,
    );
    await fs.mkdir(path.dirname(backup), { recursive: true });
    // A rerun in the same second keeps the first snapshot.
    if (!(await exists(backup))) db.prepare("VACUUM INTO ?").run(backup);

    const before = formatCommitMessage({
      subject: `plexus: before migrate to format ${C}`,
      actor: "server",
    });
    for (const dir of repos) await commit(dir, before, true);

    for (const step of pending) {
      try {
        const changes = await applyStep({
          step,
          dataDir,
          configDir,
          clock,
          nextId,
          db,
          log: (line) => note("info", line),
        });
        note("info", `applied ${step.id}: ${changes.length} changes`);
        await flush();
        const message = formatCommitMessage({
          subject: `plexus: migrate ${step.id} (format ${step.from} → ${step.to})`,
          lines: changes.map(changeLine),
          actor: "server",
        });
        for (const dir of repos) await commit(dir, message, false);
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        note("error", `${step.id} failed: ${text}`);
        await flush();
        options.log?.(`migration ${step.id} failed: ${text}`, err);
        throw err;
      }
    }
  } finally {
    db.close();
  }
}
