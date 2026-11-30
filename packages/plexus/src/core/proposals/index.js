// Config proposals, first part (behaviour `proposals.md`; data `documents.md`
// section 13; api `commands/config.md`): `config.propose`,
// `config.listProposals` and `custom.propose`. A session writes the proposed
// files into its workspace; the server checks them against the allowed
// paths, their schemas and the layer rules, and records their hashes. It
// never writes the config folder here: applying is LY-3b.

import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { jcsSha256, sha256Hex } from "../jcs/index.js";
import { resolveLayers } from "../layers/index.js";
import { frontMatterYaml } from "../layers/overlay.js";
import { normaliseLineEndings, splitFrontMatter } from "../layers/sections.js";
import { CommandError } from "../registry/errors.js";
import { paginate } from "../registry/paging.js";
import { isoWithOffset } from "../render/time.js";
import { validate } from "../schemas/index.js";
import { unifiedDiff } from "./diff.js";

/**
 * @typedef {import("../registry/handlers.js").Handler} Handler
 * @typedef {import("../registry/handlers.js").HandlerContext} HandlerContext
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
 *
 * @typedef {{ path: string, rule: string, message: string }} ProposalError
 * @typedef {{ path: string, bytes: Buffer | null, large: boolean }} FoundFile
 *   `bytes` is null for anything but a regular file at most MAX_FILE_BYTES.
 * @typedef {{ path: string, sha256: string, base_sha256: string | null }} StoredFile
 */

/** The commands `createProposalCommands` answers. */
export const PROPOSAL_COMMANDS = Object.freeze([
  "custom.propose",
  "config.propose",
  "config.listProposals",
]);

/** Rule 1: the largest proposed file. */
export const MAX_FILE_BYTES = 256 * 1024;

const EXACT_PATHS = new Set([
  "plexus.yaml",
  "config/settings.yaml",
  "config/profile.md",
  "custom/ui/tokens.css",
]);
const PREFIX_PATHS = [
  "custom/skills/",
  "custom/fragments/",
  "custom/overlays/",
  "custom/job-types/",
];
/** A proposal holding one of these is tier `protected` (S18). */
const PROTECTED_PATHS = new Set(["plexus.yaml", "custom/ui/tokens.css"]);
/** Rule 2: the schema each YAML config file validates against. */
const YAML_SCHEMAS = {
  "plexus.yaml": "plexus-yaml",
  "config/settings.yaml": "settings",
};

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
 * The user layer as it would be with the proposed files under `custom/`
 * (layers.md 1): each file adds a resource or replaces the one at its path.
 * @param {Layer | undefined} base
 * @param {{ path: string, text: string }[]} files
 * @param {ProposalError[]} errors Receives fragment front matter errors.
 * @returns {Layer}
 */
function proposedUserLayer(base, files, errors) {
  const layer = {
    id: "user",
    type: /** @type {const} */ ("user"),
    version: null,
    skills: [...(base?.skills ?? [])],
    fragments: [...(base?.fragments ?? [])],
    overlays: [...(base?.overlays ?? [])],
    jobTypes: [...(base?.jobTypes ?? [])],
    problems: [...(base?.problems ?? [])],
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
    if (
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
        text: f.text,
        path: f.path,
      });
    } else if (
      parts[1] === "overlays" &&
      parts.length === 4 &&
      ["roles", "skills", "fragments"].includes(parts[2]) &&
      f.path.endsWith(".md")
    ) {
      put(layer.overlays, { path: f.path, text: f.text });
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
   * @returns {Promise<{ errors: ProposalError[], stored: StoredFile[] }>}
   */
  async function check(found) {
    /** @type {ProposalError[]} */
    const errors = [];
    /** @type {StoredFile[]} */
    const stored = [];
    /** @type {{ path: string, text: string }[]} */
    const texts = [];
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
        const result = validate(kind, value);
        if (!result.ok) {
          const e = result.errors[0];
          fail(`schema ${kind}`, `${e.pointer || "/"}: ${e.message}`);
          continue;
        }
      }
      texts.push({ path: f.path, text });
      stored.push({
        path: f.path,
        sha256: sha256Hex(f.bytes),
        base_sha256: base === null ? null : sha256Hex(base),
      });
    }
    // Rule 3: the layer rules over the user layer as it would be after.
    if (texts.some((f) => f.path.startsWith("custom/"))) {
      const layers = (await deps.layers?.()) ?? [];
      const others = layers.filter((l) => l.type !== "user");
      const user = layers.find((l) => l.type === "user");
      const before = new Set(
        resolveLayers(layers)
          .findings.filter((f) => f.severity === "error")
          .map(findingKey),
      );
      const paths = new Set(texts.map((f) => f.path));
      const after = resolveLayers([
        ...others,
        proposedUserLayer(user, texts, errors),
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
    return { errors, stored };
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
   */
  async function view(row) {
    /** @type {StoredFile[]} */
    const stored = JSON.parse(row.files);
    const dataDir = await fs.realpath(deps.dataDir);
    const files = [];
    for (const f of stored) {
      const current = await readOrNull(configFile(f.path));
      const currentText = current === null ? null : current.toString("utf8");
      // The proposed side is shown only while the file is the one proposed,
      // reached with no symbolic link below the data folder; otherwise the
      // diff is just its headers, as the proposal can no longer be applied.
      const proposed = await proposedBytes(dataDir, row.path, f);
      files.push({
        path: f.path,
        change: f.base_sha256 === null ? "add" : "modify",
        sha256: f.sha256,
        base_sha256: f.base_sha256,
        diff:
          proposed === null
            ? unifiedDiff(f.path, currentText, currentText ?? "")
            : unifiedDiff(f.path, currentText, proposed.toString("utf8")),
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

  return {
    async "config.propose"(args, ctx) {
      // A user has no session to record and edits config files directly
      // (coordinator ruling, SCR-092). The registry lists `usage`, not
      // `forbidden`, for this command, and step 4 must let every listed
      // caller through (api R2).
      if (ctx.caller.credential !== "agent" || !ctx.caller.session) {
        throw new CommandError(
          "usage",
          "config.propose needs the token of an agent session.",
        );
      }
      const session = ctx.caller.session;
      const own =
        /** @type {{ job: string | null, run: string | null } | undefined} */ (
          db()
            .prepare("SELECT job, run FROM sessions WHERE id = ?")
            .get(session)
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
      const { errors, stored } = await check(found);
      if (errors.length > 0) {
        throw new CommandError(
          "invalid",
          `Proposal ${args.name} is invalid: ${errors[0].path}: ${errors[0].message}`,
          { errors },
        );
      }
      const tier = stored.some((f) => PROTECTED_PATHS.has(f.path))
        ? "protected"
        : "custom";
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
      return view(
        /** @type {any} */ (
          db().prepare("SELECT * FROM proposals WHERE id = ?").get(id)
        ),
      );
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
      for (const row of page.items) items.push(await view(row));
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
