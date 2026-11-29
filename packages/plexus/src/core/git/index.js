import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import nodeFs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { documentRev } from "../store/documents/store.js";

/** Subject limit and body line limit (data operations.md section 2). */
const SUBJECT_MAX = 72;
const BODY_MAX = 20;

export const RECOVER_SUBJECT = "plexus: recover uncommitted changes";

/**
 * @typedef {"data" | "config"} Repo
 *
 * @typedef {Object} MessageParts
 * @property {string} subject
 * @property {string[]} [lines] One line per rendered event, or the paths of
 *   an outside-changes commit.
 * @property {string} [command] `Plexus-Command` trailer.
 * @property {string} [schedule] `Plexus-Schedule` trailer; wins over `command`.
 * @property {string} actor
 * @property {{ first: number, last: number }} [events]
 *
 * @typedef {Object} CommitRequest
 * @property {string[]} paths Paths the command wrote, moved or deleted.
 * @property {string} [job]
 * @property {string} [command]
 * @property {string} [schedule] Scheduler entry id, for a scheduler run.
 * @property {string} [detail]
 * @property {string[]} [lines]
 * @property {string} actor
 * @property {{ first: number, last: number }} [events]
 * @property {boolean} [exact] Commit only `paths` (and outside writes first).
 *   Other recorded server writes stay pending and uncommitted, and are not
 *   treated as outside writes.
 *
 * @typedef {Object} CommitResult
 * @property {boolean} ok False when git failed; the failure is already logged.
 * @property {boolean} committed True when at least one commit was made.
 * @property {string} [error]
 *
 * @typedef {(args: string[], opts: { cwd: string, env: NodeJS.ProcessEnv,
 *   input?: string, buffer?: boolean }) => Promise<string | Buffer>} ExecGit
 */

/**
 * @param {string} prefix
 * @param {string | undefined} detail
 */
function fitSubject(prefix, detail) {
  if (!detail) return prefix;
  const chars = [...`${prefix} ${detail}`];
  if (chars.length <= SUBJECT_MAX) return chars.join("");
  return `${chars.slice(0, SUBJECT_MAX - 1).join("")}…`;
}

/**
 * `plexus: <job-id>: <command> <detail>`, or without the job.
 * @param {{ job?: string, command: string, detail?: string }} parts
 */
export function commandSubject({ job, command, detail }) {
  const prefix = job ? `plexus: ${job}: ${command}` : `plexus: ${command}`;
  return fitSubject(prefix, detail);
}

/**
 * `plexus: schedule <entry-id>: <detail>`.
 * @param {{ entry: string, detail?: string }} parts
 */
export function scheduleSubject({ entry, detail }) {
  return fitSubject(`plexus: schedule ${entry}:`, detail);
}

/** @param {number} n */
export function outsideSubject(n) {
  return `plexus: outside changes (${n} files)`;
}

/**
 * Subject, body of at most 20 lines, then trailers in the order the data
 * specification gives. No trailing newline.
 * @param {MessageParts} parts
 */
export function formatCommitMessage(parts) {
  const out = [parts.subject];
  const lines = parts.lines ?? [];
  if (lines.length > 0) {
    const body = lines.slice(0, BODY_MAX);
    if (lines.length > BODY_MAX) {
      body.push(`… and ${lines.length - BODY_MAX} more`);
    }
    out.push(body.join("\n"));
  }
  const trailers = [];
  if (parts.schedule) trailers.push(`Plexus-Schedule: ${parts.schedule}`);
  else if (parts.command) trailers.push(`Plexus-Command: ${parts.command}`);
  trailers.push(`Plexus-Actor: ${parts.actor}`);
  if (parts.events) {
    trailers.push(`Plexus-Events: ${parts.events.first}-${parts.events.last}`);
  }
  out.push(trailers.join("\n"));
  return out.join("\n\n");
}

/** @type {ExecGit} */
function defaultExecGit(args, { cwd, env, input, buffer }) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      {
        cwd,
        env,
        encoding: buffer ? "buffer" : "utf8",
        maxBuffer: 256 * 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const text = String(stderr ?? "").trim();
        reject(new Error(text || err.message));
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
}

/** @param {unknown} err */
function errorText(err) {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The git layer: commits per repository with a fixed author, outside writes
 * first and separately (data operations.md section 2, behaviour zones.md).
 *
 * The baseline for outside writes is `HEAD` plus the revisions the caller
 * reports with `recordWrite` since the last successful commit. With
 * `enabled: false` it runs no git at all and compares against the recorded
 * revisions only.
 *
 * @param {Object} options
 * @param {string} options.dataDir
 * @param {string} options.configDir
 * @param {boolean} [options.enabled] The `git_commits` setting; default true.
 * @param {{ name: string, email: string }} [options.author]
 * @param {{ nowMs(): number }} [options.clock] Sets commit dates when given.
 * @param {Record<string, string>} [options.env] Added to the child
 *   environment after every `GIT_*` variable of this process is removed.
 * @param {(message: string, error: unknown) => void} [options.log]
 * @param {(event: { repo: Repo, error: string }) => void} [options.onCommitFailed]
 *   Records `git.commit_failed`.
 * @param {Record<Repo, Map<string, string | null>>} [options.pending]
 *   Server-written revisions not yet committed, per repository.
 * @param {ExecGit} [options.execGit]
 * @param {typeof nodeFs} [options.fs]
 */
export function createGitLayer(options) {
  /** @type {Record<Repo, string>} */
  const roots = {
    data: path.resolve(options.dataDir),
    config: path.resolve(options.configDir),
  };
  const enabled = options.enabled !== false;
  const author = options.author ?? {
    name: "Plexus",
    email: "plexus@localhost",
  };
  const fsx = options.fs ?? nodeFs;
  const execGit = options.execGit ?? defaultExecGit;
  const log =
    options.log ??
    ((message) => {
      process.stderr.write(`${message}\n`);
    });
  const onCommitFailed = options.onCommitFailed ?? (() => {});
  const pending = options.pending ?? { data: new Map(), config: new Map() };
  /** @type {Record<Repo, Map<string, string | null>>} */
  const seen = { data: new Map(), config: new Map() };
  /** @type {Record<Repo, Promise<unknown>>} */
  const queue = { data: Promise.resolve(), config: Promise.resolve() };

  const configArgs = [
    "-c",
    `user.name=${author.name}`,
    "-c",
    `user.email=${author.email}`,
    "-c",
    "commit.gpgsign=false",
    // --no-verify skips pre-commit and commit-msg only; this also skips
    // prepare-commit-msg and post-commit.
    "-c",
    `core.hooksPath=${os.devNull}`,
    "-c",
    "core.safecrlf=false",
    // No background gc, maintenance or fsmonitor that could hold .git locks.
    "-c",
    "gc.auto=0",
    "-c",
    "maintenance.auto=false",
    "-c",
    "core.fsmonitor=false",
  ];

  function childEnv() {
    /** @type {NodeJS.ProcessEnv} */
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!/^GIT_/i.test(key)) env[key] = value;
    }
    Object.assign(env, options.env, {
      GIT_LITERAL_PATHSPECS: "1",
      GIT_TERMINAL_PROMPT: "0",
    });
    if (options.clock) {
      const date = `@${Math.floor(options.clock.nowMs() / 1000)} +0000`;
      env.GIT_AUTHOR_DATE = date;
      env.GIT_COMMITTER_DATE = date;
    }
    return env;
  }

  /**
   * @param {Repo} repo
   * @param {string[]} args
   * @param {{ input?: string, buffer?: boolean }} [opts]
   */
  function git(repo, args, opts = {}) {
    return execGit([...configArgs, ...args], {
      cwd: roots[repo],
      env: childEnv(),
      ...opts,
    });
  }

  /**
   * Repository-relative path with `/` separators.
   * @param {Repo} repo
   * @param {string} file
   */
  function rel(repo, file) {
    if (!path.isAbsolute(file)) {
      return path.normalize(file).split(path.sep).join("/");
    }
    const candidates = [roots[repo]];
    try {
      candidates.push(realpathSync.native(roots[repo]));
    } catch {}
    for (const root of candidates) {
      const r = path.relative(root, path.resolve(file));
      if (
        r &&
        !path.isAbsolute(r) &&
        r !== ".." &&
        !r.startsWith(`..${path.sep}`)
      ) {
        return r.split(path.sep).join("/");
      }
    }
    throw new RangeError(`${file} is outside the ${repo} folder`);
  }

  /**
   * Current revision of a path, or null when it does not exist.
   * @param {Repo} repo
   * @param {string} p
   */
  async function currentRev(repo, p) {
    try {
      return documentRev(
        await fsx.readFile(path.join(roots[repo], ...p.split("/"))),
      );
    } catch (err) {
      const code = /** @type {any} */ (err)?.code;
      if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
        return null;
      }
      throw err;
    }
  }

  /**
   * Tracked or untracked, not ignored, paths that differ from `HEAD`.
   * @param {Repo} repo
   */
  async function changedPaths(repo) {
    const out = String(
      await git(repo, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--no-renames",
      ]),
    );
    return [
      ...new Set(
        out
          .split("\0")
          .filter((entry) => entry.length > 3)
          .map((entry) => entry.slice(3)),
      ),
    ].sort();
  }

  /**
   * @param {Repo} repo
   * @param {string[]} paths
   * @param {string} message
   */
  async function commitPaths(repo, paths, message) {
    const input = `${paths.join("\0")}\0`;
    const fromStdin = ["--pathspec-from-file=-", "--pathspec-file-nul"];
    await git(repo, ["add", "-A", ...fromStdin], { input });
    await git(
      repo,
      [
        "commit",
        "--no-verify",
        "--quiet",
        "--cleanup=verbatim",
        "-m",
        message,
        ...fromStdin,
      ],
      { input },
    );
  }

  /**
   * Splits the changed paths into the server's and outside writes.
   * @param {Repo} repo
   * @param {Set<string>} own Paths the current command names.
   * @param {boolean} [exact] Only `own` is the server's; other matching
   *   recorded writes are left out of both lists.
   */
  async function classify(repo, own, exact = false) {
    const changed = await changedPaths(repo);
    /** @type {Map<string, string | null>} */
    const revs = new Map();
    const server = [];
    const outside = [];
    for (const p of changed) {
      const rev = await currentRev(repo, p);
      revs.set(p, rev);
      const map = pending[repo];
      if (exact) {
        if (own.has(p)) server.push(p);
        else if (!(map.has(p) && map.get(p) === rev)) outside.push(p);
        continue;
      }
      const mine = map.has(p) ? map.get(p) === rev : own.has(p);
      (mine ? server : outside).push(p);
    }
    return { server, outside, revs };
  }

  /**
   * Runs `fn` after earlier work on the same repository; never throws.
   * @param {Repo} repo
   * @param {() => Promise<boolean>} fn Resolves whether it committed.
   * @returns {Promise<CommitResult>}
   */
  function serial(repo, fn) {
    const run = queue[repo].then(async () => {
      try {
        return { ok: true, committed: await fn() };
      } catch (err) {
        const error = errorText(err);
        try {
          log(`git commit failed (${repo}): ${error}`, err);
          onCommitFailed({ repo, error });
        } catch {}
        return { ok: false, committed: false, error };
      }
    });
    queue[repo] = run;
    return run;
  }

  return {
    enabled,

    /**
     * Records a server write (`rev` null for a delete or the source of a move).
     * @param {Repo} repo
     * @param {string} file Absolute, or relative to the repository.
     * @param {string | null} rev
     */
    recordWrite(repo, file, rev) {
      const p = rel(repo, file);
      pending[repo].set(p, rev);
      seen[repo].set(p, rev);
    },

    /**
     * Reports the revision of a file the server just read. True the first
     * time a revision the server did not write is seen: the caller records
     * `doc.external_edit`.
     * @param {Repo} repo
     * @param {string} file
     * @param {string} rev
     */
    async observe(repo, file, rev) {
      const p = rel(repo, file);
      const known = seen[repo];
      if (known.has(p)) {
        if (known.get(p) === rev) return false;
        known.set(p, rev);
        return true;
      }
      known.set(p, rev);
      if (!enabled) return false;
      try {
        const tree = String(
          await git(repo, ["ls-tree", "-z", "HEAD", "--", p]),
        );
        if (!tree) return true;
        const oid = tree.split("\t")[0].split(" ")[2];
        const blob = await git(repo, ["cat-file", "blob", oid], {
          buffer: true,
        });
        return documentRev(/** @type {Buffer} */ (blob)) !== rev;
      } catch {
        return false;
      }
    },

    /**
     * Paths with an outside write. Without commits, only paths the server
     * recorded are known.
     * @param {Repo} repo
     */
    async outsideWrites(repo) {
      if (enabled) return (await classify(repo, new Set())).outside;
      const out = [];
      for (const [p, rev] of pending[repo]) {
        if ((await currentRev(repo, p)) !== rev) out.push(p);
      }
      return out.sort();
    },

    /**
     * Commits outside writes, then the command's paths and any earlier
     * uncommitted server writes. Never throws.
     * @param {Repo} repo
     * @param {CommitRequest} request
     */
    commit(repo, request) {
      if (!enabled) return Promise.resolve({ ok: true, committed: false });
      return serial(repo, async () => {
        const own = new Set(request.paths.map((p) => rel(repo, p)));
        const exact = request.exact === true;
        const { server, outside, revs } = await classify(repo, own, exact);
        if (server.length === 0) return false;
        const trailer = request.schedule
          ? { schedule: request.schedule }
          : { command: request.command };
        if (outside.length > 0) {
          await commitPaths(
            repo,
            outside,
            formatCommitMessage({
              subject: outsideSubject(outside.length),
              lines: outside,
              ...trailer,
              actor: "server",
            }),
          );
          // A recorded write overwritten from outside is no longer pending.
          if (exact) for (const p of outside) pending[repo].delete(p);
        }
        const subject = request.schedule
          ? scheduleSubject({ entry: request.schedule, detail: request.detail })
          : commandSubject({
              job: request.job,
              command: request.command ?? "",
              detail: request.detail,
            });
        await commitPaths(
          repo,
          server,
          formatCommitMessage({
            subject,
            lines: request.lines,
            ...trailer,
            actor: request.actor,
            events: request.events,
          }),
        );
        for (const p of server) {
          if (pending[repo].get(p) === revs.get(p)) pending[repo].delete(p);
        }
        return true;
      });
    },

    /**
     * Start-up: commits every uncommitted change in one commit. Never throws.
     * @param {Repo} repo
     * @param {{ crashed: boolean }} opts
     */
    recover(repo, { crashed }) {
      if (!enabled) return Promise.resolve({ ok: true, committed: false });
      return serial(repo, async () => {
        const changed = await changedPaths(repo);
        if (changed.length === 0) return false;
        await commitPaths(
          repo,
          changed,
          formatCommitMessage({
            subject: crashed ? RECOVER_SUBJECT : outsideSubject(changed.length),
            lines: changed,
            actor: "server",
          }),
        );
        pending[repo].clear();
        return true;
      });
    },
  };
}
