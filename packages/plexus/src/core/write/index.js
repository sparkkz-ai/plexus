import fs from "node:fs/promises";
import path from "node:path";
import { appendEvents, eventText } from "../events/index.js";
import { createCoreRenderers, createRenderRunner } from "../render/index.js";
import {
  atomicWrite,
  documentRev,
  StoreError,
} from "../store/documents/index.js";

/** Steps 5 and 6 wait at most this long after a command's step 4 (rule 4). */
export const FLUSH_DELAY_MS = 1000;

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
 *   files at its source are recorded as deleted. `read` runs the queued
 *   renders first: a command that writes back what it read must use it, or
 *   it overwrites what an earlier command's render adds.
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
 * @typedef {object} Queued A command waiting for steps 5 and 6.
 * @property {WriteCommand} command
 * @property {EventRecord[]} events
 * @property {Set<string>} paths Absolute paths written in step 3.
 *
 * @typedef {object} StartupResult
 * @property {string[]} removed Temporary files deleted (R1).
 * @property {Repo[]} gitignore Repositories whose `.gitignore` was repaired.
 * @property {number} rendered Events rendered (R6).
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
 * The write path: the command step of behaviour `README.md` (steps 1 to 7,
 * rules 1 to 5) and the start-up recovery steps R1, R2, R3 (`.gitignore`
 * lines) and R6 of `server.md`.
 *
 * Steps 1, 3 and 4 of every command, and every deferred render and commit,
 * run one at a time under one lock, so a command's documents never land
 * while another command's commit is being made. Steps 5 and 6 run after
 * `FLUSH_DELAY_MS`, for every queued command in order: render that command's
 * events, then commit exactly its paths and the files its render wrote.
 *
 * The git layer passed in should not record `git.commit_failed` itself: the
 * write path records it from the commit result.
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

  /** @type {Queued[]} */
  const queue = [];
  /** @type {(() => void) | null} */
  let cancelTimer = null;
  let closing = false;
  /** Paths of failed commits, included in the next commit (operations.md 2). */
  /** @type {Record<Repo, Set<string>>} */
  const carry = { data: new Set(), config: new Set() };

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

  /** Render writes of the current pass; null outside a pass. */
  /** @type {Set<string> | null} */
  let renderWrites = null;
  /**
   * @param {import("../store/documents/store.js").WriteResult} res
   */
  function noteRender(res) {
    renderWrites?.add(res.path);
    git.recordWrite(repoOf(res.path), res.path, res.rev);
    return res;
  }
  /** @type {DocumentStore} */
  const renderStore = {
    ...store,
    write: (file, content, kind, opts) =>
      store.write(file, content, kind, opts).then(noteRender),
    update: (file, kind, fn, opts) =>
      store.update(file, kind, fn, opts).then(noteRender),
    setSection: (file, kind, name, body, opts) =>
      store.setSection(file, kind, name, body, opts).then(noteRender),
  };
  const core = createCoreRenderers({
    state,
    store: renderStore,
    dataDir: roots.data,
    timezone: options.timezone,
    kindOptions: options.kindOptions,
  });

  /**
   * Restores step 3's files after a failed step 3 or 4 (rule 1).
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
   * Steps 1 (unless already run), 3 and 4, under the lock.
   * @param {WriteCommand} cmd
   * @param {CommandContext} ctx
   * @param {boolean} runCheck
   * @returns {Promise<WriteReply>}
   */
  async function writeSteps(cmd, ctx, runCheck) {
    if (runCheck && cmd.check) ctx.plan = await cmd.check(ctx);
    const set = store.writeSet();
    /** Revision each step 3 write produced, by path. */
    /** @type {Map<string, string>} */
    const revs = new Map();
    /**
     * Before the command's first document write, renders and commits every
     * queued command, so no earlier command's commit can hold this
     * command's changes (operations.md section 2). `runFlush`, not `flush`:
     * the lock is already held.
     * @template {{ path: string, rev: string }} R
     * @param {() => Promise<R>} write
     * @returns {Promise<R>}
     */
    async function docWrite(write) {
      if (queue.length > 0) await runFlush();
      const res = await write();
      revs.set(res.path, res.rev);
      return res;
    }
    /** @type {DocumentWriter} */
    const docs = {
      async read(file) {
        if (queue.length > 0) await runFlush();
        return store.read(file);
      },
      write: (file, content, kind, opts) =>
        docWrite(() => set.write(file, content, kind, opts)),
      update: (file, kind, fn, opts) =>
        docWrite(() => set.update(file, kind, fn, opts)),
      setSection: (file, kind, name, body, opts) =>
        docWrite(() => guardedSection(file, kind, name, body, opts)),
      async remove(file) {
        if (queue.length > 0) await runFlush();
        return set.remove(file);
      },
      async move(from, to) {
        if (queue.length > 0) await runFlush();
        return set.move(from, to);
      },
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
        /** @type {RowsResult} */
        const rows = (await cmd.rows?.(tx, ctx)) || {};
        const events = appendEvents(tx, rows.events ?? []);
        return { result: rows.result ?? null, events, rev: tx.storeRev() };
      });
    } catch (err) {
      await undo(set);
      throw err;
    }
    // The command has succeeded; nothing below may fail it (rule 4).
    /** @type {Set<string>} */
    const paths = new Set();
    for (const abs of set.paths) {
      paths.add(abs);
      try {
        const rev = revs.has(abs)
          ? revs.get(abs)
          : (await store.read(abs))?.rev;
        git.recordWrite(repoOf(abs), abs, rev ?? null);
      } catch (err) {
        log(`recording a write failed: ${errorText(err)}`, err);
      }
    }
    queue.push({ command: cmd, events: out.events, paths });
    arm();
    return { ok: true, result: out.result, rev: out.rev };
  }

  function arm() {
    if (cancelTimer || queue.length === 0) return;
    cancelTimer = schedule(() => {
      cancelTimer = null;
      void flush();
    }, FLUSH_DELAY_MS);
  }

  /**
   * Records `git.commit_failed` (operations.md section 2).
   * @param {Repo} repo
   * @param {string | undefined} error
   */
  async function commitFailed(repo, error) {
    log(`git commit failed (${repo}): ${error}`, error);
    try {
      await state.writeTransaction((tx) =>
        appendEvents(tx, [
          {
            type: "git.commit_failed",
            actor: "server",
            data: { repo, error: error ?? "unknown error" },
          },
        ]),
      );
    } catch (err) {
      log(`recording git.commit_failed failed: ${errorText(err)}`, err);
    }
  }

  /**
   * Runs every core renderer through a render runner. With `owner`, events
   * of a later batched command are held, so only events of command `index`
   * and events of no queued command are rendered. Never throws.
   * @param {Map<number, number>} [owner] Event seq to batch index.
   * @param {number} [index]
   * @returns {Promise<{ rendered: number, wrote: Set<string> }>}
   */
  async function renderPass(owner, index = 0) {
    const wrote = new Set();
    renderWrites = wrote;
    const renderers = owner
      ? core.list.map((r) => ({
          name: r.name,
          applies: r.applies,
          /** @param {EventRecord[]} events */
          async render(events) {
            const later = (/** @type {EventRecord} */ e) =>
              (owner.get(e.seq) ?? -1) > index;
            const mine = events.filter((e) => !later(e));
            const res = /** @type {{ held?: number[] } | undefined} */ (
              mine.length > 0 ? await r.render(mine) : undefined
            );
            return {
              held: [
                ...(res?.held ?? []),
                ...events.filter(later).map((e) => e.seq),
              ],
            };
          },
        }))
      : core.list;
    let rendered = 0;
    try {
      ({ rendered } = await createRenderRunner({ state, renderers }).run());
    } catch (err) {
      log(`render failed: ${errorText(err)}`, err);
    } finally {
      renderWrites = null;
    }
    return { rendered, wrote };
  }

  /**
   * Step 6 for one command: its paths, its render's files and any paths of
   * an earlier failed commit, per repository.
   * @param {Queued} entry
   * @param {Set<string>} rendered
   */
  async function commitEntry(entry, rendered) {
    const { command: cmd, events } = entry;
    /** @type {Record<Repo, Set<string>>} */
    const byRepo = { data: new Set(), config: new Set() };
    for (const abs of [...entry.paths, ...rendered]) {
      byRepo[repoOf(abs)].add(abs);
    }
    const lines = events
      .filter((e) => e.rendered === 0)
      .map((e) => eventText(e))
      .filter((t) => t !== null);
    const range =
      events.length > 0
        ? { first: events[0].seq, last: events[events.length - 1].seq }
        : undefined;
    for (const repo of REPOS) {
      const paths = [...carry[repo], ...byRepo[repo]];
      if (paths.length === 0) continue;
      /** @type {import("../git/index.js").CommitResult} */
      const result = await git.commit(repo, {
        paths,
        job: cmd.job,
        command: cmd.command,
        ...(cmd.schedule ? { schedule: cmd.schedule } : {}),
        detail: cmd.detail,
        lines,
        actor: cmd.actor,
        events: range,
        exact: true,
      });
      if (result.ok) {
        carry[repo].clear();
      } else {
        for (const p of paths) carry[repo].add(p);
        await commitFailed(repo, result.error);
      }
    }
  }

  /** Steps 5 and 6 for every queued command, in order. */
  async function runFlush() {
    const batch = queue.splice(0);
    if (batch.length === 0) return;
    /** @type {Map<number, number>} */
    const owner = new Map();
    batch.forEach((entry, i) => {
      for (const e of entry.events) owner.set(e.seq, i);
    });
    for (let i = 0; i < batch.length; i++) {
      try {
        const { wrote } = await renderPass(owner, i);
        await commitEntry(batch[i], wrote);
      } catch (err) {
        log(`render or commit failed: ${errorText(err)}`, err);
      }
    }
  }

  /**
   * Runs steps 5 and 6 now for every queued command. Never throws.
   * @returns {Promise<void>}
   */
  function flush() {
    if (cancelTimer) {
      cancelTimer();
      cancelTimer = null;
    }
    return locked(runFlush);
  }

  /**
   * Commits every uncommitted change of a repository as a crash recovery
   * (`plexus: recover uncommitted changes`).
   * @param {Repo} repo
   * @param {boolean} crashed
   */
  async function recover(repo, crashed) {
    /** @type {import("../git/index.js").CommitResult} */
    const result = await git.recover(repo, { crashed });
    if (result.ok) carry[repo].clear();
    else await commitFailed(repo, result.error);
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

  /**
   * Commits a start-up repair (`plexus: startup <repair>`, SCR-040): exactly
   * `paths`, plus the paths of an earlier failed commit.
   * @param {"gitignore" | "render" | "snapshots"} repair
   * @param {Iterable<string>} paths Absolute.
   */
  async function commitRepair(repair, paths) {
    /** @type {Record<Repo, string[]>} */
    const byRepo = { data: [], config: [] };
    for (const abs of paths) byRepo[repoOf(abs)].push(abs);
    for (const repo of REPOS) {
      if (byRepo[repo].length === 0) continue;
      const all = [...carry[repo], ...byRepo[repo]];
      /** @type {import("../git/index.js").CommitResult} */
      const result = await git.commit(repo, {
        paths: all,
        command: "startup",
        detail: repair,
        actor: "server",
        exact: true,
      });
      if (result.ok) {
        carry[repo].clear();
      } else {
        for (const p of all) carry[repo].add(p);
        await commitFailed(repo, result.error);
      }
    }
  }

  /**
   * Commits a repaired `.gitignore` on its own, before R2. The repository's
   * other changes are recorded as pending at their current revision, so
   * this commit leaves them for R2's recovery commit, which clears them.
   * @param {Repo} repo
   */
  async function commitGitignore(repo) {
    if (!git.enabled) return;
    /** @param {string} abs */
    const revOf = async (abs) => {
      try {
        return documentRev(await fs.readFile(abs));
      } catch {
        return null;
      }
    };
    try {
      for (const rel of await git.outsideWrites(repo)) {
        const abs = path.join(roots[repo], ...rel.split("/"));
        git.recordWrite(repo, abs, await revOf(abs));
      }
    } catch (err) {
      log(`listing outside writes failed: ${errorText(err)}`, err);
    }
    const file = path.join(roots[repo], ".gitignore");
    git.recordWrite(repo, file, await revOf(file));
    await commitRepair("gitignore", [file]);
  }

  return {
    /**
     * Runs one write command (the command step). Resolves with the reply
     * once step 4 has committed; steps 5 and 6 follow within
     * `FLUSH_DELAY_MS`. A failure in steps 1 to 4 rejects and leaves no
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
     * Start-up recovery, in this order: R1 delete old temporary files; R3
     * restore missing `.gitignore` lines and commit them (before any
     * recovery commit, so `.plexus/` cannot be committed); R2 commit
     * uncommitted changes in each repository; R6 render every unrendered
     * event, then rewrite differing action snapshots. Each repair that
     * wrote files is its own `plexus: startup <repair>` commit (SCR-040).
     * @param {{ crashed: boolean }} opts
     * @returns {Promise<StartupResult>}
     */
    startup({ crashed }) {
      return locked(async () => {
        // One log line per recovery step with its duration, for a slow start.
        let lapMs = options.clock?.nowMs() ?? 0;
        /** @param {string} what */
        const lap = (what) => {
          if (!options.clock) return;
          const now = options.clock.nowMs();
          log(`start-up: recovery ${what} took ${now - lapMs} ms`, undefined);
          lapMs = now;
        };
        const removed = await store.cleanTemp();
        lap("R1 temporary files");
        const gitignore = await restoreGitignore();
        for (const repo of gitignore) await commitGitignore(repo);
        lap("R3 .gitignore lines");
        for (const repo of REPOS) {
          await recover(repo, crashed);
          lap(`R2 outside writes in ${repo}`);
        }
        const { rendered, wrote } = await renderPass();
        lap(`R6 render of ${rendered} events`);
        await commitRepair("render", wrote);
        lap("R6 render commit");
        const snapshots = new Set();
        renderWrites = snapshots;
        try {
          await core.snapshots.repairSnapshots();
        } catch (err) {
          log(`snapshot repair failed: ${errorText(err)}`, err);
        } finally {
          renderWrites = null;
        }
        lap("R6 action snapshots");
        await commitRepair("snapshots", snapshots);
        lap("R6 snapshot commit");
        return { removed, gitignore, rendered };
      });
    },

    /**
     * Shutdown step 5: runs the queued steps 5 and 6, renders what is left,
     * and when a commit failed or a render wrote files, commits them as a
     * recovery commit. Later `run` calls are refused.
     * @returns {Promise<void>}
     */
    async close() {
      closing = true;
      await flush();
      await locked(async () => {
        const { wrote } = await renderPass();
        for (const repo of REPOS) {
          const renderedHere = repo === "data" && wrote.size > 0;
          if (carry[repo].size > 0 || renderedHere) {
            await recover(repo, true);
          }
        }
      });
    },
  };
}
