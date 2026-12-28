// Config proposals (behaviour `proposals.md`; data `documents.md` section
// 13; api `commands/config.md`): `config.edit`, `config.propose`,
// `config.listProposals`, `config.applyProposal`, `config.rejectProposal` and
// `custom.propose`; and the user's own edits, `config.files` and
// `config.saveFile`. A session edits a copy in its workspace; the server checks
// them against the allowed paths, their schemas and the layer rules, and
// records their hashes. Applying, by the user or by the `auto` policy,
// rechecks every hash and copies exactly the bytes it checked.

import { execFile } from "node:child_process";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import {
  agentMcpProblems,
  applyPlexusDefaults,
  autoWhenProblems,
  loadSettings,
} from "../config/index.js";
import { reviewerLeftovers } from "../config/reviewer-mode.ts";
import { jcsSha256, sha256Hex } from "../jcs/index.js";
import {
  changedOverrides,
  frontMatterYaml,
  normaliseLineEndings,
  recordOverrides,
  resolveLayers,
  splitFrontMatter,
} from "../layers/index.js";
import { CommandError } from "../registry/errors.js";
import { paginate } from "../registry/paging.js";
import { validate } from "../schemas/index.js";
import { THEMES_FILE } from "../themes/index.ts";
import { isoWithOffset } from "../time/index.js";
import { unifiedDiff } from "./diff.js";
import {
  dropManifest,
  makeFolder,
  readManifest,
  restartReasons,
  saveManifest,
} from "./edit-copy.ts";
import { configEffects } from "./effects.ts";

/**
 * @typedef {import("../server/handlers.js").Handler} Handler
 * @typedef {import("../server/handlers.js").HandlerContext} HandlerContext
 * @typedef {import("../layers/index.js").Layer} Layer
 * @typedef {import("../layers/index.js").Finding} Finding
 *
 * @typedef {object} ProposalDeps
 * @property {string} dataDir
 * @property {string} configDir
 * @property {{ db: import("node:sqlite").DatabaseSync }} state
 * @property {() => Record<string, any>} [settings] For the timezone.
 * @property {() => Record<string, any>} [plexus] The current plexus.yaml;
 *   its `proposals.custom` decides an `auto` apply (LY-3b).
 * @property {() => Layer[] | Promise<Layer[]>} [layers] The core, package and
 *   user layers, in resolver order.
 * @property {() => string[] | Promise<string[]>} [packageIds] Installed
 *   package ids, for `custom.propose`.
 * @property {{ nowMs(): number }} [clock] For the date of a CHANGES.md entry.
 * @property {{ flush(): Promise<void>, enabled(): boolean }} [commits] Runs
 *   the queued commits now, so an apply can return its commit id; with
 *   `enabled()` false (`git_commits: false`) no commit is made.
 * @property {(next: Record<string, any>) => void} [setPlexus] Receives
 *   plexus.yaml after an applied proposal changes it.
 * @property {(settings: Record<string, any>) => void} [setSettings] Receives
 *   the effective settings after an applied proposal changes them.
 * @property {import("../config/index.js").Env} [env]
 * @property {() => import("../config/index.js").PackageDefaults[]} [packageDefaults]
 *
 * @typedef {{ path: string, rule: string, message: string }} ProposalError
 * @typedef {{ path: string, bytes: Buffer | null, large: boolean }} FoundFile
 *   `bytes` is null for anything but a regular file at most MAX_FILE_BYTES.
 * @typedef {{ path: string, sha256: string | null, base_sha256: string | null }} StoredFile
 *   `sha256` is null for a file the proposal deletes.
 * @typedef {{ path: string, bytes: Buffer | null, base: Buffer | null }} Change
 *   One file to write; `bytes` is null to delete it.
 */

/** The commands `createProposalCommands` answers. */
export const PROPOSAL_COMMANDS = Object.freeze([
  "custom.propose",
  "config.edit",
  "config.files",
  "config.saveFile",
  "config.propose",
  "config.editProposal",
  "config.applyProposal",
  "config.rejectProposal",
  "config.listProposals",
]);

/** Rule 1: the largest proposed file. */
export const MAX_FILE_BYTES = 256 * 1024;

const EXACT_PATHS = new Set([
  "plexus.yaml",
  "config/settings.yaml",
  "config/profile.md",
  THEMES_FILE,
]);
const PREFIX_PATHS = [
  "custom/roles/",
  "custom/skills/",
  "custom/fragments/",
  "custom/job-types/",
];
/** A proposal holding one of these is tier `protected` (S18). */
const PROTECTED_PATHS = new Set(["plexus.yaml", THEMES_FILE]);
/**
 * Settings keys (dotted paths under the merged settings) that a proposal may
 * not turn on without the user: a `config/settings.yaml` proposal that sets
 * one to `true` is tier `protected` (config.md, section 2).
 */
const PROTECTED_SETTINGS = [
  ["plugins", "integration-github", "allow_default_branch_push"],
];

/**
 * @param {any} value a parsed settings file
 * @param {string[]} keys
 */
function settingAt(value, keys) {
  let cur = value;
  for (const k of keys) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}

/**
 * Whether a proposed settings file turns on a protected setting the current
 * file does not already have on.
 *
 * @param {any} proposed
 * @param {string | null} baseText the current file, or null
 */
function enablesProtectedSetting(proposed, baseText) {
  // An unreadable current file counts as having nothing on.
  const base = (baseText === null ? null : parsed(baseText)) ?? {};
  return PROTECTED_SETTINGS.some(
    (keys) =>
      settingAt(proposed, keys) === true && settingAt(base, keys) !== true,
  );
}
/** Rule 2: the schema each YAML config file validates against. */
const YAML_SCHEMAS = {
  "plexus.yaml": "plexus-yaml",
  "config/settings.yaml": "settings",
};

/**
 * @param {StoredFile[]} files @param {boolean} protectedSetting
 * @returns {"protected" | "custom"}
 */
const tierOf = (files, protectedSetting) =>
  protectedSetting || files.some((f) => PROTECTED_PATHS.has(f.path))
    ? "protected"
    : "custom";

/** @param {string} rel */
function allowed(rel) {
  return EXACT_PATHS.has(rel) || PREFIX_PATHS.some((p) => rel.startsWith(p));
}

/** @param {unknown} e */
function isMissing(e) {
  const code = /** @type {{ code?: string }} */ (e)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * @param {string} file
 * @returns {Promise<Buffer | null>}
 */
async function readOrNull(file) {
  try {
    return await fs.readFile(file);
  } catch (e) {
    if (isMissing(e) || /** @type {any} */ (e)?.code === "EISDIR") return null;
    throw e;
  }
}

// The agent writes the proposal folder: a file there may be swapped for a
// symbolic link or a FIFO at any time. O_NOFOLLOW refuses a link in the last
// component and O_NONBLOCK keeps a FIFO from blocking the open; neither flag
// exists on Windows, where junctions are not files and FIFOs are not on disk.
const OPEN_FLAGS =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

/**
 * Reads `file` only when it is a regular file with one link and at most
 * `max` bytes.
 * @param {string} file
 * @param {number} [max]
 * @returns {Promise<Buffer | "large" | null>} Null when it is missing, a
 *   link or not a regular file; "large" when it is over `max`.
 */
async function readRegular(file, max = MAX_FILE_BYTES) {
  let fh;
  try {
    fh = await fs.open(file, OPEN_FLAGS);
  } catch (e) {
    const code = /** @type {any} */ (e)?.code;
    if (isMissing(e) || ["ELOOP", "EISDIR", "ENXIO", "EMLINK"].includes(code)) {
      return null;
    }
    throw e;
  }
  try {
    const stat = await fh.stat();
    // A second name for a file (a hard link) could be one the agent may not
    // read, such as .plexus/agent.token.
    if (!stat.isFile() || stat.nlink > 1) return null;
    if (stat.size > max) return "large";
    return await fh.readFile();
  } finally {
    await fh.close();
  }
}

/**
 * Every entry under `dir`, by path relative to it with "/", in path order.
 * Only regular files are read; anything else that is not a folder (a
 * symbolic link, a FIFO, a socket, a device) is listed with `bytes` null.
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {Promise<FoundFile[]>}
 */
async function walk(dir, prefix = "") {
  /** @type {FoundFile[]} */
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await walk(abs, rel)));
      continue;
    }
    const bytes = entry.isFile() ? await readRegular(abs) : null;
    out.push({
      path: rel,
      bytes: bytes === "large" ? null : bytes,
      large: bytes === "large",
    });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * A config file's value; null when it does not parse, so that a broken file
 * can still be replaced.
 * @param {string} text
 * @returns {any}
 */
function parsed(text) {
  try {
    return YAML.parse(text, { version: "1.2" });
  } catch {
    return null;
  }
}

/**
 * A YAML parse error by position only: the message of a `yaml` error quotes
 * the source lines, which must not reach a caller.
 * @param {unknown} e
 */
function parseError(e) {
  const at = /** @type {{ linePos?: { line: number, col: number }[] }} */ (e)
    ?.linePos?.[0];
  return at
    ? `YAML parse error at line ${at.line}, column ${at.col}`
    : "YAML parse error";
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

/**
 * @param {Buffer} bytes
 * @returns {string | null} Null when the bytes are not UTF-8 text.
 */
function asText(bytes) {
  if (bytes.includes(0)) return null;
  try {
    return UTF8.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * The user layer as it would be with the proposed files under `custom/`: each file adds a resource or replaces the one at its path.
 * @param {Layer | undefined} base
 * @param {{ path: string, text: string }[]} files
 * @param {ProposalError[]} errors Receives fragment front matter errors.
 * @param {Set<string>} [removed] Paths deleted.
 * @returns {Layer}
 */
function proposedUserLayer(base, files, errors, removed = new Set()) {
  /** @template {{ path?: string }} T @param {T[] | undefined} list */
  const kept = (list) =>
    (list ?? []).filter((x) => !removed.has(String(x.path)));
  const layer = {
    id: "user",
    type: /** @type {const} */ ("user"),
    version: null,
    roles: kept(base?.roles),
    skills: kept(base?.skills),
    fragments: kept(base?.fragments),
    jobTypes: kept(base?.jobTypes),
    problems: kept(base?.problems),
  };
  /**
   * @template {{ path: string }} T
   * @param {T[]} list
   * @param {T} item
   */
  const put = (list, item) => {
    const at = list.findIndex((x) => x.path === item.path);
    if (at === -1) list.push(item);
    else list[at] = item;
    list.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  };
  const name = (/** @type {string} */ file) =>
    path.posix.basename(file).replace(/\.(md|ya?ml)$/, "");
  for (const f of files) {
    const parts = f.path.split("/");
    if (parts[0] !== "custom") continue;
    if (parts[1] === "roles" && parts.length === 3 && f.path.endsWith(".md")) {
      put(layer.roles, { name: name(f.path), text: f.text, path: f.path });
    } else if (
      parts[1] === "skills" &&
      parts.length === 4 &&
      parts[3] === "SKILL.md"
    ) {
      layer.problems = layer.problems.filter((p) => p.path !== f.path);
      put(layer.skills, { name: parts[2], text: f.text, path: f.path });
    } else if (
      parts[1] === "fragments" &&
      parts.length === 3 &&
      f.path.endsWith(".md")
    ) {
      const { frontMatter } = splitFrontMatter(normaliseLineEndings(f.text));
      let value;
      try {
        value = YAML.parse(frontMatterYaml(frontMatter), { version: "1.2" });
      } catch (e) {
        errors.push({
          path: f.path,
          rule: "schema fragment",
          message: parseError(e),
        });
        continue;
      }
      const result = validate("fragment", value);
      if (frontMatter === "" || !result.ok) {
        const e = result.errors[0];
        errors.push({
          path: f.path,
          rule: "schema fragment",
          message: e ? `${e.pointer || "/"}: ${e.message}` : "no front matter",
        });
        continue;
      }
      put(layer.fragments, {
        stem: name(f.path),
        roles: value.roles,
        ...(value.job_types ? { job_types: value.job_types } : {}),
        ...(value.modes ? { modes: value.modes } : {}),
        text: f.text,
        path: f.path,
      });
    } else if (
      parts[1] === "job-types" &&
      parts.length === 3 &&
      f.path.endsWith(".yaml")
    ) {
      put(layer.jobTypes, { name: name(f.path), text: f.text, path: f.path });
    }
  }
  return layer;
}

/** @param {Finding} f */
const findingKey = (f) => `${f.path}\0${f.rule}\0${f.message}`;

// plexus.yaml, settings and plain Markdown are not front matter documents of
// a kind the store knows: a kind with no grammar writes the text as given
// (as `config.set` does).
const RAW_KIND = "Run record";
const CHANGES_FILE = "custom/CHANGES.md";
const MOVED_ON =
  "the config file changed since you copied it; copy again with config.edit under a new name and redo the change";

/**
 * The `<kind>:<name>` of a Change entry (documents.md 1.4) for a file under
 * `custom/`, or null for a file outside it.
 * @param {string} rel
 * @returns {string | null}
 */
export function changeName(rel) {
  const parts = rel.split("/");
  if (parts[0] !== "custom") return null;
  const stem = (/** @type {string} */ f) => f.replace(/\.[^.]*$/, "");
  const last = parts[parts.length - 1];
  switch (parts[1]) {
    case "skills":
      return `skill:${parts[2]}`;
    case "fragments":
      return `fragment:${stem(parts.slice(2).join("/"))}`;
    case "roles":
      return `role:${stem(last)}`;
    case "job-types":
      return `job_type:${stem(last)}`;
    default:
      return `${parts[1]}:${stem(last)}`;
  }
}

/**
 * Top-level keys whose values differ between two YAML texts.
 * @param {string | null} before
 * @param {string} after
 * @returns {string[]}
 */
function changedKeys(before, after) {
  /** @param {string | null} text @returns {Record<string, unknown>} */
  const parse = (text) => {
    try {
      const v = text === null ? null : YAML.parse(text, { version: "1.2" });
      return v !== null && typeof v === "object" ? v : {};
    } catch {
      return {};
    }
  };
  const a = parse(before);
  const b = parse(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .sort();
}

/**
 * The newest commit of the config repository that touched `rel`, or null.
 * @param {string} configDir
 * @param {string} rel
 * @returns {Promise<string | null>}
 */
function lastCommit(configDir, rel) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^GIT_/i.test(key)) env[key] = value;
  }
  Object.assign(env, { GIT_LITERAL_PATHSPECS: "1", GIT_TERMINAL_PROMPT: "0" });
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      ["log", "-1", "--format=%H", "--", rel],
      { cwd: configDir, env, timeout: 30000, windowsHide: true },
      (err, stdout) => {
        const sha = String(stdout ?? "").trim();
        resolve(!err && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null);
      },
    );
    child.stdin?.end();
  });
}

/**
 * The proposing session's box (proposals.md "Messages"): the session while
 * it has not ended; else the job orchestrator's box when one holds the
 * job's lease; else the orchestrator's.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {Record<string, any>} row
 */
function proposerBox(db, row) {
  const s = /** @type {{ state: string } | undefined} */ (
    db.prepare("SELECT state FROM sessions WHERE id = ?").get(row.session)
  );
  if (s && s.state !== "ended") return `session:${row.session}`;
  const lease = db
    .prepare("SELECT 1 FROM role_leases WHERE role = ?")
    .get(`job_orchestrator:${row.job}`);
  return lease ? `role:job_orchestrator:${row.job}` : "role:orchestrator";
}

/**
 * Inserts the `notice` about a decided proposal into the proposer's box and
 * returns its `message.created` event.
 * @param {import("../store/state/index.js").WriteTransaction} tx
 * @param {Record<string, any>} row
 * @param {string} from The message's `from_actor`.
 * @param {string} actor The event actor.
 * @param {"applied" | "rejected"} state
 * @param {string} [note]
 */
function noticeProposer(tx, row, from, actor, state, note) {
  const id = tx.nextId();
  const mailbox = proposerBox(tx.db, row);
  const data =
    note === undefined
      ? { proposal: row.id, state }
      : { proposal: row.id, state, note };
  tx.db
    .prepare(
      `INSERT INTO messages (id, mailbox, kind, from_actor, job, run, body, data, created_at)
       VALUES (?, ?, 'notice', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      mailbox,
      from,
      row.job,
      row.run,
      `Proposal ${row.name} ${state}${note === undefined ? "." : `: ${note}`}`,
      JSON.stringify(data),
      tx.nowMs,
    );
  return {
    type: "message.created",
    actor,
    job: row.job,
    run: row.run,
    data: { message_id: id, mailbox, kind: "notice" },
  };
}

/**
 * A user decision's `via`: `dashboard` for the cookie, `tray` for the user
 * token (api README 2.3).
 * @param {import("../registry/credentials.js").Caller} caller
 */
const userVia = (caller) =>
  /** @type {{ browser?: string }} */ (caller).browser === undefined
    ? "tray"
    : "dashboard";

/**
 * @param {ProposalDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createProposalCommands(deps) {
  const db = () => deps.state.db;
  const timezone = () => deps.settings?.().timezone ?? "system";
  const configFile = (/** @type {string} */ rel) =>
    path.join(deps.configDir, ...rel.split("/"));

  /**
   * Rules 1 to 4 of documents.md 13 over the proposed files.
   * @param {FoundFile[]} found
   * @param {import("./edit-copy.ts").Manifest | null} [manifest] The hashes
   *   the copy started from: a file left as it was is no change, one missing
   *   is deleted, and one whose config file moved on is refused.
   * @returns {Promise<{ errors: ProposalError[], stored: StoredFile[], protectedSetting: boolean }>}
   */
  async function check(found, manifest = null) {
    /** @type {ProposalError[]} */
    const errors = [];
    /** @type {StoredFile[]} */
    const stored = [];
    /** @type {{ path: string, text: string }[]} */
    const texts = [];
    let protectedSetting = false;
    for (const f of found) {
      const fail = (
        /** @type {string} */ rule,
        /** @type {string} */ message,
      ) => errors.push({ path: f.path, rule, message });
      if (!allowed(f.path)) {
        fail("allowed paths", "this path may not be proposed");
        continue;
      }
      if (f.large) {
        fail("size", `larger than ${MAX_FILE_BYTES} bytes`);
        continue;
      }
      if (f.bytes === null) {
        fail(
          "allowed paths",
          "only regular files with one link may be proposed, not symbolic links, hard links or special files",
        );
        continue;
      }
      const text = asText(f.bytes);
      if (text === null) {
        fail("text", "not UTF-8 text");
        continue;
      }
      const base = await readOrNull(configFile(f.path));
      if (manifest) {
        const start = manifest[f.path] ?? null;
        if (sha256Hex(f.bytes) === start || base?.equals(f.bytes)) continue;
        if ((base === null ? null : sha256Hex(base)) !== start) {
          fail("changed since", MOVED_ON);
          continue;
        }
      }
      if (base?.equals(f.bytes)) {
        fail("identical", "identical to the config file");
        continue;
      }
      const kind = /** @type {Record<string, string>} */ (YAML_SCHEMAS)[f.path];
      if (kind) {
        let value;
        try {
          value = YAML.parse(text, { version: "1.2" }) ?? {};
        } catch (e) {
          fail(`schema ${kind}`, parseError(e));
          continue;
        }
        const [leftover] =
          kind === "plexus-yaml" ? reviewerLeftovers(value) : [];
        if (leftover) {
          fail(`schema ${kind}`, leftover.message);
          continue;
        }
        const result = validate(kind, value);
        if (!result.ok) {
          const e = result.errors[0];
          fail(`schema ${kind}`, `${e.pointer || "/"}: ${e.message}`);
          continue;
        }
        // The agent_mcp and auto_when rules the schema cannot state (config.md,
        // section 2).
        const [mcp] =
          kind === "plexus-yaml"
            ? [
                ...agentMcpProblems(value.agent_mcp),
                ...autoWhenProblems(value.send_policy),
              ]
            : [];
        if (mcp) {
          fail(`schema ${kind}`, `${mcp.key} ${mcp.message}`);
          continue;
        }
        // Plexus's own record, once it is there.
        const before =
          kind === "plexus-yaml" && base !== null ? parsed(asText(base)) : null;
        const own = ["format_version", "migrations"].find(
          (k) =>
            before?.[k] !== undefined &&
            JSON.stringify(before[k]) !== JSON.stringify(value?.[k]),
        );
        if (own) {
          fail(`schema ${kind}`, `${own} is Plexus's own record; leave it`);
          continue;
        }
        if (
          kind === "settings" &&
          enablesProtectedSetting(value, base === null ? null : asText(base))
        ) {
          protectedSetting = true;
        }
      }
      texts.push({ path: f.path, text });
      stored.push({
        path: f.path,
        sha256: sha256Hex(f.bytes),
        base_sha256: base === null ? null : sha256Hex(base),
      });
    }
    /** @type {Set<string>} */
    const removed = new Set();
    const present = new Set(found.map((f) => f.path));
    for (const [rel, start] of Object.entries(manifest ?? {})) {
      if (present.has(rel) || !allowed(rel)) continue;
      const base = await readOrNull(configFile(rel));
      if (base === null) continue;
      const fail = (
        /** @type {string} */ rule,
        /** @type {string} */ message,
      ) => errors.push({ path: rel, rule, message });
      if (rel === "plexus.yaml") {
        fail("allowed paths", "plexus.yaml cannot be deleted");
      } else if (sha256Hex(base) !== start) {
        fail("changed since", MOVED_ON);
      } else {
        removed.add(rel);
        stored.push({ path: rel, sha256: null, base_sha256: start });
      }
    }
    stored.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    // Rule 3: the layer rules over the user layer as it would be after.
    if (stored.some((f) => f.path.startsWith("custom/"))) {
      const layers = (await deps.layers?.()) ?? [];
      const others = layers.filter((l) => l.type !== "user");
      const user = layers.find((l) => l.type === "user");
      const before = new Set(
        resolveLayers(layers)
          .findings.filter((f) => f.severity === "error")
          .map(findingKey),
      );
      const paths = new Set(stored.map((f) => f.path));
      const after = resolveLayers([
        ...others,
        proposedUserLayer(user, texts, errors, removed),
      ]);
      for (const f of after.findings) {
        if (f.severity !== "error") continue;
        if (!paths.has(f.path) && before.has(findingKey(f))) continue;
        errors.push({
          path: f.path,
          rule: f.rule ?? "layers",
          message: f.message,
        });
      }
    }
    return { errors, stored, protectedSetting };
  }

  /**
   * A proposed file's bytes, when it is a regular file whose real path is
   * its place in the proposal folder and whose hash is the recorded one.
   * @param {string} dataDir The data folder's real path.
   * @param {string} folder The row's `path`.
   * @param {StoredFile} f
   * @returns {Promise<Buffer | null>}
   */
  async function proposedBytes(dataDir, folder, f) {
    const file = path.join(dataDir, ...folder.split("/"), ...f.path.split("/"));
    let real;
    try {
      real = await fs.realpath(file);
    } catch (e) {
      if (isMissing(e) || /** @type {any} */ (e)?.code === "ELOOP") return null;
      throw e;
    }
    if (real !== file) return null;
    const bytes = await readRegular(file);
    if (!Buffer.isBuffer(bytes) || sha256Hex(bytes) !== f.sha256) return null;
    return bytes;
  }

  /**
   * The Proposal of a `proposals` row, with each file's diff against the
   * config file now.
   * @param {Record<string, any>} row
   * @param {boolean} [text] With each proposed file's whole text.
   */
  async function view(row, text = false) {
    /** @type {StoredFile[]} */
    const stored = JSON.parse(row.files);
    const dataDir = await fs.realpath(deps.dataDir);
    const files = [];
    /** @type {import("./effects.ts").TextChange[]} */
    const changes = [];
    for (const f of stored) {
      const current = await readOrNull(configFile(f.path));
      const currentText = current === null ? null : current.toString("utf8");
      if (f.sha256 === null) {
        changes.push({ path: f.path, before: currentText, after: null });
        files.push({
          path: f.path,
          change: "delete",
          sha256: null,
          base_sha256: f.base_sha256,
          diff: unifiedDiff(f.path, currentText, null),
        });
        continue;
      }
      // The proposed side is shown only while the file is the one proposed,
      // reached with no symbolic link below the data folder; otherwise the
      // diff is just its headers, as the proposal can no longer be applied.
      const proposed = await proposedBytes(dataDir, row.path, f);
      if (proposed !== null) {
        changes.push({
          path: f.path,
          before: currentText,
          after: proposed.toString("utf8"),
        });
      }
      files.push({
        path: f.path,
        change: f.base_sha256 === null ? "add" : "modify",
        sha256: f.sha256,
        base_sha256: f.base_sha256,
        diff:
          proposed === null
            ? unifiedDiff(f.path, currentText, currentText ?? "")
            : unifiedDiff(f.path, currentText, proposed.toString("utf8")),
        ...(text && proposed !== null
          ? { text: proposed.toString("utf8") }
          : {}),
      });
    }
    const tz = timezone();
    const decision = row.decision === null ? null : JSON.parse(row.decision);
    return {
      id: row.id,
      job: row.job,
      run: row.run,
      name: row.name,
      state: row.state,
      reason: row.reason,
      tier: row.tier,
      files,
      effects: row.state === "proposed" ? configEffects(changes) : [],
      ...(text && row.state === "proposed"
        ? {
            restart: restartReasons(
              changes.map((c) => ({
                path: c.path,
                keys:
                  c.path in YAML_SCHEMAS
                    ? changedKeys(c.before, c.after ?? "")
                    : [],
              })),
            ),
          }
        : {}),
      sha256: jcsSha256({ id: row.id, files: stored }),
      proposed_by: { credential: "agent", session: row.session },
      decision:
        decision === null
          ? null
          : {
              by: decision.by,
              via: decision.via,
              at: isoWithOffset(Number(row.decided_at), tz),
              note: decision.note ?? null,
            },
      commit: row.commit_id ?? null,
      created: isoWithOffset(Number(row.created_at), tz),
      updated: isoWithOffset(Number(row.decided_at ?? row.created_at), tz),
    };
  }

  /**
   * @param {import("node:sqlite").DatabaseSync} d
   * @param {string} rel
   */
  function taken(d, rel) {
    if (d.prepare("SELECT 1 FROM proposals WHERE path = ?").get(rel)) {
      throw new CommandError(
        "conflict",
        `A proposal named ${path.posix.basename(rel)} exists in ${path.posix.dirname(path.posix.dirname(rel))}.`,
      );
    }
  }

  /**
   * @param {string} id
   * @returns {Record<string, any>}
   */
  function load(id) {
    const row = /** @type {Record<string, any> | undefined} */ (
      db().prepare("SELECT * FROM proposals WHERE id = ?").get(id)
    );
    if (!row) {
      throw new CommandError("not_found", `Proposal ${id} does not exist.`);
    }
    return row;
  }

  /** @param {Record<string, any>} row */
  function notProposed(row) {
    return new CommandError(
      "conflict",
      `Proposal ${row.name} is ${row.state}, not proposed.`,
    );
  }

  /**
   * Step 1 of applying: each proposed file is still the regular file it was,
   * with its recorded hash, and each config file it replaces still has its
   * recorded base hash. Returns the bytes checked, so exactly those are
   * written.
   * @param {Record<string, any>} row
   * @returns {Promise<Change[]>}
   */
  async function verify(row) {
    /** @type {StoredFile[]} */
    const stored = JSON.parse(row.files);
    const dataDir = await fs.realpath(deps.dataDir);
    const out = [];
    /** @type {string[]} */
    const stale = [];
    for (const f of stored) {
      const bytes =
        f.sha256 === null ? null : await proposedBytes(dataDir, row.path, f);
      const base = await readOrNull(configFile(f.path));
      const baseHash = base === null ? null : sha256Hex(base);
      if ((bytes === null && f.sha256 !== null) || baseHash !== f.base_sha256)
        stale.push(f.path);
      else out.push({ path: f.path, bytes, base });
    }
    if (stale.length > 0) {
      throw new CommandError(
        "conflict",
        `Proposal ${row.name} changed since it was proposed: ${stale.join(", ")}. Propose again.`,
        { paths: stale },
      );
    }
    return out;
  }

  /**
   * Writes the changed files and an entry for each file under `custom/` in
   * CHANGES.md. Returns the keys that differ in the YAML files.
   * @param {import("../write/index.js").DocumentWriter} docs
   * @param {Change[]} files
   * @param {string} reason
   */
  async function writeChanges(docs, files, reason) {
    /** @type {{ file: string, keys: string[] }[]} */
    const changed = [];
    /** @type {string[]} */
    const entries = [];
    const date = isoWithOffset(
      deps.clock?.nowMs() ?? Date.now(),
      timezone(),
    ).slice(0, 10);
    for (const f of files) {
      const text = f.bytes === null ? null : f.bytes.toString("utf8");
      if (text === null) await docs.remove(configFile(f.path));
      else await docs.write(configFile(f.path), text, RAW_KIND);
      if (f.path in YAML_SCHEMAS) {
        changed.push({
          file: f.path,
          keys: changedKeys(f.base?.toString("utf8") ?? null, text ?? ""),
        });
      }
      // Open pages load their colours again on `config.changed`.
      if (f.path === THEMES_FILE) changed.push({ file: f.path, keys: [] });
      const name = changeName(f.path);
      if (name !== null) {
        entries.push(
          `- ${date} ${name}${text === null ? " (deleted)" : ""} — ${reason}`,
        );
      }
    }
    if (entries.length > 0) {
      const current =
        (await readOrNull(configFile(CHANGES_FILE)))?.toString("utf8") ??
        "# Changes\n";
      const head = current.replace(/\n*$/, "\n");
      const sep = /^- /m.test(head) ? "" : "\n";
      await docs.write(
        configFile(CHANGES_FILE),
        `${head}${sep}${entries.join("\n")}\n`,
        RAW_KIND,
      );
    }
    return changed;
  }

  /**
   * Takes written files into the running server. Returns what still needs a
   * restart.
   * @param {Change[]} files
   * @param {{ file: string, keys: string[] }[]} changed
   */
  async function afterWrite(files, changed) {
    // A skill's folder goes with its last file.
    for (const f of files) {
      const m = /^custom\/skills\/[^/]+/.exec(f.path);
      if (f.bytes === null && m) {
        await fs.rmdir(path.dirname(configFile(f.path))).catch(() => {});
        await fs.rmdir(configFile(m[0])).catch(() => {});
      }
    }
    await reload(files.map((f) => f.path));
    return restartReasons(
      files.map((f) => ({
        path: f.path,
        keys: changed.find((c) => c.file === f.path)?.keys ?? [],
      })),
    );
  }

  /**
   * The caller's session and the folder of its proposal `name`.
   * @param {Record<string, any>} args
   * @param {HandlerContext} ctx
   * @param {string} command
   */
  function placeOf(args, ctx, command) {
    // A user has no session to record and edits config files directly
    // (coordinator ruling, SCR-092). The registry lists `usage`, not
    // `forbidden`, for these commands, and step 4 must let every listed
    // caller through (api R2).
    if (ctx.caller.credential !== "agent" || !ctx.caller.session) {
      throw new CommandError(
        "usage",
        `${command} needs the token of an agent session.`,
      );
    }
    const session = ctx.caller.session;
    const own =
      /** @type {{ job: string | null, run: string | null } | undefined} */ (
        db().prepare("SELECT job, run FROM sessions WHERE id = ?").get(session)
      );
    const job = args.job ?? own?.job ?? null;
    if (job === null) {
      throw new CommandError("usage", "Name the job with job.");
    }
    const run = args.run ?? (job === own?.job ? (own?.run ?? null) : null);
    const rel =
      run === null
        ? `jobs/${job}/notes/proposals/${args.name}`
        : `jobs/${job}/runs/${run}/work/proposals/${args.name}`;
    taken(db(), rel);
    return { session, own, job, run, rel };
  }

  /** Every config file a proposal may change, with its bytes. */
  async function configFiles() {
    /** @type {{ path: string, bytes: Buffer }[]} */
    const out = [];
    for (const top of [...EXACT_PATHS, "custom"]) {
      const stat = await fs.lstat(configFile(top)).catch(() => null);
      if (stat?.isFile()) {
        const bytes = await readRegular(configFile(top));
        if (Buffer.isBuffer(bytes)) out.push({ path: top, bytes });
      } else if (stat?.isDirectory()) {
        for (const f of await walk(configFile(top), top)) {
          if (f.bytes !== null && allowed(f.path) && !EXACT_PATHS.has(f.path)) {
            out.push({ path: f.path, bytes: f.bytes });
          }
        }
      }
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  /**
   * Applies a proposal (proposals.md "Applying"), as one write: the hash
   * checks under the store lock, the files and the CHANGES.md entries, then
   * the row, its events and the notice. A failure restores the files and
   * leaves the proposal `proposed`. Then commits the config repository and
   * records the commit id.
   * @param {HandlerContext} ctx
   * @param {string} id
   * @param {{ by: "user" | "policy", via: string, actor: string, confirm?: string }} how
   */
  async function applyProposal(ctx, id, how) {
    let row = load(id);
    /** @type {Change[]} */
    let files = [];
    /** @type {{ file: string, keys: string[] }[]} */
    let changed = [];
    /** @type {Layer[]} */
    let layers = [];
    await ctx.write({
      job: row.job,
      detail: row.name,
      actor: how.actor,
      async check() {
        row = load(id);
        if (row.state !== "proposed") throw notProposed(row);
        if (how.confirm !== undefined) {
          const current = jcsSha256({
            id: row.id,
            files: JSON.parse(row.files),
          });
          if (how.confirm !== current) {
            throw new CommandError(
              "conflict",
              `The confirm hash is not the current hash of proposal ${row.name}.`,
              { current },
            );
          }
        }
        files = await verify(row);
      },
      async documents(docs) {
        changed = await writeChanges(docs, files, row.reason);
        layers = (await deps.layers?.()) ?? [];
      },
      rows(tx) {
        const now = /** @type {Record<string, any>} */ (
          tx.db.prepare("SELECT * FROM proposals WHERE id = ?").get(id)
        );
        if (now.state !== "proposed") throw notProposed(now);
        tx.db
          .prepare(
            `UPDATE proposals SET state = 'applied', decided_at = ?, decision = ?, rev = rev + 1
             WHERE id = ?`,
          )
          .run(tx.nowMs, JSON.stringify({ by: how.by, via: how.via }), id);
        dropManifest(tx.db, row.path);
        recordOverrides(
          tx.db,
          layers,
          files.map((f) => f.path),
        );
        return {
          events: [
            {
              type: "proposal.state",
              actor: how.actor,
              job: row.job,
              run: row.run,
              data: {
                proposal_id: id,
                name: row.name,
                from: "proposed",
                to: "applied",
                tier: row.tier,
                reason: row.reason,
              },
            },
            ...changed.map((c) => ({
              type: "config.changed",
              actor: how.actor,
              data: c,
            })),
            noticeProposer(
              tx,
              row,
              how.by === "user" ? "user" : "server",
              how.actor,
              "applied",
            ),
          ],
        };
      },
    });
    const restart = await afterWrite(files, changed);
    if (deps.commits?.enabled()) {
      await deps.commits.flush();
      const written = files.find((f) => f.bytes !== null) ?? files[0];
      const commit = await lastCommit(deps.configDir, written.path);
      if (commit !== null) {
        await ctx.write({
          job: row.job,
          detail: row.name,
          actor: how.actor,
          rows(tx) {
            tx.db
              .prepare(
                "UPDATE proposals SET commit_id = ?, rev = rev + 1 WHERE id = ?",
              )
              .run(commit, id);
          },
        });
      }
    }
    return { ...(await view(load(id))), restart };
  }

  /**
   * Hands a changed plexus.yaml or settings file to the running server, as
   * `policy.set` and `config.set` do; `plugins` and `packages` take effect
   * at restart, and `host` and `runtime` change through their own commands.
   * @param {string[]} paths
   */
  async function reload(paths) {
    if (paths.includes("plexus.yaml") && deps.setPlexus && deps.plexus) {
      try {
        const text = await fs.readFile(configFile("plexus.yaml"), "utf8");
        const p = applyPlexusDefaults(YAML.parse(text, { version: "1.2" }));
        deps.setPlexus({
          ...deps.plexus(),
          send_policy: p.send_policy,
          proposals: p.proposals,
          retention: p.retention,
          agent_mcp: p.agent_mcp,
          start_options: p.start_options,
        });
      } catch {
        // The file passed its schema at propose time; a later failure is
        // reported by `doctor` and at the next start.
      }
    }
    if (paths.includes("config/settings.yaml") && deps.setSettings) {
      try {
        const loaded = await loadSettings({
          configDir: deps.configDir,
          env: deps.env ?? {},
          packageDefaults: deps.packageDefaults?.() ?? [],
        });
        deps.setSettings(loaded.settings);
      } catch {
        // As above: `doctor` reports invalid effective settings.
      }
    }
  }

  return {
    async "config.edit"(args, ctx) {
      const { job, rel } = placeOf(args, ctx, "config.edit");
      const dataDir = await fs.realpath(deps.dataDir);
      if (!(await fs.stat(path.join(dataDir, "jobs", job)).catch(() => null))) {
        throw new CommandError("not_found", `Job ${job} does not exist.`);
      }
      const folder = await makeFolder(dataDir, rel);
      if (folder === null) {
        throw new CommandError(
          "invalid",
          `The folder ${rel} is reached through a symbolic link.`,
        );
      }
      if ((await fs.readdir(folder)).length > 0) {
        throw new CommandError(
          "conflict",
          `The folder ${rel} already has files. Edit those, or pick another name.`,
        );
      }
      const files = await configFiles();
      for (const f of files) {
        const file = path.join(folder, ...f.path.split("/"));
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, f.bytes, { flag: "wx" });
      }
      await ctx.write({
        job,
        detail: args.name,
        rows(tx) {
          saveManifest(
            tx.db,
            rel,
            Object.fromEntries(files.map((f) => [f.path, sha256Hex(f.bytes)])),
          );
        },
      });
      return { folder, files: files.map((f) => f.path) };
    },

    async "config.files"(args) {
      const all = await configFiles();
      const files = all.filter((f) => !args.path || f.path === args.path);
      if (args.path && files.length === 0) {
        throw new CommandError("not_found", `${args.path} does not exist.`);
      }
      const { overrides } = resolveLayers((await deps.layers?.()) ?? []);
      const changed = changedOverrides(db(), overrides);
      const builtIn = overrides.find((o) => o.path === args.path)?.base;
      return {
        files: files.map((f) => ({
          path: f.path,
          sha256: sha256Hex(f.bytes),
          built_in_changed: changed.has(f.path),
          ...(args.path ? { text: f.bytes.toString("utf8") } : {}),
          ...(builtIn === undefined ? {} : { built_in_text: builtIn }),
        })),
      };
    },

    async "config.saveFile"(args, ctx) {
      const bytes = args.text === null ? null : Buffer.from(args.text, "utf8");
      const base = args.base_sha256 ?? null;
      const { errors } = await check(
        bytes === null
          ? []
          : [{ path: args.path, bytes, large: bytes.length > MAX_FILE_BYTES }],
        base === null ? {} : { [args.path]: base },
      );
      if (errors.some((e) => e.rule === "changed since")) {
        throw new CommandError(
          "conflict",
          `${args.path} changed since you opened it. Open it again.`,
          { paths: [args.path] },
        );
      }
      if (errors.length > 0) {
        throw new CommandError("invalid", errors[0].message, { errors });
      }
      const old = await readOrNull(configFile(args.path));
      if (bytes && old?.equals(bytes)) {
        // Saved as it is, to keep it although the built-in version changed.
        const { overrides } = resolveLayers((await deps.layers?.()) ?? []);
        const problem = overrides.find((o) => o.path === args.path)?.problem;
        if (problem) {
          throw new CommandError(
            "invalid",
            `${args.path} is not in use: ${problem}.`,
          );
        }
      }
      const effects = configEffects([
        {
          path: args.path,
          before: old === null ? null : old.toString("utf8"),
          after: args.text,
        },
      ]);
      if (args.dry_run) return { path: args.path, effects };
      /** @type {Change[]} */
      let files = [];
      /** @type {{ file: string, keys: string[] }[]} */
      let changed = [];
      /** @type {Layer[]} */
      let layers = [];
      const actor = /** @type {string} */ (ctx.actor);
      await ctx.write({
        detail: args.path,
        async check() {
          const now = await readOrNull(configFile(args.path));
          if ((now === null ? null : sha256Hex(now)) !== base) {
            throw new CommandError(
              "conflict",
              `${args.path} changed since you opened it. Open it again.`,
              { paths: [args.path] },
            );
          }
          const same = bytes === null ? now === null : now?.equals(bytes);
          files = same ? [] : [{ path: args.path, bytes, base: now }];
        },
        async documents(docs) {
          changed = await writeChanges(docs, files, "Edited in Settings");
          layers = (await deps.layers?.()) ?? [];
        },
        rows(tx) {
          recordOverrides(tx.db, layers, [args.path]);
          return {
            events: changed.map((c) => ({
              type: "config.changed",
              actor,
              data: c,
            })),
          };
        },
      });
      return {
        path: args.path,
        sha256: bytes === null ? null : sha256Hex(bytes),
        effects,
        restart: await afterWrite(files, changed),
      };
    },

    async "config.propose"(args, ctx) {
      const { session, own, job, run, rel } = placeOf(
        args,
        ctx,
        "config.propose",
      );
      const folder = path.join(
        await fs.realpath(deps.dataDir),
        ...rel.split("/"),
      );
      /** @type {FoundFile[]} */
      let found;
      try {
        const stat = await fs.lstat(folder);
        if (!stat.isDirectory())
          throw Object.assign(new Error(), { code: "ENOENT" });
        // A link anywhere below the data folder would lead outside the
        // session's workspace.
        if ((await fs.realpath(folder)) !== folder) {
          throw new CommandError(
            "invalid",
            `The folder ${rel} is reached through a symbolic link.`,
            {
              errors: [
                {
                  path: rel,
                  rule: "allowed paths",
                  message: "the folder is reached through a symbolic link",
                },
              ],
            },
          );
        }
        found = await walk(folder);
      } catch (e) {
        if (!isMissing(e)) throw e;
        throw new CommandError(
          "not_found",
          `The folder ${rel} does not exist.`,
        );
      }
      if (found.length === 0) {
        throw new CommandError("invalid", `The folder ${rel} is empty.`, {
          errors: [{ path: rel, rule: "empty", message: "no files" }],
        });
      }
      const { errors, stored, protectedSetting } = await check(
        found,
        readManifest(db(), rel),
      );
      if (errors.length === 0 && stored.length === 0) {
        errors.push({
          path: rel,
          rule: "empty",
          message: "no file differs from the config folder",
        });
      }
      if (errors.length > 0) {
        throw new CommandError(
          "invalid",
          `Proposal ${args.name} is invalid: ${errors[0].path}: ${errors[0].message}`,
          { errors },
        );
      }
      const tier = tierOf(stored, protectedSetting);
      const actor = ctx.actor ?? `session:${session}`;
      const id = /** @type {string} */ (
        await ctx.write({
          job,
          detail: args.name,
          rows(tx) {
            taken(tx.db, rel);
            const id = tx.nextId();
            tx.db
              .prepare(
                `INSERT INTO proposals (id, job, run, name, path, session, reason, tier, files, state, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?)`,
              )
              .run(
                id,
                job,
                run,
                args.name,
                rel,
                session,
                args.reason,
                tier,
                JSON.stringify(stored),
                tx.nowMs,
              );
            return {
              result: id,
              events: [
                {
                  type: "proposal.state",
                  actor,
                  job,
                  run,
                  session,
                  data: {
                    proposal_id: id,
                    name: args.name,
                    from: null,
                    to: "proposed",
                    tier,
                    reason: args.reason,
                  },
                },
              ],
            };
          },
        })
      );
      // `auto` applies a custom proposal at once, but only from the
      // proposer's own folder: a worker naming another run's folder waits
      // for the user.
      const own_folder =
        run === (own?.run ?? null) && (own?.job == null || own.job === job);
      if (
        tier === "custom" &&
        own_folder &&
        deps.plexus?.().proposals?.custom === "auto"
      ) {
        try {
          return await applyProposal(ctx, id, {
            by: "policy",
            via: "auto",
            actor: "server",
          });
        } catch (e) {
          // A file changed since it was checked: it stays proposed.
          if (!(e instanceof CommandError && e.code === "conflict")) throw e;
        }
      }
      return view(load(id));
    },

    async "config.editProposal"(args, ctx) {
      const row = load(args.id);
      if (row.state !== "proposed") throw notProposed(row);
      const files = /** @type {StoredFile[]} */ (JSON.parse(row.files));
      const current = jcsSha256({ id: row.id, files });
      const changedError = () =>
        new CommandError(
          "conflict",
          `Proposal ${row.name} changed. Open it again.`,
          { current },
        );
      if (args.confirm !== current) throw changedError();
      const target = files.find((f) => f.path === args.path);
      if (!target || target.sha256 === null) {
        throw new CommandError(
          "not_found",
          `The proposal has no text for ${args.path}.`,
        );
      }
      const dataDir = await fs.realpath(deps.dataDir);
      const next = Buffer.from(args.text, "utf8");
      /** @type {FoundFile[]} */
      const found = [];
      /** @type {Buffer | null} */
      let old = null;
      for (const f of files) {
        if (f.sha256 === null) continue;
        const bytes = await proposedBytes(dataDir, row.path, f);
        if (bytes === null) throw changedError();
        const edited = f === target;
        if (edited) old = bytes;
        found.push({
          path: f.path,
          bytes: edited ? next : bytes,
          large: edited && next.length > MAX_FILE_BYTES,
        });
      }
      // The proposal's own files are the copy: one left out is its delete.
      const { errors, stored, protectedSetting } = await check(
        found,
        Object.fromEntries(
          files.flatMap((f) =>
            f.base_sha256 === null ? [] : [[f.path, f.base_sha256]],
          ),
        ),
      );
      if (errors.length === 0 && stored.length === 0) {
        errors.push({
          path: args.path,
          rule: "empty",
          message: "nothing would change any more; reject the proposal instead",
        });
      }
      if (errors.length > 0) {
        throw new CommandError("invalid", errors[0].message, { errors });
      }
      const file = path.join(
        dataDir,
        ...row.path.split("/"),
        ...args.path.split("/"),
      );
      await fs.writeFile(file, next);
      try {
        await ctx.write({
          job: row.job,
          detail: row.name,
          rows(tx) {
            const done = tx.db
              .prepare(
                `UPDATE proposals SET files = ?, tier = ?, rev = rev + 1
                 WHERE id = ? AND state = 'proposed' AND files = ?`,
              )
              .run(
                JSON.stringify(stored),
                tierOf(stored, protectedSetting),
                row.id,
                row.files,
              );
            if (Number(done.changes) !== 1) throw changedError();
          },
        });
      } catch (e) {
        await fs.writeFile(file, /** @type {any} */ (old));
        throw e;
      }
      return view(load(row.id), true);
    },

    async "config.applyProposal"(args, ctx) {
      return applyProposal(ctx, args.id, {
        by: "user",
        via: userVia(ctx.caller),
        actor: /** @type {string} */ (ctx.actor),
        confirm: args.confirm,
      });
    },

    async "config.rejectProposal"(args, ctx) {
      const row = load(args.id);
      const actor = /** @type {string} */ (ctx.actor);
      await ctx.write({
        job: row.job,
        detail: row.name,
        rows(tx) {
          const now = /** @type {Record<string, any>} */ (
            tx.db.prepare("SELECT * FROM proposals WHERE id = ?").get(row.id)
          );
          if (now.state !== "proposed") throw notProposed(now);
          const decision = {
            by: "user",
            via: userVia(ctx.caller),
            note: args.note,
          };
          tx.db
            .prepare(
              `UPDATE proposals SET state = 'rejected', decided_at = ?, decision = ?, rev = rev + 1
               WHERE id = ?`,
            )
            .run(tx.nowMs, JSON.stringify(decision), row.id);
          dropManifest(tx.db, row.path);
          return {
            events: [
              {
                type: "proposal.state",
                actor,
                job: row.job,
                run: row.run,
                data: {
                  proposal_id: row.id,
                  name: row.name,
                  from: "proposed",
                  to: "rejected",
                  tier: row.tier,
                  reason: row.reason,
                },
              },
              noticeProposer(tx, now, "user", actor, "rejected", args.note),
            ],
          };
        },
      });
      return view(load(row.id));
    },

    async "config.listProposals"(args, ctx) {
      const states = args.state ?? ["proposed"];
      /** @type {string[]} */
      const where = [`state IN (${states.map(() => "?").join(", ")})`];
      /** @type {(string | number)[]} */
      const params = [...states];
      for (const key of ["job", "id", "name"]) {
        if (args[key] !== undefined) {
          where.push(`${key} = ?`);
          params.push(args[key]);
        }
      }
      const rows = /** @type {Record<string, any>[]} */ (
        db()
          .prepare(
            `SELECT rowid AS rid, * FROM proposals WHERE ${where.join(" AND ")}
             ORDER BY created_at DESC, rowid DESC`,
          )
          .all(...params)
      );
      const page = paginate(
        "config.listProposals",
        /** @type {import("../registry/paging.js").Page} */ (ctx.page),
        rows,
        (r) => [-Number(r.created_at), -Number(r.rid)],
      );
      const items = [];
      for (const row of page.items)
        items.push(await view(row, args.id !== undefined));
      return { items, next_cursor: page.next_cursor };
    },

    async "custom.propose"(args) {
      for (const rel of args.paths) {
        const parts = String(rel).split("/");
        const ok =
          parts[0] === "custom" &&
          !parts.some((p) => p === "" || p === "." || p === "..") &&
          !rel.includes("\\");
        const stat = ok
          ? await fs.lstat(configFile(rel)).catch(() => null)
          : null;
        if (!stat?.isFile()) {
          throw new CommandError("not_found", `${rel} does not exist.`);
        }
      }
      const ids = (await deps.packageIds?.()) ?? [];
      if (args.package !== "core" && !ids.includes(args.package)) {
        throw new CommandError(
          "not_found",
          `Package ${args.package} does not exist.`,
        );
      }
      throw new CommandError(
        "unsupported",
        `No enabled integration can address the source of ${args.package}.`,
      );
    },
  };
}
