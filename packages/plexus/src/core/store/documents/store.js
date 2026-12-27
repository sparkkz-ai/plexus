import { randomBytes } from "node:crypto";
import nodeFs from "node:fs/promises";
import path from "node:path";
import { setTimeout as nodeSleep } from "node:timers/promises";
import { sha256Hex } from "../../jcs/index.js";
import { checkLimits } from "./limits.js";
import { DocumentError, normaliseText, parseDocument } from "./parse.js";
import { renderDocument, setSection } from "./render.js";

/**
 * @typedef {import("./parse.js").ParsedDocument} ParsedDocument
 * @typedef {import("./kinds.js").KindOptions} KindOptions
 *
 * @typedef {object} StoreDeps
 * @property {any} [fs] `node:fs/promises` or a stand-in with the same calls.
 * @property {string} [platform] Defaults to `process.platform`.
 * @property {() => string} [randomHex] Eight lowercase hex characters.
 * @property {(ms: number) => Promise<unknown>} [sleep]
 *
 * @typedef {object} StoreOptions
 * @property {string} dataDir
 * @property {string} configDir
 * @property {{ nowMs(): number }} [clock]
 *
 * @typedef {object} WriteOptions
 * @property {string | null} [expectRev]
 * @property {KindOptions} [kindOptions]
 *
 * @typedef {object} ReadResult
 * @property {string} path
 * @property {string} text The raw text on disk.
 * @property {string} rev
 *
 * @typedef {object} WriteResult
 * @property {string} path
 * @property {string} text
 * @property {string} rev
 *
 * @typedef {object} CacheEntry
 * @property {number} size
 * @property {number} mtimeMs
 * @property {Buffer} bytes
 * @property {string} rev
 */

const TEMP_MAX_AGE_MS = 60 * 60 * 1000;
const TEMP_NAME = /^\..+\.plexus-tmp-[0-9a-f]{8}$/;
// SP-1 FINDINGS section 2 item 7.
const RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_TRIES = 6;
const RETRY_FIRST_DELAY_MS = 25;

const JOB_FILES = new Set(["job.md", "charter.md", "history.md"]);
const RUN_FILES = new Set(["brief.md", "report.md", "run.json"]);
const WORKSPACE_RUN_FOLDERS = new Set(["work", "attachments"]);
const CONFIG_TOP_FILES = new Set([
  "plexus.yaml",
  "location.json",
  ".gitignore",
]);
const CONFIG_TOP_FOLDERS = new Set(["config", "custom"]);

/**
 * Error raised by the document store. `code` is an API error code
 * (`api/README.md` section 1.3).
 */
export class StoreError extends Error {
  /**
   * @param {"conflict" | "not_found" | "internal"} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "StoreError";
    this.code = code;
    this.details = details;
    /** For `conflict`: the current raw text, or null when the file is absent. @type {string | null | undefined} */
    this.currentContent = undefined;
  }
}

/**
 * Prepares the bytes the server writes: LF line endings, no byte-order mark,
 * exactly one final newline (documents.md 1.1). A parsed document is
 * rendered with `renderDocument`. Throws `invalid` on a grammar, schema or
 * limit failure.
 * @param {string | ParsedDocument} content
 * @param {string} kind
 * @param {KindOptions} [options]
 * @returns {string}
 */
export function prepareDocument(content, kind, options) {
  const rendered =
    typeof content === "string" ? content : renderDocument(content, kind);
  const text = normaliseText(rendered).replace(/\n*$/, "\n");
  const doc = parseDocument(text, kind, options);
  checkLimits(text, doc, kind, options);
  return text;
}

/**
 * Document revision: first 16 hex characters of the SHA-256 of the bytes on
 * disk (documents.md section 7).
 * @param {string | Uint8Array} bytes
 * @returns {string}
 */
export function documentRev(bytes) {
  return sha256Hex(bytes).slice(0, 16);
}

/**
 * @param {() => Promise<T>} fn
 * @param {(ms: number) => Promise<unknown>} sleep
 * @returns {Promise<T>}
 * @template T
 */
async function withRetry(fn, sleep) {
  let delay = RETRY_FIRST_DELAY_MS;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const code = /** @type {any} */ (err)?.code;
      if (attempt >= RETRY_TRIES || !RETRY_CODES.has(code)) throw err;
      await sleep(delay);
      delay *= 2;
    }
  }
}

/**
 * Writes bytes atomically: temporary file in the same folder, fsync, rename
 * over the target (retried on transient Windows errors), fsync the folder
 * except on Windows (documents.md section 7).
 *
 * Low level: no zone or symbolic link check. Server writes go through
 * `createDocumentStore`.
 * @param {string} filePath
 * @param {string | Uint8Array} data
 * @param {StoreDeps} [deps]
 */
export async function atomicWrite(filePath, data, deps = {}) {
  const fsx = deps.fs ?? nodeFs;
  const platform = deps.platform ?? process.platform;
  const randomHex = deps.randomHex ?? (() => randomBytes(4).toString("hex"));
  const sleep = deps.sleep ?? nodeSleep;
  const dir = path.dirname(filePath);
  const temp = path.join(
    dir,
    `.${path.basename(filePath)}.plexus-tmp-${randomHex()}`,
  );
  await fsx.mkdir(dir, { recursive: true });
  const handle = await fsx.open(temp, "wx");
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await withRetry(() => fsx.rename(temp, filePath), sleep);
  } catch (err) {
    await fsx.unlink(temp).catch(() => {});
    throw err;
  }
  if (platform !== "win32") {
    const folder = await fsx.open(dir, "r");
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  }
}

/**
 * @param {string} root
 * @param {string} abs
 * @returns {string[] | null} Path segments below `root`, or null when outside.
 */
function segmentsBelow(root, abs) {
  const rel = path.relative(path.resolve(root), abs);
  if (rel === "" || path.isAbsolute(rel)) return null;
  if (rel === ".." || rel.startsWith(`..${path.sep}`)) return null;
  return rel.split(path.sep);
}

/**
 * Zone of a data folder path (data/README.md section 2.2; plugin
 * runtime.md section 4.1 lists the zone 2 and zone 3 patterns).
 * @param {string[]} segs
 * @returns {string}
 */
function dataZone(segs) {
  const [top] = segs;
  const n = segs.length;
  if (top === ".git") return "repository";
  if (n === 1 && (top === ".gitignore" || top === "STATE.md")) return "server";
  if (top === ".plexus" && n > 1) return "server";
  if (top === "actions" && n === 3) return "server";
  if (top === "journal" && n === 2) return "server";
  /** @type {string[] | null} */
  let job = null;
  if (top === "jobs" && n >= 3) job = segs.slice(2);
  if (top === "archive" && n >= 4) job = segs.slice(3);
  if (job) {
    if (job[0] === "notes") return "workspace";
    if (job.length === 1 && JOB_FILES.has(job[0])) return "server";
    if (job[0] === "runs" && job.length >= 3) {
      if (WORKSPACE_RUN_FOLDERS.has(job[2])) return "workspace";
      if (job.length === 3 && RUN_FILES.has(job[2])) return "server";
    }
  }
  return "unlisted";
}

/**
 * @param {string[]} segs
 * @returns {string}
 */
function configZone(segs) {
  const [top] = segs;
  if (top === ".git") return "repository";
  if (segs.length === 1 && CONFIG_TOP_FILES.has(top)) return "config";
  if (segs.length > 1 && CONFIG_TOP_FOLDERS.has(top)) return "config";
  return "unlisted";
}

/**
 * @param {StoreOptions & StoreDeps} options
 */
export function createDocumentStore(options) {
  const dataDir = path.resolve(options.dataDir);
  const configDir = path.resolve(options.configDir);
  const fsx = options.fs ?? nodeFs;
  const clock = options.clock ?? { nowMs: () => Date.now() };
  /** @type {StoreDeps} */
  const deps = {
    fs: fsx,
    platform: options.platform,
    randomHex: options.randomHex,
    sleep: options.sleep,
  };
  /** @type {Map<string, CacheEntry>} */
  const cache = new Map();

  /**
   * Real paths of the two roots (macOS `/var` is `/private/var`). A root
   * that does not exist yet keeps its resolved path and is retried.
   * @type {{ data: string, config: string } | null}
   */
  let realRoots = null;
  async function loadRealRoots() {
    if (realRoots) return realRoots;
    /** @param {string} root */
    const real = async (root) => {
      try {
        return /** @type {string} */ (await fsx.realpath(root));
      } catch {
        return null;
      }
    };
    const [data, config] = await Promise.all([real(dataDir), real(configDir)]);
    const roots = { data: data ?? dataDir, config: config ?? configDir };
    if (data && config) realRoots = roots;
    return roots;
  }
  void loadRealRoots();

  /**
   * The root and segments of a path, against the given roots and, once
   * known, their real paths.
   * @param {string} abs
   * @returns {{ folder: "data" | "config", segs: string[] } | null}
   */
  function locate(abs) {
    /** @type {["data" | "config", string | undefined][]} */
    const roots = [
      ["data", dataDir],
      ["data", realRoots?.data],
      ["config", configDir],
      ["config", realRoots?.config],
    ];
    for (const [folder, root] of roots) {
      if (!root) continue;
      const segs = segmentsBelow(root, abs);
      if (segs) return { folder, segs };
    }
    return null;
  }

  /** @param {string} abs */
  function display(abs) {
    return locate(abs)?.segs.join("/") ?? abs;
  }

  /**
   * Refuses a server document write outside zones 1 and 2. Lexical only;
   * every write also runs `guard`, which refuses symbolic links.
   * @param {string} filePath
   * @returns {string} The resolved path.
   */
  function checkZone(filePath) {
    const abs = path.resolve(filePath);
    const where = locate(abs);
    let zone = "outside";
    if (where?.folder === "data") zone = dataZone(where.segs);
    else if (where?.folder === "config") zone = configZone(where.segs);
    if (zone !== "server" && zone !== "config") {
      throw new StoreError(
        "internal",
        `Server write to ${abs} refused: the path is in zone ${zone}.`,
      );
    }
    return abs;
  }

  /**
   * Zone check, then refuses the write when any existing component from the
   * real root to the target, or the target itself, is a symbolic link
   * (behaviour/zones.md rule 3; data/operations.md section 4). Windows
   * junctions are reported as links by `lstat`. Missing components are
   * created later by the write.
   * @param {string} filePath
   * @returns {Promise<string>} The resolved path.
   */
  async function guard(filePath) {
    const roots = await loadRealRoots();
    const abs = checkZone(filePath);
    const where = /** @type {{ folder: "data" | "config", segs: string[] }} */ (
      locate(abs)
    );
    let current = roots[where.folder];
    for (let i = 0; i < where.segs.length; i++) {
      current = path.join(current, where.segs[i]);
      let stat;
      try {
        stat = await fsx.lstat(current);
      } catch (err) {
        if (/** @type {any} */ (err)?.code === "ENOENT") break;
        throw err;
      }
      if (stat.isSymbolicLink()) {
        const link = where.segs.slice(0, i + 1).join("/");
        throw new StoreError(
          "internal",
          `Server write to ${abs} refused: ${link} is a symbolic link.`,
        );
      }
    }
    return abs;
  }

  /**
   * @param {string} abs
   * @returns {Promise<CacheEntry | null>}
   */
  async function readEntry(abs) {
    let stat;
    try {
      stat = await fsx.stat(abs);
    } catch (err) {
      if (/** @type {any} */ (err)?.code === "ENOENT") {
        cache.delete(abs);
        return null;
      }
      throw err;
    }
    const cached = cache.get(abs);
    if (
      cached &&
      cached.size === stat.size &&
      cached.mtimeMs === stat.mtimeMs
    ) {
      return cached;
    }
    const bytes = await fsx.readFile(abs);
    const entry = {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      bytes,
      rev: documentRev(bytes),
    };
    cache.set(abs, entry);
    return entry;
  }

  /**
   * Reads a document from disk, or from the cache while its size and
   * modification time are unchanged. Returns null when the file is absent.
   * @param {string} filePath
   * @returns {Promise<ReadResult | null>}
   */
  async function read(filePath) {
    const abs = path.resolve(filePath);
    const entry = await readEntry(abs);
    if (!entry) return null;
    return { path: abs, text: entry.bytes.toString("utf8"), rev: entry.rev };
  }

  /**
   * Runs a grammar or schema step, naming the file in an `invalid` error.
   * @param {string} abs
   * @param {() => T} fn
   * @returns {T}
   * @template T
   */
  function naming(abs, fn) {
    try {
      return fn();
    } catch (err) {
      if (err instanceof DocumentError) {
        const named = new DocumentError(
          `${display(abs)}: ${err.message}`,
          err.rule,
        );
        throw Object.assign(named, { path: abs });
      }
      throw err;
    }
  }

  /**
   * @param {string} abs
   * @param {CacheEntry | null} current
   * @param {string | null | undefined} expectRev
   */
  function checkExpected(abs, current, expectRev) {
    if (expectRev === undefined || expectRev === null) return;
    const rev = current?.rev ?? null;
    if (rev === expectRev) return;
    const err = new StoreError(
      "conflict",
      `${display(abs)} changed since it was loaded.`,
      { current_rev: rev },
    );
    err.currentContent = current ? current.bytes.toString("utf8") : null;
    throw err;
  }

  /**
   * Validated text as the server writes it (documents.md 1.1).
   * @param {string} abs
   * @param {string | ParsedDocument} content
   * @param {string} kind
   * @param {KindOptions | undefined} kindOptions
   */
  function prepare(abs, content, kind, kindOptions) {
    return naming(abs, () => prepareDocument(content, kind, kindOptions));
  }

  /**
   * @param {string} abs
   * @param {Buffer} bytes
   */
  async function commitBytes(abs, bytes) {
    await atomicWrite(abs, bytes, deps);
    const stat = await fsx.stat(abs);
    cache.set(abs, {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      bytes,
      rev: documentRev(bytes),
    });
    return documentRev(bytes);
  }

  /**
   * @typedef {(abs: string, current: CacheEntry | null) => void} BeforeWrite
   */

  /**
   * @param {string} abs
   * @param {CacheEntry | null} current
   * @param {string} text
   * @param {BeforeWrite | undefined} before
   * @returns {Promise<WriteResult>}
   */
  async function finish(abs, current, text, before) {
    before?.(abs, current);
    const rev = await commitBytes(abs, Buffer.from(text, "utf8"));
    return { path: abs, text, rev };
  }

  /**
   * Writes a whole document. Content given as a parsed document is rendered
   * with `renderDocument`, so front matter goes through
   * `serialiseFrontMatter`.
   * @param {string} filePath
   * @param {string | ParsedDocument} content
   * @param {string} kind
   * @param {WriteOptions} [opts]
   * @param {BeforeWrite} [before]
   */
  async function write(filePath, content, kind, opts = {}, before) {
    const abs = await guard(filePath);
    const current = await readEntry(abs);
    checkExpected(abs, current, opts.expectRev);
    const text = prepare(abs, content, kind, opts.kindOptions);
    return finish(abs, current, text, before);
  }

  /**
   * Parses the current document, lets `fn` change it, and writes the
   * rendered result.
   * @param {string} filePath
   * @param {string} kind
   * @param {(doc: ParsedDocument) => ParsedDocument | void} fn
   * @param {WriteOptions} [opts]
   * @param {BeforeWrite} [before]
   */
  async function update(filePath, kind, fn, opts = {}, before) {
    const abs = await guard(filePath);
    const current = await readEntry(abs);
    checkExpected(abs, current, opts.expectRev);
    if (!current) {
      throw new StoreError("not_found", `${display(abs)} does not exist.`);
    }
    const doc = naming(abs, () =>
      parseDocument(current.bytes.toString("utf8"), kind, opts.kindOptions),
    );
    const next = fn(doc) || doc;
    const text = prepare(abs, next, kind, opts.kindOptions);
    return finish(abs, current, text, before);
  }

  /**
   * Replaces or adds one section of the current document.
   * @param {string} filePath
   * @param {string} kind
   * @param {string} name
   * @param {string} body
   * @param {WriteOptions} [opts]
   * @param {BeforeWrite} [before]
   */
  async function writeSection(filePath, kind, name, body, opts = {}, before) {
    const abs = await guard(filePath);
    const current = await readEntry(abs);
    checkExpected(abs, current, opts.expectRev);
    const text = current ? current.bytes.toString("utf8") : "";
    if (current) {
      naming(abs, () => parseDocument(text, kind, opts.kindOptions));
    }
    const next = naming(abs, () =>
      setSection(text, kind, name, body, opts.kindOptions),
    );
    return finish(
      abs,
      current,
      prepare(abs, next, kind, opts.kindOptions),
      before,
    );
  }

  /**
   * Every regular file below a folder, as absolute paths.
   * @param {string} dir
   * @returns {Promise<string[]>}
   */
  async function filesBelow(dir) {
    /** @type {string[]} */
    const out = [];
    for (const entry of await fsx.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await filesBelow(full)));
      else out.push(full);
    }
    return out;
  }

  /**
   * Refuses a folder move unless both ends are job folders (`jobs/<id>` or
   * `archive/<yyyy>/<id>`) with no symbolic link on the way.
   * @param {string} dir
   */
  async function guardJobFolder(dir) {
    const abs = path.resolve(dir);
    const segs = locate(abs)?.segs ?? [];
    const job =
      (segs[0] === "jobs" && segs.length === 2) ||
      (segs[0] === "archive" && segs.length === 3);
    if (!job) {
      throw new StoreError(
        "internal",
        `Server move of ${abs} refused: not a job folder.`,
      );
    }
    await guard(path.join(abs, "job.md"));
    return abs;
  }

  /**
   * A set of writes (step 2 of the write order, state.md section 3) that
   * can be undone when a later step fails.
   */
  function writeSet() {
    /** @type {Map<string, Buffer | null>} */
    const previous = new Map();
    /** @type {string[]} */
    const paths = [];
    /** Undo steps, in the order done: a file write or a folder move. */
    /** @type {({ file: string } | { from: string, to: string })[]} */
    const done = [];
    /** @param {string} abs */
    const addPath = (abs) => {
      if (!paths.includes(abs)) paths.push(abs);
    };
    /** @type {BeforeWrite} */
    const remember = (abs, current) => {
      if (previous.has(abs)) return;
      previous.set(abs, current ? current.bytes : null);
      addPath(abs);
      done.push({ file: abs });
    };
    /** @param {string} abs */
    async function undoFile(abs) {
      const bytes = previous.get(abs);
      await guard(abs);
      if (bytes) {
        await commitBytes(abs, bytes);
        return;
      }
      cache.delete(abs);
      await withRetry(() => fsx.unlink(abs), options.sleep ?? nodeSleep).catch(
        (/** @type {any} */ err) => {
          if (err?.code !== "ENOENT") throw err;
        },
      );
    }
    /**
     * @param {string} from
     * @param {string} to
     */
    async function rename(from, to) {
      await fsx.mkdir(path.dirname(to), { recursive: true });
      await withRetry(() => fsx.rename(from, to), options.sleep ?? nodeSleep);
    }
    return {
      paths,
      /**
       * @param {string} filePath
       * @param {string | ParsedDocument} content
       * @param {string} kind
       * @param {WriteOptions} [opts]
       */
      write: (filePath, content, kind, opts) =>
        write(filePath, content, kind, opts, remember),
      /**
       * @param {string} filePath
       * @param {string} kind
       * @param {(doc: ParsedDocument) => ParsedDocument | void} fn
       * @param {WriteOptions} [opts]
       */
      update: (filePath, kind, fn, opts) =>
        update(filePath, kind, fn, opts, remember),
      /**
       * @param {string} filePath
       * @param {string} kind
       * @param {string} name
       * @param {string} body
       * @param {WriteOptions} [opts]
       */
      setSection: (filePath, kind, name, body, opts) =>
        writeSection(filePath, kind, name, body, opts, remember),
      /**
       * Deletes a file. `restore` puts it back.
       * @param {string} filePath
       * @returns {Promise<{ path: string, rev: null }>}
       */
      async remove(filePath) {
        const abs = await guard(filePath);
        const current = await readEntry(abs);
        if (!current) {
          throw new StoreError("not_found", `${display(abs)} does not exist.`);
        }
        remember(abs, current);
        await withRetry(() => fsx.unlink(abs), options.sleep ?? nodeSleep);
        cache.delete(abs);
        return { path: abs, rev: null };
      },
      /**
       * Moves a job folder (archive and restore). Every file at both ends
       * joins `paths`, so the commit holds the whole move.
       * @param {string} fromDir
       * @param {string} toDir
       * @returns {Promise<{ path: string, rev: null }>}
       */
      async move(fromDir, toDir) {
        const from = await guardJobFolder(fromDir);
        const to = await guardJobFolder(toDir);
        try {
          await fsx.lstat(to);
          throw new StoreError("conflict", `${display(to)} already exists.`);
        } catch (err) {
          if (/** @type {any} */ (err)?.code !== "ENOENT") throw err;
        }
        const files = await filesBelow(from);
        await rename(from, to);
        done.push({ from, to });
        for (const f of files) {
          cache.delete(f);
          addPath(f);
          addPath(path.join(to, path.relative(from, f)));
        }
        return { path: to, rev: null };
      },
      /**
       * Undoes every write and move, newest first: a written file gets its
       * bytes before the set back, or is removed when it did not exist, and
       * a moved folder moves back. Tries every step, then throws the first
       * failure.
       */
      async restore() {
        /** @type {unknown[]} */
        const failures = [];
        for (const step of [...done].reverse()) {
          try {
            if ("file" in step) await undoFile(step.file);
            else await rename(step.to, step.from);
          } catch (err) {
            failures.push(err);
          }
        }
        if (failures.length > 0) throw failures[0];
      },
    };
  }

  /**
   * Deletes temporary files older than one hour in both folders, as at
   * start-up (documents.md section 7).
   * @returns {Promise<string[]>} The paths removed.
   */
  async function cleanTemp() {
    /** @type {string[]} */
    const removed = [];
    const cutoff = clock.nowMs() - TEMP_MAX_AGE_MS;
    /**
     * @param {string} dir
     * @param {boolean} inData
     */
    const walk = async (dir, inData) => {
      let entries;
      try {
        entries = await fsx.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (/** @type {any} */ (err)?.code === "ENOENT") return;
        throw err;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === ".git") continue;
          // The server never writes zone 3, so it holds no temporary files.
          const segs = inData ? segmentsBelow(dataDir, full) : null;
          if (segs && dataZone(segs) === "workspace") continue;
          await walk(full, inData);
        } else if (entry.isFile() && TEMP_NAME.test(entry.name)) {
          const stat = await fsx.stat(full);
          if (stat.mtimeMs < cutoff) {
            await withRetry(() => fsx.unlink(full), options.sleep ?? nodeSleep);
            removed.push(full);
          }
        }
      }
    };
    await walk(dataDir, true);
    await walk(configDir, false);
    return removed;
  }

  return {
    checkZone,
    read,
    /**
     * Reads and parses a document. A document that fails its grammar or
     * schema throws `invalid` naming the file; `read` still returns its text.
     * @param {string} filePath
     * @param {string} kind
     * @param {KindOptions} [kindOptions]
     */
    async load(filePath, kind, kindOptions) {
      const abs = path.resolve(filePath);
      const current = await read(abs);
      if (!current) {
        throw new StoreError("not_found", `${display(abs)} does not exist.`);
      }
      const doc = naming(abs, () =>
        parseDocument(current.text, kind, kindOptions),
      );
      return { ...current, doc };
    },
    /**
     * @param {string} filePath
     * @param {string | ParsedDocument} content
     * @param {string} kind
     * @param {WriteOptions} [opts]
     */
    write: (filePath, content, kind, opts) =>
      write(filePath, content, kind, opts),
    /**
     * @param {string} filePath
     * @param {string} kind
     * @param {(doc: ParsedDocument) => ParsedDocument | void} fn
     * @param {WriteOptions} [opts]
     */
    update: (filePath, kind, fn, opts) => update(filePath, kind, fn, opts),
    /**
     * @param {string} filePath
     * @param {string} kind
     * @param {string} name
     * @param {string} body
     * @param {WriteOptions} [opts]
     */
    setSection: (filePath, kind, name, body, opts) =>
      writeSection(filePath, kind, name, body, opts),
    writeSet,
    cleanTemp,
  };
}
