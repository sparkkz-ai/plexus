import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_GIT_ENV = {
  GIT_AUTHOR_NAME: "Plexus Test",
  GIT_AUTHOR_EMAIL: "test@plexus.local",
  GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
  GIT_COMMITTER_NAME: "Plexus Test",
  GIT_COMMITTER_EMAIL: "test@plexus.local",
  GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
  GIT_CONFIG_NOSYSTEM: "1",
};

/**
 * Gets or creates path to an isolated global config file inside .git or temp.
 *
 * @param {string} dir
 * @returns {Promise<string>}
 */
async function getIsolatedGlobalConfig(dir) {
  let targetDir = os.tmpdir();
  try {
    const stat = await fs.stat(path.join(dir, ".git"));
    if (stat.isDirectory()) {
      targetDir = path.join(dir, ".git");
    }
  } catch {
    targetDir = os.tmpdir();
  }

  const configPath = path.join(targetDir, "px-git-isolated-config");
  try {
    await fs.access(configPath);
  } catch {
    await fs.writeFile(configPath, "", "utf8");
  }
  return configPath;
}

/**
 * Runs a git command using execFile with isolated config and deterministic identity.
 *
 * @param {string} dir
 * @param {string[]} args
 * @param {Record<string, string>} [customEnv={}]
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
export async function runGit(dir, args, customEnv = {}) {
  const globalConfig = await getIsolatedGlobalConfig(dir);
  const baseArgs = [
    "-c",
    "core.autocrlf=false",
    "-c",
    "commit.gpgsign=false",
    ...args,
  ];

  const env = {
    ...process.env,
    ...DEFAULT_GIT_ENV,
    GIT_CONFIG_GLOBAL: globalConfig,
    ...customEnv,
  };

  const { stdout, stderr } = await execFileAsync("git", baseArgs, {
    cwd: dir,
    env,
    encoding: "utf8",
  });

  return { stdout, stderr };
}

/**
 * @typedef {Object} InitGitRepoOptions
 * @property {string} [initialBranch='main']
 */

/**
 * Initializes a git repository with isolated config and disabled GPG/autocrlf.
 *
 * @param {string} dir
 * @param {InitGitRepoOptions} [options={}]
 * @returns {Promise<void>}
 */
export async function initGitRepo(dir, options = {}) {
  const branch = options.initialBranch ?? "main";
  await runGit(dir, ["init", "--initial-branch", branch]);
  // Written to the repository config file rather than by four `git config`
  // runs: each run is a process spawn, which costs about a second on Windows CI.
  await fs.appendFile(
    path.join(dir, ".git", "config"),
    [
      "[user]",
      "\tname = Plexus Test",
      "\temail = test@plexus.local",
      "[core]",
      "\tautocrlf = false",
      "[commit]",
      "\tgpgsign = false",
      "",
    ].join("\n"),
    "utf8",
  );
}

/**
 * Writes content to a file inside the repository, stages it, and commits it.
 *
 * @param {string} dir
 * @param {string} relativePath
 * @param {string} content
 * @param {string} message
 * @param {{ env?: Record<string, string> }} [options={}]
 * @returns {Promise<void>}
 */
export async function commitFile(
  dir,
  relativePath,
  content,
  message,
  options = {},
) {
  const fullPath = path.join(dir, relativePath);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, content, "utf8");
  await runGit(dir, ["add", relativePath]);
  await runGit(dir, ["commit", "-m", message], options.env);
}

/**
 * @typedef {Object} GitStatusEntry
 * @property {string} statusCode
 * @property {string} path
 */

/**
 * Returns git status entries for the repository.
 *
 * @param {string} dir
 * @returns {Promise<GitStatusEntry[]>}
 */
export async function gitStatus(dir) {
  const { stdout } = await runGit(dir, ["status", "--porcelain"]);
  const lines = stdout.split("\n").filter((line) => line.trim().length > 0);
  return lines.map((line) => {
    const statusCode = line.slice(0, 2).trim();
    const filePath = line.slice(3).trim();
    return { statusCode, path: filePath };
  });
}

/**
 * @typedef {Object} GitLogEntry
 * @property {string} hash
 * @property {string} subject
 * @property {string} authorName
 * @property {string} authorEmail
 * @property {string} date
 */

/**
 * Returns commit history in chronological order.
 *
 * @param {string} dir
 * @param {string[]} [extraArgs=[]]
 * @returns {Promise<GitLogEntry[]>}
 */
export async function gitLog(dir, extraArgs = []) {
  const format = "%H%x1f%s%x1f%an%x1f%ae%x1f%aI";
  const { stdout } = await runGit(dir, [
    "log",
    `--format=${format}`,
    ...extraArgs,
  ]);
  const lines = stdout.split("\n").filter((line) => line.trim().length > 0);
  return lines.map((line) => {
    const [hash, subject, authorName, authorEmail, date] = line.split("\x1f");
    return {
      hash,
      subject,
      authorName,
      authorEmail,
      date,
    };
  });
}
