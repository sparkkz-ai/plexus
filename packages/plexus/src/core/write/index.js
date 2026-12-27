import fs from "node:fs/promises";
import path from "node:path";
import { appendEvents, eventsAfter, eventText } from "../events/index.js";
import { commitMessage } from "../git/index.js";
import { createLogs } from "../logs/index.js";
import { atomicWrite, StoreError } from "../store/documents/index.js";

/** Changes are committed to git at most this long after they are made. */
export const COMMIT_DELAY_MS = 5 * 60 * 1000;

/**
 * Lines each `.gitignore` must hold (data `examples/gitignore.txt` and
 * `examples/config-gitignore.txt`); start-up adds any that are missing.
 */
export const GITIGNORE_LINES = Object.freeze({
  data: Object.freeze([
    "/.plexus/",
    "/jobs/*/runs/*/attachments/",
    "/archive/*/*/runs/*/attachments/",
    ".*.plexus-tmp-*",
  ]),
  config: Object.freeze([
    "/config/local.yaml",
    "/location.json",
    ".*.plexus-tmp-*",
  ]),
});

/** @type {Repo[]} */
const REPOS = ["data", "config"];

/**
 * @typedef {import("../git/index.js").Repo} Repo
 * @typedef {import("../events/index.js").EventInput} EventInput
 * @typedef {import("../events/index.js").EventRecord} EventRecord
 * @typedef {import("../store/state/index.js").WriteTransaction} WriteTransaction
 * @typedef {ReturnType<typeof import("../store/documents/index.js").createDocumentStore>} DocumentStore
 * @typedef {ReturnType<DocumentStore["writeSet"]>} WriteSet
 *
 * @typedef {object} CommandContext
 * @property {import("node:sqlite").DatabaseSync} db The write connection, for
 *   reads in step 1.
 * @property {any} plan What `check` returned.
 * @property {any} plugins What `plugins` returned.
 *
 * @typedef {Pick<WriteSet, "write" | "update" | "setSection" | "move" | "remove"> & Pick<DocumentStore, "read">} DocumentWriter
 *   Step 3 writes. `setSection` refuses a file that does not exist, so a job
 *   card is only ever created with `write`. `move` moves a job folder; the
 *   files at its source are recorded as deleted.
 *
 * @typedef {object} RowsResult
 * @property {unknown} [result] The reply's `result`.
 * @property {EventInput[]} [events] Appended in the same transaction.
 *
 * @typedef {object} WriteCommand
 * @property {string} command Registry name, for the commit message.
 * @property {string} actor
 * @property {string} [job]
 * @property {string} [schedule] Scheduler entry id, for a command a
 *   scheduler entry runs; the commit names the entry.
 * @property {string} [detail] Commit subject detail.
 * @property {(ctx: CommandContext) => unknown} [check] Step 1: preconditions;
 *   throws `conflict`, `not_found` or `invalid`.
 * @property {(plan: any, ctx: CommandContext) => Promise<unknown>} [plugins]
 *   Step 2, outside the store lock; `rows` rechecks state.
 * @property {(docs: DocumentWriter, ctx: CommandContext) => Promise<void>} [documents]
 *   Step 3.
 * @property {(tx: WriteTransaction, ctx: CommandContext) => RowsResult | void | Promise<RowsResult | void>} [rows]
 *   Step 4, inside one SQLite transaction.
 *
 * @typedef {object} WriteReply
 * @property {true} ok
 * @property {unknown} result
 * @property {number} rev Global revision after the command.
 *
 * @typedef {object} StartupResult
 * @property {string[]} removed Temporary files deleted.
 * @property {Repo[]} gitignore Repositories whose `.gitignore` was repaired.
 *
 * @typedef {(fn: () => void, ms: number) => () => void} Schedule
 *   Calls `fn` after `ms`; returns a cancel function.
 */

/** @type {Schedule} */
function defaultSchedule(fn, ms) {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** @param {unknown} err */
function errorText(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The write path: every command that changes stored data runs through it, one
 * at a time under one lock. A command checks, writes its documents, then
 * changes its database rows and records its events in one transaction. The
 * log lines of those events are written straight after, before the reply.
 *
 * Git is the history of the two folders, not part of a write: everything
 * that changed is committed together every `COMMIT_DELAY_MS`, on `flush` and
 * at shutdown.
 *
 * @param {object} options
 * @param {import("../store/state/index.js").StateDb} options.state
 * @param {DocumentStore} options.store
 * @param {ReturnType<typeof import("../git/index.js").createGitLayer>} options.git
 * @param {string} options.dataDir
 * @param {string} options.configDir
 * @param {string | (() => string)} options.timezone
 * @param {(job: string) => import("../store/documents/kinds.js").KindOptions | undefined} [options.kindOptions]
 * @param {Schedule} [options.schedule]
 * @param {(message: string, error: unknown) => void} [options.log]
 * @param {{ nowMs(): number }} [options.clock] Times the start-up recovery steps.
 */
export function createWritePath(options) {
  const { state, store, git } = options;
  /** @type {Record<Repo, string>} */
  const roots = {
    data: path.resolve(options.dataDir),
    config: path.resolve(options.configDir),
  };
  const schedule = options.schedule ?? defaultSchedule;
  const log =
    options.log ??
    ((message) => {
      process.stderr.write(`${message}\n`);
    });

  /** @type {Promise<unknown>} */
  let lockTail = Promise.resolve();
  /**
   * @template T
   * @param {() => T | Promise<T>} fn
   * @returns {Promise<T>}
   */
  function locked(fn) {
    const run = lockTail.then(fn);
    lockTail = run.catch(() => {});
    return run;
  }

  /** @type {(() => void) | null} */
  let cancelTimer = null;
  let closing = false;
  /**
   * What each repository's next commit names: a subject per command that
   * wrote there, and the text of the events.
   * @type {Record<Repo, { subjects: string[], lines: string[] }>}
   */
  const uncommitted = {
    data: { subjects: [], lines: [] },
    config: { subjects: [], lines: [] },
  };

  /**
   * @param {string} abs
   * @returns {Repo}
   */
  function repoOf(abs) {
    for (const repo of REPOS) {
      const r = path.relative(roots[repo], abs);
      if (
        r &&
        !path.isAbsolute(r) &&
        r !== ".." &&
        !r.startsWith(`..${path.sep}`)
      ) {
        return repo;
      }
    }
    throw new RangeError(`${abs} is outside both folders`);
  }

  const logs = createLogs({
    state,
    store,
    dataDir: roots.data,
    timezone: options.timezone,
    kindOptions: options.kindOptions,
    log,
  });

  /**
   * Restores a command's documents after it failed.
   * @param {WriteSet} set
   */
  async function undo(set) {
    try {
      await set.restore();
    } catch (err) {
      log(`restoring written documents failed: ${errorText(err)}`, err);
    }
  }

  /**
   * The command, under the lock.
   * @param {WriteCommand} cmd
   * @param {CommandContext} ctx
   * @param {boolean} runCheck
   * @returns {Promise<WriteReply>}
   */
  async function writeSteps(cmd, ctx, runCheck) {
    if (runCheck && cmd.check) ctx.plan = await cmd.check(ctx);
    const set = store.writeSet();
    /** @type {DocumentWriter} */
    const docs = {
      read: store.read,
      write: set.write,
      update: set.update,
      setSection: guardedSection,
      remove: set.remove,
      move: set.move,
    };
    /** @type {DocumentWriter["setSection"]} */
    async function guardedSection(file, kind, name, body, opts) {
      if (!(await store.read(file))) {
        throw new StoreError(
          "not_found",
          `${path
            .relative(roots[repoOf(path.resolve(file))], path.resolve(file))
            .split(path.sep)
            .join("/")} does not exist.`,
        );
      }
      return set.setSection(file, kind, name, body, opts);
    }
    try {
      await cmd.documents?.(docs, ctx);
    } catch (err) {
      await undo(set);
      throw err;
    }
    let out;
    try {
      out = await state.writeTransaction(async (tx) => {
        const before = tx.storeRev();
        /** @type {RowsResult} */
        const rows = (await cmd.rows?.(tx, ctx)) || {};
        appendEvents(tx, rows.events ?? []);
        return {
          result: rows.result ?? null,
          // Also those `rows` appended itself.
          events: eventsAfter(tx.db, before),
          rev: tx.storeRev(),
        };
      });
    } catch (err) {
      await undo(set);
      throw err;
    }
    // The command has succeeded; nothing below may fail it.
    await logs.append(out.events);
    noteWrite(cmd, new Set([...set.paths].map(repoOf)), out.events);
    return { ok: true, result: out.result, rev: out.rev };
  }

  /**
   * Notes a command for the next commit's message and starts its timer.
   * @param {WriteCommand} cmd
   * @param {Set<Repo>} repos The repositories whose documents it wrote.
   * @param {EventRecord[]} events
   */
  function noteWrite(cmd, repos, events) {
    const lines = events.map(eventText).filter((t) => t !== null);
    // Log lines are in the data folder.
    if (lines.length > 0) repos.add("data");
    const subject = cmd.schedule
      ? `schedule ${cmd.schedule}: ${cmd.detail ?? ""}`
      : `${cmd.job ? `${cmd.job}: ` : ""}${cmd.command} ${cmd.detail ?? ""}`;
    for (const repo of repos) {
      uncommitted[repo].subjects.push(subject.trim());
      uncommitted[repo].lines.push(...lines);
    }
    if (repos.size > 0 && !cancelTimer && !closing) {
      cancelTimer = schedule(() => {
        cancelTimer = null;
        void flush();
      }, COMMIT_DELAY_MS);
    }
  }

  /**
   * Records `git.commit_failed` (operations.md section 2).
   * @param {Repo} repo
   * @param {string | undefined} error
   */
  async function commitFailed(repo, error) {
    log(`git commit failed (${repo}): ${error}`, error);
    try {
      const events = await state.writeTransaction((tx) =>
        appendEvents(tx, [
          {
            type: "git.commit_failed",
            actor: "server",
            data: { repo, error: error ?? "unknown error" },
          },
        ]),
      );
      await logs.append(events);
    } catch (err) {
      log(`recording git.commit_failed failed: ${errorText(err)}`, err);
    }
  }

  /**
   * Commits everything that changed in both repositories, under the lock.
   * What a failed commit held stays for the next one.
   * @param {string} [subject] For changes no command here made.
   */
  async function commitAll(subject = "outside changes") {
    for (const repo of REPOS) {
      const { subjects, lines } = uncommitted[repo];
      const title =
        subjects.length === 0
          ? subject
          : subjects.length === 1
            ? subjects[0]
            : `${subjects.length} changes`;
      const result = await git.commit(
        repo,
        commitMessage(`plexus: ${title}`, lines),
      );
      if (result.ok) uncommitted[repo] = { subjects: [], lines: [] };
      else await commitFailed(repo, result.error);
    }
  }

  /**
   * Commits now what has changed in either folder. Never throws.
   * @returns {Promise<void>}
   */
  function flush() {
    cancelTimer?.();
    cancelTimer = null;
    return locked(() => commitAll());
  }

  /**
   * Adds the missing required lines to both `.gitignore` files.
   * @returns {Promise<Repo[]>}
   */
  async function restoreGitignore() {
    /** @type {Repo[]} */
    const repaired = [];
    for (const repo of REPOS) {
      const file = path.join(roots[repo], ".gitignore");
      let link = false;
      try {
        link = (await fs.lstat(file)).isSymbolicLink();
      } catch (err) {
        if (/** @type {any} */ (err)?.code !== "ENOENT") throw err;
      }
      if (link) {
        // Never read or follow it: that would copy the target into the
        // repository. The rename below replaces the link itself.
        log(
          `${file} is a symbolic link; replaced with a file holding only the required lines`,
          null,
        );
      }
      const current = link ? "" : ((await store.read(file))?.text ?? "");
      const have = new Set(current.split(/\r?\n/).map((l) => l.trim()));
      const missing = GITIGNORE_LINES[repo].filter((l) => !have.has(l));
      if (missing.length === 0) continue;
      const head =
        current === "" || current.endsWith("\n") ? current : `${current}\n`;
      store.checkZone(file);
      await atomicWrite(file, `${head}${missing.join("\n")}\n`);
      repaired.push(repo);
    }
    return repaired;
  }

  return {
    /**
     * Runs one write command. Resolves with the reply once its documents,
     * rows, events and log lines are written. A command that fails leaves no
     * written document, row or event.
     * @param {WriteCommand} cmd
     * @returns {Promise<WriteReply>}
     */
    async run(cmd) {
      if (closing) {
        throw Object.assign(new Error("The server is stopping."), {
          code: "unavailable",
        });
      }
      /** @type {CommandContext} */
      const ctx = { db: state.db, plan: undefined, plugins: undefined };
      if (!cmd.plugins) return locked(() => writeSteps(cmd, ctx, true));
      const plugins = cmd.plugins;
      ctx.plan = await locked(() => cmd.check?.(ctx));
      ctx.plugins = await plugins(ctx.plan, ctx);
      return locked(() => writeSteps(cmd, ctx, false));
    },

    flush,

    /**
     * Start-up recovery: deletes old temporary files, puts back missing
     * `.gitignore` lines (first, so `.plexus/` cannot be committed), then
     * commits what the last run left uncommitted.
     * @param {{ crashed: boolean }} opts
     * @returns {Promise<StartupResult>}
     */
    startup({ crashed }) {
      return locked(async () => {
        // One log line per step with its duration, for a slow start.
        let lapMs = options.clock?.nowMs() ?? 0;
        /** @param {string} what */
        const lap = (what) => {
          if (!options.clock) return;
          const now = options.clock.nowMs();
          log(`start-up: recovery ${what} took ${now - lapMs} ms`, undefined);
          lapMs = now;
        };
        const removed = await store.cleanTemp();
        lap("temporary files");
        const gitignore = await restoreGitignore();
        lap(".gitignore lines");
        await commitAll(
          crashed ? "recover uncommitted changes" : "outside changes",
        );
        lap("uncommitted changes");
        return { removed, gitignore };
      });
    },

    /**
     * Commits what is left. Later `run` calls are refused.
     * @returns {Promise<void>}
     */
    close() {
      closing = true;
      return flush();
    },
  };
}
