import fs from "node:fs/promises";

/**
 * Makes a symbolic link to a file. Windows allows that only to administrators
 * and in developer mode, so elsewhere the test is skipped and this returns
 * false; CI may make links, so there a refusal fails the test. For a link to a
 * folder use a junction, which needs no permission.
 * @param {import("node:test").TestContext} t
 * @param {string} target @param {string} link
 */
export async function linkFile(t, target, link) {
  try {
    await fs.symlink(target, link);
    return true;
  } catch (err) {
    const refused = /** @type {NodeJS.ErrnoException} */ (err).code === "EPERM";
    if (process.platform !== "win32" || !refused || process.env.CI) throw err;
    t.skip("Windows does not let this user make symbolic links to files");
    return false;
  }
}
