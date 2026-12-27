import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { errorText } from "../util/index.js";

/** Limits of a commit message: characters of the subject, lines of the body. */
const SUBJECT_MAX = 72;
const BODY_MAX = 20;

/**
 * @typedef {"data" | "config"} Repo
 *
 * @typedef {Object} CommitResult
 * @property {boolean} ok False when git failed; the failure is already logged.
 * @property {boolean} committed True when a commit was made.
 * @property {string} [error]
 *
 * @typedef {(args: string[], opts: { cwd: string, env: NodeJS.ProcessEnv,
 *   input?: string, buffer?: boolean }) => Promise<string | Buffer>} ExecGit
 */

/**
 * A commit message: one subject line cut to 72 characters, then at most 20
 * body lines.
 * @param {string} subject
 * @param {string[]} [lines]
 */
export function commitMessage(subject, lines = []) {
  const chars = [...subject.replace(/\s+/g, " ")];
  const head =
    chars.length <= SUBJECT_MAX
      ? chars.join("")
      : `${chars.slice(0, SUBJECT_MAX - 1).join("")}…`;
  if (lines.length === 0) return head;
  const body = lines.slice(0, BODY_MAX);
  if (lines.length > BODY_MAX) {
    body.push(`… and ${lines.length - BODY_MAX} more`);
  }
  return `${head}\n\n${body.join("\n")}`;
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

/**
 * The git layer: commits everything that changed in the data or the config
 * folder, whoever changed it, with a fixed author. With `enabled: false` it
 * runs no git at all.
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
 * @param {ExecGit} [options.execGit]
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
  const execGit = options.execGit ?? defaultExecGit;
  const log =
    options.log ??
    ((message) => {
      process.stderr.write(`${message}\n`);
    });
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
    Object.assign(env, options.env, { GIT_TERMINAL_PROMPT: "0" });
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
   */
  const git = async (repo, args) =>
    String(
      await execGit([...configArgs, ...args], {
        cwd: roots[repo],
        env: childEnv(),
      }),
    );

  /**
   * @param {Repo} repo
   * @param {string} message
   * @returns {Promise<CommitResult>}
   */
  async function commitAll(repo, message) {
    try {
      const status = ["status", "--porcelain=v1", "--untracked-files=all"];
      if ((await git(repo, status)) === "") {
        return { ok: true, committed: false };
      }
      await git(repo, ["add", "-A"]);
      // Staging can leave nothing, such as a change of line endings alone.
      if ((await git(repo, ["diff", "--cached", "--name-only"])) === "") {
        return { ok: true, committed: false };
      }
      await git(repo, [
        "commit",
        "--no-verify",
        "--quiet",
        "--cleanup=verbatim",
        "-m",
        message,
      ]);
      return { ok: true, committed: true };
    } catch (err) {
      const error = errorText(err);
      log(`git commit failed (${repo}): ${error}`, err);
      return { ok: false, committed: false, error };
    }
  }

  return {
    enabled,

    /**
     * Commits every uncommitted change of a repository, after earlier work
     * on it. Never throws.
     * @param {Repo} repo
     * @param {string} message
     * @returns {Promise<CommitResult>}
     */
    commit(repo, message) {
      if (!enabled) return Promise.resolve({ ok: true, committed: false });
      const run = queue[repo].then(() => commitAll(repo, message));
      queue[repo] = run;
      return run;
    },
  };
}
