// Where a job's code is, for a session that only reads it.

import fs from "node:fs";
import path from "node:path";
import {
  findJob,
  type JobsDeps,
  openProjectOf,
  projectTasksOf,
} from "../records/jobs.js";
import { parseDocument } from "../store/documents/index.js";

/** A folder that is a git working copy or a repository. */
const isRepo = (folder: string) => fs.existsSync(path.join(folder, ".git"));

/** The working copy a job's charter names. */
async function charterFolders(deps: JobsDeps, job: string): Promise<string[]> {
  const place = await findJob(deps.dataDir, job);
  if (!place) return [];
  const charter = await deps.store.read(path.join(place.dir, "charter.md"));
  if (!charter) return [];
  try {
    const { frontMatter } = parseDocument(charter.text, "Charter");
    const { path: own, repo } = (frontMatter?.worktree ?? {}) as {
      path?: string;
      repo?: string;
    };
    return [own, repo].filter((f) => f !== undefined);
  } catch {
    return [];
  }
}

/** Where `jobs` worked, latest first, then the repositories of worktrees. */
function workedIn(deps: JobsDeps, jobs: string[]): string[] {
  const marks = jobs.map(() => "?").join(", ");
  const rows = (sql: string) =>
    (deps.state.db.prepare(sql).all(...jobs) as { folder: string }[]).map(
      (r) => r.folder,
    );
  return [
    ...rows(
      `SELECT cwd AS folder FROM sessions
       WHERE job IN (${marks}) AND cwd IS NOT NULL ORDER BY created_at DESC LIMIT 50`,
    ),
    ...rows(
      `SELECT repo AS folder FROM worktrees
       WHERE created_by_job IN (${marks}) ORDER BY created_at DESC LIMIT 50`,
    ),
  ];
}

/**
 * At most two repository folders for a job, the nearest first: where its own
 * sessions worked or its charter points, else its project's. Only folders
 * that exist count.
 */
export async function repoFolders(
  deps: JobsDeps,
  job: string,
): Promise<string[]> {
  const found = (folders: (string | undefined)[]) =>
    [...new Set(folders)]
      .filter((f) => typeof f === "string" && path.isAbsolute(f) && isRepo(f))
      .slice(0, 2) as string[];
  const own = found([
    ...workedIn(deps, [job]),
    ...(await charterFolders(deps, job)),
  ]);
  if (own.length > 0) return own;
  const project = (await openProjectOf(deps, job)) ?? job;
  const all = [project, ...(await projectTasksOf(deps, project))];
  return found([
    ...(await charterFolders(deps, project)),
    ...workedIn(deps, all),
  ]).slice(0, 1);
}
