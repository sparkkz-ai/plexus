// `core:retention` (behaviour `storage.md`, data `state.md` section 6):
// deletes ignored files and expired database rows past their limits, and
// records `retention.run` with the counts. It never deletes a tracked
// document and never leaves the data folder.

import fs from "node:fs/promises";
import path from "node:path";
import { discardStaleDrafts } from "../outbox/approval.js";
import { loadJobs, refKey, settingsOf } from "../records/jobs.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {JobsDeps & { cacheDir?: string }} RetentionDeps `cacheDir` is
 *   `<OS cache dir>/plexus`; without it no scratch is pruned.
 * @typedef {{ run: (cmd: import("../write/index.js").WriteCommand) => Promise<unknown> }} WritePath
 *
 * @typedef {object} RetentionLimits Days, from `plexus.yaml` `retention`.
 * @property {number} attachments_days
 * @property {number} logs_days
 * @property {number} cache_days
 * @property {number} mail_days
 * @property {number} events_days
 * @property {number} inbox_days
 * @property {number} sessions_days
 */

export const RETENTION_ENTRY = "core:retention";
const ACTOR = `schedule:${RETENTION_ENTRY}`;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const RM = { force: true, maxRetries: 3 };

/**
 * Sub-folders of `dir`, not following links; none when it is missing.
 * @param {string} dir
 */
async function subFolders(dir) {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
}

/**
 * Every `runs/*\/attachments/` folder of live and archived jobs: the ignored
 * patterns of the data `.gitignore`.
 * @param {string} dataDir
 */
export async function attachmentFolders(dataDir) {
  /** @type {string[]} */
  const jobDirs = await subFolders(path.join(dataDir, "jobs"));
  for (const year of await subFolders(path.join(dataDir, "archive"))) {
    jobDirs.push(...(await subFolders(year)));
  }
  /** @type {string[]} */
  const out = [];
  for (const job of jobDirs) {
    for (const run of await subFolders(path.join(job, "runs"))) {
      const dir = path.join(run, "attachments");
      if ((await subFolders(run)).includes(dir)) out.push(dir);
    }
  }
  return out;
}

/**
 * Deletes files under `dir` modified before `cutoff`, not following links.
 * With `pruneEmpty`, removes folders below `dir` left empty.
 * @param {string} dir
 * @param {number} cutoff
 * @param {boolean} pruneEmpty
 * @returns {Promise<number>} Files deleted.
 */
async function deleteOldFiles(dir, cutoff, pruneEmpty) {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let deleted = 0;
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      deleted += await deleteOldFiles(abs, cutoff, pruneEmpty);
      if (pruneEmpty) await fs.rmdir(abs).catch(() => {});
    } else if (e.isFile()) {
      const st = await fs.lstat(abs).catch(() => null);
      if (st && st.mtimeMs < cutoff) {
        await fs.rm(abs, RM);
        deleted += 1;
      }
    }
  }
  return deleted;
}

/**
 * Newest modification time in `dir` and below, the folder included; not
 * following links.
 * @param {string} dir
 * @returns {Promise<number>}
 */
async function newestMtime(dir) {
  let newest = (await fs.lstat(dir).catch(() => null))?.mtimeMs ?? 0;
  const entries = await fs
    .readdir(dir, { withFileTypes: true })
    .catch(() => []);
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    const t = e.isDirectory()
      ? await newestMtime(abs)
      : ((await fs.lstat(abs).catch(() => null))?.mtimeMs ?? 0);
    if (t > newest) newest = t;
  }
  return newest;
}

/**
 * Removes `<cacheDir>/scratch/<job>/<run>/` folders whose newest file is older
 * than `cutoff` and that no session which has not ended belongs to, then job
 * folders left empty.
 * @param {RetentionDeps} deps
 * @param {number} cutoff
 * @returns {Promise<number>} Run folders removed.
 */
async function pruneScratch(deps, cutoff) {
  if (!deps.cacheDir) return 0;
  const inUse = new Set(
    deps.state.db
      .prepare(
        "SELECT job, run FROM sessions WHERE state <> 'ended' AND job IS NOT NULL AND run IS NOT NULL",
      )
      .all()
      .map((r) => `${r.job}/${r.run}`),
  );
  let removed = 0;
  for (const job of await subFolders(path.join(deps.cacheDir, "scratch"))) {
    for (const run of await subFolders(job)) {
      if (inUse.has(`${path.basename(job)}/${path.basename(run)}`)) continue;
      if ((await newestMtime(run)) >= cutoff) continue;
      await fs.rm(run, { ...RM, recursive: true });
      removed += 1;
    }
    await fs.rmdir(job).catch(() => {});
  }
  return removed;
}

/**
 * Ref keys named by any job, live or archived; null when the jobs cannot be
 * read, so no cached ref is deleted.
 * @param {JobsDeps} deps
 * @returns {Promise<Set<string> | null>}
 */
async function referencedRefs(deps) {
  try {
    const keys = new Set();
    for (const job of await loadJobs(deps, { archived: true })) {
      for (const r of job.front.refs ?? []) keys.add(refKey(r));
    }
    return keys;
  } catch {
    return null;
  }
}

/**
 * Runs `core:retention` once.
 * @param {RetentionDeps} deps
 * @param {WritePath} writePath
 * @param {RetentionLimits} limits
 * @returns {Promise<Record<string, number>>} Deleted counts by kind.
 */
export async function runRetention(deps, writePath, limits) {
  const now = deps.clock.nowMs();
  const before = (/** @type {number} */ days) => now - days * DAY_MS;
  const plexusDir = path.join(deps.dataDir, ".plexus");

  /** @type {Record<string, number>} */
  const deleted = { attachments: 0 };
  for (const dir of await attachmentFolders(deps.dataDir)) {
    deleted.attachments += await deleteOldFiles(
      dir,
      before(limits.attachments_days),
      true,
    );
  }
  deleted.logs = await deleteOldFiles(
    path.join(plexusDir, "logs"),
    before(limits.logs_days),
    false,
  );
  deleted.cache = await deleteOldFiles(
    path.join(plexusDir, "cache"),
    before(limits.cache_days),
    false,
  );
  deleted.scratch = await pruneScratch(deps, before(limits.cache_days));
  const refs = await referencedRefs(deps);

  await writePath.run({
    command: RETENTION_ENTRY,
    schedule: RETENTION_ENTRY,
    actor: ACTOR,
    detail: "retention",
    rows(tx) {
      const db = tx.db;
      const del = (/** @type {string} */ sql, /** @type {any[]} */ ...args) =>
        Number(db.prepare(sql).run(...args).changes);

      const mail = `SELECT m.id FROM messages m JOIN acks a ON a.mailbox = m.mailbox
        WHERE m.seq <= a.acked_seq AND m.created_at < ?
          AND NOT (m.kind = 'request' AND m.resolved_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM messages q LEFT JOIN acks qa ON qa.mailbox = q.mailbox
            WHERE q.id = m.reply_to AND q.kind = 'question' AND q.seq > COALESCE(qa.acked_seq, 0))`;
      const mailCut = before(limits.mail_days);
      del(`DELETE FROM deliveries WHERE message_id IN (${mail})`, mailCut);
      deleted.messages = del(
        `DELETE FROM messages WHERE id IN (${mail})`,
        mailCut,
      );
      deleted.reminders = del(
        "DELETE FROM reminders WHERE done_at IS NOT NULL AND done_at < ?",
        mailCut,
      );
      deleted.events = del(
        "DELETE FROM events WHERE rendered = 1 AND ts < ?",
        before(limits.events_days),
      );

      const intake = `SELECT id FROM intake_items
        WHERE (status <> 'new' OR in_set = 0)
          AND MAX(changed_at, status_at, last_seen_at) < ?`;
      const inboxCut = before(limits.inbox_days);
      del(`DELETE FROM intake_events WHERE item_id IN (${intake})`, inboxCut);
      deleted.intake_items = del(
        `DELETE FROM intake_items WHERE id IN (${intake})`,
        inboxCut,
      );

      const sessionsCut = before(limits.sessions_days);
      deleted.sessions = del(
        `DELETE FROM sessions WHERE state = 'ended' AND ended_at < ?
           AND id NOT IN (SELECT session FROM role_leases)`,
        sessionsCut,
      );
      deleted.worktrees = del(
        "DELETE FROM worktrees WHERE removed_at IS NOT NULL AND removed_at < ?",
        sessionsCut,
      );

      deleted.ref_cache = 0;
      if (refs) {
        const stale = db
          .prepare("SELECT key FROM ref_cache WHERE fetched_at < ?")
          .all(before(limits.cache_days));
        const drop = db.prepare("DELETE FROM ref_cache WHERE key = ?");
        for (const row of stale) {
          if (refs.has(String(row.key))) continue;
          deleted.ref_cache += Number(drop.run(String(row.key)).changes);
        }
      }

      const watchCut = before(limits.cache_days);
      deleted.watch_cache = del(
        "DELETE FROM watch_cache WHERE seen_at < ?",
        watchCut,
      );
      db.prepare(
        "DELETE FROM meta WHERE key LIKE 'watch:%' AND json_extract(value, '$.at') < ?",
      ).run(watchCut);

      deleted.browser_sessions = del(
        "DELETE FROM browser_sessions WHERE expires_at <= ?",
        now,
      );

      const stale = discardStaleDrafts(
        tx,
        now - (settingsOf(deps).outbox?.draft_ttl_hours ?? 24) * HOUR_MS,
      );
      deleted.drafts = stale.filter((e) => e.type === "action.state").length;
      return {
        events: [
          ...stale,
          { type: "retention.run", actor: ACTOR, data: { deleted } },
        ],
      };
    },
  });
  return deleted;
}
