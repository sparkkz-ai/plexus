// Owner-only on Windows: an ACL for the user's numeric SID alone, by the
// `icacls` method SP-4 records. Used for the agent file token and the CLI's
// session token cache.

/**
 * @param {(file: string, args: string[]) => Promise<{ stdout: string }>} execFile
 * @param {string} target
 * @param {boolean} [folder] Inherit the grant to the folder's contents.
 */
export async function windowsOwnerOnly(execFile, target, folder = false) {
  const { stdout } = await execFile("whoami.exe", [
    "/user",
    "/fo",
    "csv",
    "/nh",
  ]);
  const sid = stdout.trim().split(",").at(-1)?.replaceAll('"', "");
  if (!sid?.startsWith("S-")) throw new Error("cannot read the user SID");
  await execFile("icacls.exe", [
    target,
    "/inheritance:r",
    "/grant:r",
    `*${sid}:${folder ? "(OI)(CI)(F)" : "(F)"}`,
  ]);
}
