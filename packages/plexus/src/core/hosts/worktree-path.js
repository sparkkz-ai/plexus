import fs from "node:fs";
import path from "node:path";

/**
 * The real path of a worktree folder, the `worktrees` row key; the resolved
 * path when the folder does not exist.
 * @param {string} p
 */
export function worktreePath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}
