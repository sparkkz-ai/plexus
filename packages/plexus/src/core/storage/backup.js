// `backup.create` (behaviour `storage.md` "Backup", data `operations.md`
// section 3.1): git bundles of both repositories, a `VACUUM INTO` copy of the
// database, the attachments and `config/local.yaml`, with a manifest of
// SHA-256 hashes, written into a `.partial` folder and renamed when complete.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { settingsOf, timezoneOf } from "../records/jobs.js";
import { CommandError } from "../registry/errors.js";
import { FORMAT_VERSION } from "../store/state/index.js";
import { isoWithOffset } from "../time/index.js";
import { createGitRun } from "./git-run.js";
import { attachmentFolders } from "./retention.js";
import { measureSize } from "./size.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps & {
 *   configDir: string,
 *   git: { recover(repo: "data" | "config", opts: { crashed: boolean }): Promise<unknown> },
 *   writePath: { flush(): Promise<unknown> },
 *   maintenance: ReturnType<typeof import("./maintenance.js").createMaintenance>,
 *   plexusVersion: string,
 *   gitEnv?: Record<string, string>,
 *   execGit?: import("../git/index.js").ExecGit,
 *   copyFile?: (src: string, dst: string) => Promise<void>,
 *   removeFolder?: (folder: string) => Promise<void>,
 *   platform?: string,
 *   execFile?: ExecFile,
 * }} StorageDeps
 *   What `backup.create`, `backup.pickFolder` and `storage.compactHistory`
 *   use. `copyFile` copies attachments and `local.yaml`; default
 *   `fs.copyFile`. `removeFolder` deletes a pruned backup; default a
 *   recursive `fs.rm`. `execFile` runs the folder dialog's program; default
 *   `node:child_process` `execFile`.
 *
 * @typedef {(file: string, args: string[]) => Promise<{ stdout: string } | string>} ExecFile
 *   Resolves with the program's output; rejects when it exits non-zero, with
 *   `code`, `stdout` and `stderr` on the error as `execFile` sets them.
 */

/** Free space needed, as a multiple of the estimated backup size. */
const SPACE_FACTOR = 1.2;
const RETRY_CODES = ["EPERM", "EBUSY", "EACCES"];
/** Backups kept in a folder when `backup.keep` is not set. */
const DEFAULT_KEEP = 2;
const BACKUP_NAME = /^plexus-backup-\d{8}T\d{6}Z$/;
const DIALOG_TITLE = "Choose the backup folder";
const DIALOG_TIMEOUT_MS = 10 * 60 * 1000;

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
 * The `meta` value of `key`, or null.
 * @param {StorageDeps} deps
 * @param {string} key
 * @returns {string | null}
 */
function metaValue(deps, key) {
  const row = /** @type {any} */ (
    deps.state.db.prepare("SELECT value FROM meta WHERE key = ?").get(key)
  );
  return row ? String(row.value) : null;
}

/**
 * Deletes backups in `dir` older than the newest `keep`. A backup is a
 * `plexus-backup-<stamp>` folder that holds `manifest.json`; nothing else is
 * touched and `current` is never deleted. Returns the deleted paths and a
 * warning for each failure.
 * @param {string} dir
 * @param {number} keep
 * @param {string} current Name of the backup just written.
 * @param {(folder: string) => Promise<void>} remove Deletes one folder.
 */
async function prune(dir, keep, current, remove) {
  /** @type {string[]} */
  const pruned = [];
  /** @type {string[]} */
  const warnings = [];
  /** @type {string[]} */
  const found = [];
  try {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || !BACKUP_NAME.test(e.name)) continue;
      if (
        await fs.stat(path.join(dir, e.name, "manifest.json")).catch(() => null)
      ) {
        found.push(e.name);
      }
    }
  } catch (err) {
    warnings.push(`Older backups were not pruned: ${errorText(err)}`);
    return { pruned, warnings };
  }
  const older = found
    .sort()
    .reverse()
    .slice(keep)
    .filter((name) => name !== current);
  for (const name of older) {
    const target = path.join(dir, name);
    try {
      await withRetry(() => remove(target));
      pruned.push(target);
    } catch (err) {
      warnings.push(`Could not delete ${target}: ${errorText(err)}`);
    }
  }
  return { pruned, warnings };
}

/**
 * The `backup.create` handler.
 * @param {StorageDeps} deps
 * @returns {import("../server/handlers.js").Handler}
 */
export function createBackup(deps) {
  return async (args, ctx) => {
    const attachments = args.no_attachments !== true;
    const dir = args.dir ?? metaValue(deps, "last_backup_dir");
    if (dir === null || dir === undefined) {
      throw new CommandError(
        "invalid",
        "dir is required: no backup has been made yet, so there is no folder to reuse.",
      );
    }
    await checkTarget(deps, dir, attachments);

    // Step 2: outside writes in both repositories.
    await deps.writePath.flush();
    await deps.git.recover("data", { crashed: false });
    await deps.git.recover("config", { crashed: false });

    const now = deps.clock.nowMs();
    const final = path.join(dir, `plexus-backup-${backupStamp(now)}`);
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
    const configured = settingsOf(deps).backup?.keep;
    const keep = configured === undefined ? DEFAULT_KEEP : configured;
    const pruning =
      args.no_prune !== true && Number.isInteger(keep) && keep >= 1
        ? await prune(
            dir,
            keep,
            path.basename(final),
            deps.removeFolder ??
              ((folder) =>
                fs.rm(folder, {
                  recursive: true,
                  force: true,
                  maxRetries: 5,
                  retryDelay: 100,
                })),
          )
        : { pruned: [], warnings: [] };
    const result = {
      path: final,
      bundle: "data.bundle",
      config_bundle: "config.bundle",
      database: "state.db",
      attachments,
      bytes,
      at: isoWithOffset(now, timezoneOf(deps)),
      pruned: pruning.pruned,
      warnings: pruning.warnings,
    };
    return ctx.write({
      rows(/** @type {any} */ tx) {
        const set = tx.db.prepare(
          `INSERT INTO meta (key, value) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
        );
        set.run("last_backup_at", String(now));
        set.run("last_backup_dir", dir);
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

/** @param {string} text A value for a PowerShell single-quoted string. */
const psQuote = (text) => `'${text.replace(/'/g, "''")}'`;

/**
 * The program and arguments that show the folder dialog. `start` is passed
 * as an argument (or a quoted literal for PowerShell), never through a shell.
 * @param {string} platform
 * @param {string | undefined} start
 * @returns {[string, string[]]}
 */
function dialogFor(platform, start) {
  if (platform === "darwin") {
    const prompt = `with prompt "${DIALOG_TITLE}"`;
    return [
      "osascript",
      [
        "-e",
        "on run argv",
        "-e",
        "if (count of argv) > 0 then",
        "-e",
        `return POSIX path of (choose folder ${prompt} default location (POSIX file (item 1 of argv)))`,
        "-e",
        "end if",
        "-e",
        `return POSIX path of (choose folder ${prompt})`,
        "-e",
        "end run",
        ...(start === undefined ? [] : [start]),
      ],
    ];
  }
  if (platform === "win32") {
    // Windows opens a background program's window behind the one in use. A
    // dialog stays above its owner, so it gets an unseen one kept on top.
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$o = New-Object System.Windows.Forms.Form",
      "$o.TopMost = $true",
      "$o.ShowInTaskbar = $false",
      "$o.FormBorderStyle = 'None'",
      "$o.Opacity = 0",
      "$o.StartPosition = 'CenterScreen'",
      "$o.Show()",
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
      `$d.Description = ${psQuote(DIALOG_TITLE)}`,
      ...(start === undefined ? [] : [`$d.SelectedPath = ${psQuote(start)}`]),
      "if ($d.ShowDialog($o) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }",
    ].join("; ");
    return ["powershell.exe", ["-NoProfile", "-STA", "-Command", script]];
  }
  return [
    "zenity",
    [
      "--file-selection",
      "--directory",
      `--title=${DIALOG_TITLE}`,
      ...(start === undefined
        ? []
        : [`--filename=${start.replace(/[\\/]+$/, "")}/`]),
    ],
  ];
}

/** @type {ExecFile} */
const defaultExecFile = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { encoding: "utf8", timeout: DIALOG_TIMEOUT_MS, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) reject(Object.assign(err, { stdout, stderr }));
        else resolve({ stdout });
      },
    );
  });

/**
 * A dialog the user closed without choosing: `osascript` fails with error
 * -128 and `zenity` exits 1 with nothing on stderr.
 * @param {string} platform
 * @param {any} err
 */
function cancelled(platform, err) {
  const stderr = String(err?.stderr ?? "");
  if (platform === "darwin") return stderr.includes("(-128)");
  if (platform === "win32") return false;
  return err?.code === 1 && stderr.trim() === "";
}

/** @param {string} chosen A path as the dialog printed it. */
function withoutTrailingSeparator(chosen) {
  if (chosen === "/" || /^[A-Za-z]:[\\/]$/.test(chosen)) return chosen;
  return chosen.replace(/[\\/]+$/, "");
}

/**
 * The `backup.pickFolder` handler.
 * @param {StorageDeps} deps
 * @returns {import("../server/handlers.js").Handler}
 */
export function createPickFolder(deps) {
  return async (args) => {
    const platform = deps.platform ?? process.platform;
    const run = deps.execFile ?? defaultExecFile;
    /** @type {string | undefined} */
    let start = args.start ?? metaValue(deps, "last_backup_dir") ?? undefined;
    if (
      start !== undefined &&
      !(
        path.isAbsolute(start) &&
        (await fs.stat(start).catch(() => null))?.isDirectory()
      )
    ) {
      start = undefined;
    }
    const [file, argv] = dialogFor(platform, start);
    /** @type {{ stdout: string } | string} */
    let out;
    try {
      out = await run(file, argv);
    } catch (err) {
      if (cancelled(platform, err)) return { dir: null };
      const e = /** @type {any} */ (err);
      throw new CommandError(
        "unavailable",
        e?.code === "ENOENT"
          ? `No folder dialog is available: ${file} was not found.`
          : `The folder dialog failed: ${String(e?.stderr ?? "").trim() || errorText(err)}`,
      );
    }
    const chosen = String(typeof out === "string" ? out : out.stdout).trim();
    return { dir: chosen === "" ? null : withoutTrailingSeparator(chosen) };
  };
}
