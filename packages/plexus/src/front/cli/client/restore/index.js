// `plexus restore <dir> [--data <target>] [--config <target>]` (API `cli.md`
// section 6.3, behaviour `storage.md` "Restore"): checks the targets and the
// manifest, clones both bundles, copies the database, attachments and
// `local.yaml`, revokes the session tokens and writes a new agent token.

import { randomBytes as nodeRandomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  mintToken,
  PREFIX,
  sha256Hex,
  writeAgentToken,
} from "../../../../core/auth/index.js";
import {
  createSecretStore,
  USER_TOKEN,
} from "../../../../core/secrets/index.js";
import { createGitRun, fileSha256 } from "../../../../core/storage/index.js";
import { FORMAT_VERSION } from "../../../../core/store/state/index.js";
import { errorText, retryBusy } from "../../../../core/util/index.js";
import { configDir, dataDir } from "../../folders.js";

/** cli.md section 5. */
const EXIT = Object.freeze({
  internal: 1,
  notFound: 3,
  conflict: 4,
  invalid: 5,
  unsupported: 7,
});

/**
 * The CLI's dependencies plus the ones only `restore` uses.
 * @typedef {import("../../index.js").Deps & {
 *   secrets?: { has(account: string): Promise<boolean> | boolean, set(account: string, value: string): Promise<void> | void },
 *   randomBytes?: (n: number) => Buffer,
 *   gitEnv?: Record<string, string>,
 * }} RestoreDeps
 */

class Refusal extends Error {
  /** @param {number} exit @param {string} message */
  constructor(exit, message) {
    super(message);
    this.exit = exit;
  }
}

/**
 * Step 1: true when `dir` is absent, false when it is an empty folder. A
 * running server holds `.plexus/server.lock`, so its folder is never empty.
 * @param {string} dir
 */
async function absentOrEmpty(dir) {
  let entries;
  try {
    entries = await fs.readdir(dir);
  } catch (err) {
    if (/** @type {any} */ (err)?.code === "ENOENT") return true;
    throw new Refusal(EXIT.conflict, `${dir} is not an empty folder.`);
  }
  if (entries.length > 0) {
    throw new Refusal(EXIT.conflict, `${dir} is not empty.`);
  }
  return false;
}

/**
 * Steps 2 and 3: every file of the manifest is there with its hash, and the
 * format is not newer than this Plexus's.
 * @param {string} backup
 */
async function checkManifest(backup) {
  let manifest;
  try {
    manifest = JSON.parse(
      await fs.readFile(path.join(backup, "manifest.json"), "utf8"),
    );
  } catch {
    throw new Refusal(
      EXIT.notFound,
      `${path.join(backup, "manifest.json")} is missing or not valid JSON.`,
    );
  }
  /** @type {Record<string, string>} */
  const files = manifest.files ?? {};
  for (const rel of ["data.bundle", "config.bundle", "state.db"]) {
    if (!files[rel]) {
      throw new Refusal(EXIT.notFound, `The backup file ${rel} is missing.`);
    }
  }
  for (const [rel, hash] of Object.entries(files)) {
    let actual;
    try {
      actual = await fileSha256(path.join(backup, ...rel.split("/")));
    } catch {
      throw new Refusal(EXIT.notFound, `The backup file ${rel} is missing.`);
    }
    if (actual !== hash) {
      throw new Refusal(
        EXIT.invalid,
        `The backup file ${rel} does not match its hash in manifest.json.`,
      );
    }
  }
  if (!(Number(manifest.format_version) <= FORMAT_VERSION)) {
    throw new Refusal(
      EXIT.unsupported,
      `The backup has format_version ${manifest.format_version}; upgrade Plexus first.`,
    );
  }
}

/**
 * Removes what a failed restore wrote: the target itself when it was absent,
 * otherwise its contents.
 * @param {string} dir
 * @param {boolean} wasAbsent
 */
async function undo(dir, wasAbsent) {
  const rm = (/** @type {string} */ p) =>
    retryBusy(() =>
      fs.rm(p, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      }),
    );
  if (wasAbsent) return rm(dir);
  for (const name of await fs.readdir(dir).catch(() => [])) {
    await rm(path.join(dir, name));
  }
}

/**
 * Steps 4 to 6.
 * @param {RestoreDeps} d
 * @param {string} backup
 * @param {string} data
 * @param {string} config
 */
async function restoreInto(d, backup, data, config) {
  const git = createGitRun({ env: d.gitEnv });
  for (const [bundle, target] of [
    ["data.bundle", data],
    ["config.bundle", config],
  ]) {
    const file = path.join(backup, bundle);
    await git(d.cwd, ["clone", "--quiet", file, target]);
    await git(target, [
      "fetch",
      "--quiet",
      "--update-head-ok",
      file,
      "+refs/heads/*:refs/heads/*",
    ]);
    await git(target, ["remote", "remove", "origin"]);
  }

  const db = path.join(data, ".plexus", "state.db");
  await fs.mkdir(path.dirname(db), { recursive: true });
  await fs.copyFile(path.join(backup, "state.db"), db);
  const attachments = path.join(backup, "attachments");
  if (await fs.stat(attachments).catch(() => null)) {
    await fs.cp(attachments, data, { recursive: true });
  }
  const local = path.join(backup, "config", "local.yaml");
  if (await fs.stat(local).catch(() => null)) {
    await fs.mkdir(path.join(config, "config"), { recursive: true });
    await fs.copyFile(local, path.join(config, "config", "local.yaml"));
  }
  if (data !== path.join(d.homedir, "plexus-data")) {
    await fs.writeFile(
      path.join(config, "location.json"),
      `${JSON.stringify({ data })}\n`,
    );
  }

  // A revoked token's hash is replaced by one no token has; dashboard
  // cookies issued before the backup end too.
  const sqlite = new DatabaseSync(db);
  try {
    const update = sqlite.prepare(
      "UPDATE sessions SET token_sha256 = ? WHERE id = ?",
    );
    const rows = /** @type {{ id: string, token_sha256: string }[]} */ (
      /** @type {unknown} */ (
        sqlite.prepare("SELECT id, token_sha256 FROM sessions").all()
      )
    );
    for (const row of rows) {
      update.run(sha256Hex(`revoked:${row.token_sha256}`), row.id);
    }
    sqlite.exec("DELETE FROM browser_sessions");
  } finally {
    sqlite.close();
  }
  const platform = /** @type {NodeJS.Platform} */ (d.platform);
  const randomBytes = d.randomBytes ?? nodeRandomBytes;
  await writeAgentToken(data, {
    platform,
    execFile: d.execFile,
    randomBytes,
  });
  const secrets = d.secrets ?? createSecretStore({ platform, env: d.env });
  if (!(await secrets.has(USER_TOKEN))) {
    await secrets.set(USER_TOKEN, mintToken(PREFIX.user, randomBytes));
  }
}

/**
 * @param {Record<string, unknown>} input
 * @param {RestoreDeps} d
 * @returns {Promise<number>}
 */
export async function runRestore(input, d) {
  const place = { env: d.env, platform: d.platform, homedir: d.homedir };
  const backup = path.resolve(d.cwd, String(input.dir));
  const data =
    typeof input.data === "string"
      ? path.resolve(d.cwd, input.data)
      : await dataDir({ ...place, cwd: d.cwd });
  const config =
    typeof input.config === "string"
      ? path.resolve(d.cwd, input.config)
      : configDir(place);
  /** @param {number} code @param {string} message */
  const fail = (code, message) => {
    d.stderr.write(`plexus: restore: ${message}\n`);
    return code;
  };

  let absent;
  try {
    absent = {
      data: await absentOrEmpty(data),
      config: await absentOrEmpty(config),
    };
    await checkManifest(backup);
  } catch (err) {
    if (err instanceof Refusal) return fail(err.exit, err.message);
    throw err;
  }

  try {
    await restoreInto(d, backup, data, config);
  } catch (err) {
    await undo(data, absent.data);
    await undo(config, absent.config);
    const why = errorText(err);
    return fail(EXIT.internal, `${why}; nothing was kept.`);
  }
  d.stdout.write(
    `Restored ${backup}\n  data:   ${data}\n  config: ${config}\n`,
  );
  return 0;
}
