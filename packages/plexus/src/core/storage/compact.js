// `storage.compactHistory` (behaviour `storage.md` "History compaction", data
// `operations.md` section 3.4): a dry run returns a plan hash; the same call
// with that plan within 10 minutes rewrites every branch of the data
// repository without the paths, then expires reflogs and runs gc.

import fs from "node:fs/promises";
import path from "node:path";
import { jcsSha256 } from "../jcs/index.js";
import { CommandError } from "../registry/errors.js";
import { withRetry } from "./backup.js";
import { createGitRun } from "./git-run.js";

/** @typedef {import("./backup.js").StorageDeps} StorageDeps */

const RECENT_BACKUP_MS = 24 * 3_600_000;
const PLAN_TTL_MS = 10 * 60_000;
const PRE_COMPACT = "refs/plexus/pre-compact";
const ZERO = /^0+$/;

/** Paths compaction never drops: cards, run reports and actions. */
function isProtected(/** @type {string} */ p) {
  return (
    /^(jobs|archive)\/(.+\/)?job\.md$/.test(p) ||
    /(^|\/)runs\/[^/]+\/report\.md$/.test(p) ||
    p.startsWith("actions/")
  );
}

/** @param {string} text */
const lines = (text) => text.split("\n").filter(Boolean);

/**
 * C1 and C3.
 * @param {StorageDeps} deps
 */
function checkState(deps) {
  const db = deps.state.db;
  const row = /** @type {{ value: string } | undefined} */ (
    db.prepare("SELECT value FROM meta WHERE key = 'last_backup_at'").get()
  );
  const last = row ? Number(row.value) : Number.NaN;
  if (!(deps.clock.nowMs() - last < RECENT_BACKUP_MS)) {
    throw new CommandError(
      "conflict",
      "No backup in the last 24 hours. Back up first.",
    );
  }
  if (db.prepare("SELECT 1 FROM actions WHERE state = 'sending'").get()) {
    throw new CommandError("conflict", "An action is being sent.");
  }
  if (
    db.prepare("SELECT 1 FROM schedules WHERE running_since IS NOT NULL").get()
  ) {
    throw new CommandError("conflict", "A scheduler entry is running.");
  }
}

/**
 * C2 and the dry run.
 * @param {import("./git-run.js").GitRun} git
 * @param {string} dir
 * @param {string[]} globs
 */
async function dryRun(git, dir, globs) {
  for (const g of globs) {
    if (path.isAbsolute(g) || g.split("/").includes("..")) {
      throw new CommandError(
        "invalid",
        `${g} is not relative to the data folder.`,
      );
    }
  }
  const specs = globs.map((g) => `:(glob)${g}`);
  const present = (
    await git(dir, ["ls-files", "-z", "--cached", "--others", "--", ...specs])
  )
    .split("\0")
    .filter(Boolean);
  if (present.length > 0) {
    throw new CommandError(
      "invalid",
      `${present[0]} exists in the working tree; only paths already deleted can be dropped from history.`,
    );
  }
  const touching = lines(
    await git(dir, [
      "rev-list",
      "--branches",
      "--full-history",
      "--",
      ...specs,
    ]),
  );
  const raw = await git(dir, [
    "log",
    "--branches",
    "--full-history",
    "--no-renames",
    "--format=",
    "--raw",
    "--no-abbrev",
    "-z",
    "--",
    ...specs,
  ]);
  /** @type {Set<string>} */
  const paths = new Set();
  /** @type {Set<string>} */
  const blobs = new Set();
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length - 1; i++) {
    const meta = parts[i].trim();
    if (!meta.startsWith(":")) continue;
    const blob = meta.split(" ")[3];
    paths.add(parts[i + 1]);
    if (blob && !ZERO.test(blob)) blobs.add(blob);
    i++;
  }
  const matched = [...paths].sort();
  const refused = matched.find(isProtected);
  if (refused) {
    throw new CommandError(
      "invalid",
      `${refused} is a card, run report or action and is never deleted.`,
    );
  }
  let bytes = 0;
  if (blobs.size > 0) {
    const sizes = await git(
      dir,
      ["cat-file", "--batch-check=%(objectsize:disk)"],
      { input: `${[...blobs].join("\n")}\n` },
    );
    for (const n of lines(sizes)) bytes += Number(n) || 0;
  }
  const heads = await git(dir, [
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    "refs/heads",
  ]);
  const plan = jcsSha256({
    globs: [...new Set(globs)].sort(),
    heads: lines(heads),
    paths: matched,
    commits: touching.length,
    bytes,
  });
  return { plan, specs, matched, touching, bytes, heads: lines(heads) };
}

/**
 * Step 3: a new commit for every commit whose tree holds a matching path or
 * whose parent was rewritten; then each branch moves to its new commit.
 * @param {import("./git-run.js").GitRun} git
 * @param {string} dir
 * @param {string[]} specs
 * @param {Set<string>} touching
 * @param {string[]} heads `<sha> <ref>` lines.
 * @returns {Promise<number>} Commits rewritten.
 */
async function rewrite(git, dir, specs, touching, heads) {
  const indexFile = path.resolve(
    dir,
    (await git(dir, ["rev-parse", "--git-dir"])).trim(),
    "plexus-compact.index",
  );
  const index = { GIT_INDEX_FILE: indexFile };
  /** @type {Map<string, string>} */
  const map = new Map();
  /** @type {Map<string, string>} */
  const trees = new Map();
  /** @type {Set<string>} Commits whose tree held a matching path. */
  const dirty = new Set();
  let changed = 0;
  const commits = lines(
    await git(dir, ["rev-list", "--reverse", "--topo-order", "--branches"]),
  );
  for (const sha of commits) {
    const raw = await git(dir, ["cat-file", "commit", sha]);
    const split = raw.indexOf("\n\n");
    const header = (split < 0 ? raw : raw.slice(0, split)).split("\n");
    const body = split < 0 ? "" : raw.slice(split);
    const tree = header[0].slice("tree ".length);
    const parents = header
      .filter((l) => l.startsWith("parent "))
      .map((l) => l.slice("parent ".length));
    const newParents = parents.map((p) => map.get(p) ?? p);
    let newTree = tree;
    if (
      touching.has(sha) ||
      parents.length > 1 ||
      parents.some((p) => dirty.has(p))
    ) {
      let filtered = trees.get(tree);
      if (filtered === undefined) {
        await git(dir, ["read-tree", tree], { env: index });
        await git(
          dir,
          ["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--", ...specs],
          { env: index },
        );
        filtered = (await git(dir, ["write-tree"], { env: index })).trim();
        trees.set(tree, filtered);
      }
      newTree = filtered;
      if (newTree !== tree) dirty.add(sha);
    }
    if (newTree === tree && newParents.every((p, i) => p === parents[i])) {
      map.set(sha, sha);
      continue;
    }
    /** @type {string[]} */
    const out = [`tree ${newTree}`];
    for (const p of newParents) out.push(`parent ${p}`);
    let signature = false;
    for (const l of header.slice(1)) {
      if (l.startsWith("parent ")) continue;
      // A signature no longer matches the rewritten commit.
      if (l.startsWith("gpgsig")) {
        signature = true;
        continue;
      }
      if (signature && l.startsWith(" ")) continue;
      signature = false;
      out.push(l);
    }
    const next = (
      await git(dir, ["hash-object", "-t", "commit", "-w", "--stdin"], {
        input: `${out.join("\n")}${body}`,
      })
    ).trim();
    map.set(sha, next);
    changed++;
  }
  await withRetry(() => fs.rm(indexFile, { force: true }));
  for (const line of heads) {
    const [old, ref] = line.split(" ");
    const next = map.get(old) ?? old;
    if (next !== old) await git(dir, ["update-ref", ref, next, old]);
  }
  return changed;
}

/**
 * The `storage.compactHistory` handler. Plans live in memory: a restart
 * forgets them, and the dashboard runs the dry run again.
 * @param {StorageDeps} deps
 * @returns {import("../registry/handlers.js").Handler}
 */
export function createCompaction(deps) {
  const git = createGitRun({ env: deps.gitEnv, execGit: deps.execGit });
  const dir = deps.dataDir;
  /** @type {Map<string, number>} When each plan was issued. */
  const plans = new Map();

  return async (args, ctx) => {
    checkState(deps);
    const dry = await dryRun(git, dir, args.paths);
    const summary = {
      plan_sha256: dry.plan,
      paths: dry.matched,
      bytes_reclaimable: dry.bytes,
    };
    const now = deps.clock.nowMs();
    if (args.plan === undefined) {
      plans.set(dry.plan, now);
      return {
        applied: false,
        ...summary,
        commits_rewritten: dry.touching.length,
      };
    }
    if (args.plan !== dry.plan) {
      throw new CommandError(
        "conflict",
        "The plan differs from the current dry run; run it again.",
        { current: dry.plan },
      );
    }
    const issued = plans.get(args.plan);
    if (issued === undefined || now - issued > PLAN_TTL_MS) {
      plans.delete(args.plan);
      throw new CommandError(
        "conflict",
        "The plan has expired; run the dry run again.",
      );
    }
    plans.delete(args.plan);

    deps.maintenance.active = true;
    let rewritten = 0;
    try {
      await deps.writePath.flush();
      // The flush may have committed queued writes since the dry run.
      const heads = lines(
        await git(dir, [
          "for-each-ref",
          "--format=%(objectname) %(refname)",
          "refs/heads",
        ]),
      );
      await git(dir, ["update-ref", PRE_COMPACT, "HEAD"]);
      try {
        rewritten = await rewrite(
          git,
          dir,
          dry.specs,
          new Set(dry.touching),
          heads,
        );
      } catch (err) {
        for (const line of heads) {
          const [old, ref] = line.split(" ");
          await git(dir, ["update-ref", ref, old]).catch(() => {});
        }
        throw new CommandError(
          "internal",
          `Rewriting history failed; every branch is back where it was: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      for (const ref of lines(
        await git(dir, [
          "for-each-ref",
          "--format=%(refname)",
          "refs/original",
        ]),
      )) {
        await git(dir, ["update-ref", "-d", ref]);
      }
      await git(dir, ["update-ref", "-d", PRE_COMPACT]);
      await git(dir, ["reflog", "expire", "--expire=now", "--all"]);
      await git(dir, ["gc", "--prune=now", "--quiet"]);
    } finally {
      deps.maintenance.active = false;
    }
    return ctx.write({
      rows: () => ({
        result: {
          applied: true,
          ...summary,
          commits_rewritten: rewritten,
        },
        events: [
          {
            type: "history.compacted",
            actor: ctx.actor ?? "user",
            data: { paths: dry.matched, commits_rewritten: rewritten },
          },
        ],
      }),
    });
  };
}
