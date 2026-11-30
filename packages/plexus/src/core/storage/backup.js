// `backup.create` (behaviour `storage.md` "Backup", data `operations.md`
// section 3.1): git bundles of both repositories, a `VACUUM INTO` copy of the
// database, the attachments and `config/local.yaml`, with a manifest of
// SHA-256 hashes, written into a `.partial` folder and renamed when complete.

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { timezoneOf } from "../jobs/read.js";
import { CommandError } from "../registry/errors.js";
import { isoWithOffset } from "../render/time.js";
import { FORMAT_VERSION } from "../store/state/index.js";
import { createGitRun } from "./git-run.js";
import { attachmentFolders } from "./retention.js";
import { measureSize } from "./size.js";

/**
 * @typedef {import("../jobs/read.js").JobsDeps & {
 *   configDir: string,
 *   git: { recover(repo: "data" | "config", opts: { crashed: boolean }): Promise<unknown> },
 *   writePath: { flush(): Promise<unknown> },
 *   maintenance: ReturnType<typeof import("./maintenance.js").createMaintenance>,
 *   plexusVersion: string,
 *   gitEnv?: Record<string, string>,
 *   execGit?: import("../git/index.js").ExecGit,
 *   copyFile?: (src: string, dst: string) => Promise<void>,
 * }} StorageDeps
 *   What `backup.create` and `storage.compactHistory` use. `copyFile`
 *   copies attachments and `local.yaml`; default `fs.copyFile`.
 */

/** Free space needed, as a multiple of the estimated backup size. */
const SPACE_FACTOR = 1.2;
const RETRY_CODES = ["EPERM", "EBUSY", "EACCES"];

/** @param {unknown} err */
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/**
 * `yyyymmddThhmmssZ` in UTC.
 * @param {number} ms
 */
export function backupStamp(ms) {
  return `${new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

/**
 * Retries a rename or delete that Windows refuses while a scanner holds the
 * file: 5 tries, 50 ms doubling.
 * @template T
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withRetry(fn) {
  for (let i = 0, wait = 50; ; i++, wait *= 2) {
    try {
      return await fn();
    } catch (err) {
      const code = /** @type {{ code?: string }} */ (err).code ?? "";
      if (i >= 4 || !RETRY_CODES.includes(code)) throw err;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/**
 * Every file under `dir`, relative with `/`, sorted.
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
export async function listFiles(dir) {
  /** @type {string[]} */
  const out = [];
  /** @param {string} abs @param {string} rel */
  async function walk(abs, rel) {
    for (const e of await fs.readdir(abs, { withFileTypes: true })) {
      const next = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(path.join(abs, e.name), next);
      else if (e.isFile()) out.push(next);
    }
  }
  await walk(dir, "");
  return out.sort();
}

/** @param {string} file */
export async function fileSha256(file) {
  return createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");
}

/**
 * True when `dir` is `root` or below it.
 * @param {string} root
 * @param {string} dir
 */
function within(root, dir) {
  const rel = path.relative(path.resolve(root), path.resolve(dir));
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
}

/**
 * Step 1: `dir` is absolute, outside both folders, an existing writable
 * folder with room for the backup.
 * @param {StorageDeps} deps
 * @param {string} dir
 * @param {boolean} attachments
 */
async function checkTarget(deps, dir, attachments) {
  if (!path.isAbsolute(dir)) {
    throw new CommandError("invalid", `${dir} is not an absolute path.`);
  }
  if (within(deps.dataDir, dir) || within(deps.configDir, dir)) {
    throw new CommandError(
      "invalid",
      `${dir} is inside the data or config folder.`,
    );
  }
  const st = await fs.stat(dir).catch(() => null);
  if (!st) throw new CommandError("not_found", `${dir} does not exist.`);
  if (!st.isDirectory()) {
    throw new CommandError("invalid", `${dir} is not a folder.`);
  }
  try {
    await fs.access(dir, fs.constants.W_OK);
  } catch {
    throw new CommandError("invalid", `${dir} is not writable.`);
  }
  const sizes = await measureSize(deps.dataDir);
  const estimate =
    sizes.git +
    sizes.database +
    sizes.other +
    (attachments ? sizes.attachments : 0);
  const space = await fs.statfs(dir);
  if (space.bavail * space.bsize < SPACE_FACTOR * estimate) {
    throw new CommandError(
      "invalid",
      `${dir} has too little free space; the backup needs about ${Math.ceil(SPACE_FACTOR * estimate)} bytes.`,
    );
  }
}

/**
 * Steps 4 to 7 into `partial`. Returns the data repository's HEAD.
 * @param {StorageDeps} deps
 * @param {string} partial
 * @param {boolean} attachments
 * @param {number} now
 */
async function fill(deps, partial, attachments, now) {
  const git = createGitRun({ env: deps.gitEnv, execGit: deps.execGit });
  const copy = deps.copyFile ?? ((a, b) => fs.copyFile(a, b));
  await git(deps.dataDir, [
    "bundle",
    "create",
    path.join(partial, "data.bundle"),
    "--all",
  ]);
  await git(deps.configDir, [
    "bundle",
    "create",
    path.join(partial, "config.bundle"),
    "--all",
  ]);
  deps.state.db.prepare("VACUUM INTO ?").run(path.join(partial, "state.db"));
  if (attachments) {
    for (const folder of await attachmentFolders(deps.dataDir)) {
      const rel = path.relative(deps.dataDir, folder);
      for (const file of await listFiles(folder)) {
        const dst = path.join(partial, "attachments", rel, ...file.split("/"));
        await fs.mkdir(path.dirname(dst), { recursive: true });
        await copy(path.join(folder, ...file.split("/")), dst);
      }
    }
  }
  const local = path.join(deps.configDir, "config", "local.yaml");
  if (await fs.stat(local).catch(() => null)) {
    await fs.mkdir(path.join(partial, "config"), { recursive: true });
    await copy(local, path.join(partial, "config", "local.yaml"));
  }
  const head = (await git(deps.dataDir, ["rev-parse", "HEAD"])).trim();
  /** @type {Record<string, string>} */
  const files = {};
  for (const rel of await listFiles(partial)) {
    files[rel] = await fileSha256(path.join(partial, ...rel.split("/")));
  }
  const manifest = {
    format_version: FORMAT_VERSION,
    plexus_version: deps.plexusVersion,
    created: isoWithOffset(now, timezoneOf(deps)),
    git_head: head,
    attachments,
    files,
  };
  await fs.writeFile(
    path.join(partial, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

/**
 * The `backup.create` handler.
 * @param {StorageDeps} deps
 * @returns {import("../registry/handlers.js").Handler}
 */
export function createBackup(deps) {
  return async (args, ctx) => {
    const attachments = args.no_attachments !== true;
    await checkTarget(deps, args.dir, attachments);

    // Step 2: outside writes in both repositories.
    await deps.writePath.flush();
    await deps.git.recover("data", { crashed: false });
    await deps.git.recover("config", { crashed: false });

    const now = deps.clock.nowMs();
    const final = path.join(args.dir, `plexus-backup-${backupStamp(now)}`);
    const partial = `${final}.partial`;
    try {
      await fs.mkdir(partial);
    } catch (err) {
      throw new CommandError(
        "invalid",
        `Cannot create ${partial}: ${errorText(err)}`,
      );
    }
    try {
      await fill(deps, partial, attachments, now);
      await withRetry(() => fs.rename(partial, final));
    } catch (err) {
      await withRetry(() =>
        fs.rm(partial, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        }),
      );
      throw new CommandError("invalid", `The backup failed: ${errorText(err)}`);
    }

    let bytes = 0;
    for (const rel of await listFiles(final)) {
      bytes += (await fs.stat(path.join(final, ...rel.split("/")))).size;
    }
    const result = {
      path: final,
      bundle: "data.bundle",
      config_bundle: "config.bundle",
      database: "state.db",
      attachments,
      bytes,
      at: isoWithOffset(now, timezoneOf(deps)),
    };
    return ctx.write({
      rows(/** @type {any} */ tx) {
        const set = tx.db.prepare(
          `INSERT INTO meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        );
        set.run("last_backup_at", String(now));
        set.run("last_backup_dir", final);
        return {
          result,
          events: [
            {
              type: "backup.created",
              actor: ctx.actor ?? "user",
              data: { dir: final, attachments },
            },
          ],
        };
      },
    });
  };
}
