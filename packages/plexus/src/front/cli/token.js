// The CLI's credential: `PLEXUS_TOKEN`, the session token cache, then the
// agent file token (cli.md section 2).

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { sessionsDir } from "./folders.js";

/**
 * @typedef {object} Ctx
 * @property {Record<string, string | undefined>} env
 * @property {string} platform
 * @property {string} homedir
 * @property {() => string} ids
 * @property {() => Promise<number[]>} ancestorPids
 * @property {(file: string, args: string[]) => Promise<{ stdout: string }>} execFile
 *
 * @typedef {object} CacheEntry
 * @property {string} data
 * @property {string} host
 * @property {string} host_ref_id
 * @property {Record<string, string>} env
 * @property {number | null} pid
 * @property {string} token
 */

/** @param {string} data @param {string} host @param {string} ref */
export function cacheKey(data, host, ref) {
  return createHash("sha256")
    .update(`${data}\n${host}\n${ref}`)
    .digest("hex")
    .slice(0, 16);
}

/**
 * The token for a call, and the cache file it came from, if any.
 * @param {Ctx} ctx
 * @param {string} data
 * @returns {Promise<{ token?: string, cacheFile?: string }>}
 */
export async function chooseToken(ctx, data) {
  if (ctx.env.PLEXUS_TOKEN) return { token: ctx.env.PLEXUS_TOKEN };
  const dir = sessionsDir(ctx);
  /** @type {string[]} */
  let names = [];
  try {
    names = (await fs.readdir(dir)).filter((n) =>
      /^[0-9a-f]{16}\.json$/.test(n),
    );
  } catch {
    // No cache folder.
  }
  /** @type {number[] | null} */
  let pids = null;
  let best = null;
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      const e = /** @type {CacheEntry} */ (
        JSON.parse(await fs.readFile(file, "utf8"))
      );
      if (e.data !== data || typeof e.token !== "string") continue;
      if (!Object.entries(e.env ?? {}).every(([k, v]) => ctx.env[k] === v))
        continue;
      if (e.pid !== null && e.pid !== undefined) {
        pids ??= await ctx.ancestorPids();
        if (!pids.includes(e.pid)) continue;
      }
      const { mtimeMs } = await fs.stat(file);
      if (!best || mtimeMs > best.mtimeMs)
        best = { file, token: e.token, mtimeMs };
    } catch {
      // An unreadable entry matches nothing.
    }
  }
  if (best) return { token: best.token, cacheFile: best.file };
  try {
    const text = await fs.readFile(
      path.join(data, ".plexus", "agent.token"),
      "utf8",
    );
    return { token: text.trim() || undefined };
  } catch {
    return {};
  }
}

/**
 * Owner-only on Windows: the numeric-SID `icacls` method SP-4 records.
 * @param {Ctx} ctx
 * @param {string} target
 * @param {boolean} folder
 */
async function windowsOwnerOnly(ctx, target, folder) {
  const { stdout } = await ctx.execFile("whoami.exe", [
    "/user",
    "/fo",
    "csv",
    "/nh",
  ]);
  const sid = stdout.trim().split(",").at(-1)?.replaceAll('"', "");
  if (!sid?.startsWith("S-")) throw new Error("cannot read the user SID");
  await ctx.execFile("icacls.exe", [
    target,
    "/inheritance:r",
    "/grant:r",
    `*${sid}:${folder ? "(OI)(CI)(F)" : "(F)"}`,
  ]);
}

/** @param {() => Promise<void>} fn */
async function withRetry(fn) {
  for (let i = 0, wait = 50; ; i++, wait *= 2) {
    try {
      return await fn();
    } catch (err) {
      const code = /** @type {{ code?: string }} */ (err).code;
      if (i >= 4 || !["EPERM", "EBUSY", "EACCES"].includes(code ?? ""))
        throw err;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/**
 * Writes one cache entry atomically, owner-only.
 * @param {Ctx} ctx
 * @param {CacheEntry} entry
 */
export async function writeCacheEntry(ctx, entry) {
  const dir = sessionsDir(ctx);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  if (ctx.platform === "win32") await windowsOwnerOnly(ctx, dir, true);
  else await fs.chmod(dir, 0o700);
  const file = path.join(
    dir,
    `${cacheKey(entry.data, entry.host, entry.host_ref_id)}.json`,
  );
  const temp = path.join(dir, `.${path.basename(file)}.${ctx.ids()}.tmp`);
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    if (ctx.platform === "win32") await windowsOwnerOnly(ctx, temp, false);
    await handle.writeFile(JSON.stringify(entry));
    await handle.sync();
  } finally {
    await handle.close();
  }
  await withRetry(() => fs.rename(temp, file));
}

/** @param {string} file */
export async function deleteCacheFile(file) {
  await withRetry(() => fs.rm(file, { force: true }));
}

/**
 * The ancestor process ids of this process, nearest first.
 * @param {(file: string, args: string[]) => Promise<{ stdout: string }>} execFile
 * @param {string} platform
 * @param {number} ppid
 */
export async function ancestorPids(execFile, platform, ppid) {
  if (platform === "win32") {
    const script = `$p=${ppid};$o=@();while($p -gt 0 -and $o.Count -lt 64){$o+=$p;$p=(Get-CimInstance Win32_Process -Filter "ProcessId=$p").ParentProcessId};$o -join ','`;
    const { stdout } = await execFile("powershell.exe", [
      "-NoProfile",
      "-Command",
      script,
    ]);
    return stdout.trim().split(",").filter(Boolean).map(Number);
  }
  const out = [];
  for (let p = ppid; p > 0 && out.length < 64; ) {
    out.push(p);
    const { stdout } = await execFile("ps", ["-o", "ppid=", "-p", String(p)]);
    const next = Number(stdout.trim());
    if (!Number.isInteger(next) || next === p) break;
    p = next;
  }
  return out;
}
