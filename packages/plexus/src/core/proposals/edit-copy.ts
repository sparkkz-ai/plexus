// The private copy of the config folder an agent edits (`config.edit`). The
// server remembers the hash of every file it copied, so `config.propose` can
// tell a file the agent deleted from one it never had, and refuse to
// overwrite a config file that changed in the meantime.

import fs from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** Hash of each copied file, by its path in the config folder. */
export type Manifest = Record<string, string>;

const metaKey = (rel: string) => `config_edit:${rel}`;

/** The manifest of the copy at `rel` in the data folder, or null. */
export function readManifest(db: DatabaseSync, rel: string): Manifest | null {
  const row = db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .get(metaKey(rel)) as { value: string } | undefined;
  return row ? (JSON.parse(row.value) as Manifest) : null;
}

export function saveManifest(
  db: DatabaseSync,
  rel: string,
  manifest: Manifest,
): void {
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(metaKey(rel), JSON.stringify(manifest));
}

export function dropManifest(db: DatabaseSync, rel: string): void {
  db.prepare("DELETE FROM meta WHERE key = ?").run(metaKey(rel));
}

/**
 * Creates `rel` below `root` one folder at a time, so a symbolic link an
 * agent put on the way is never followed.
 * @returns The absolute path, or null when a part of it is not a folder.
 */
export async function makeFolder(
  root: string,
  rel: string,
): Promise<string | null> {
  let at = root;
  for (const part of rel.split("/")) {
    at = path.join(at, part);
    await fs.mkdir(at).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "EEXIST") throw err;
    });
    if (!(await fs.lstat(at)).isDirectory()) return null;
  }
  return at;
}

/**
 * What of the changed config the running server only takes in at a restart,
 * in the user's words.
 */
export function restartReasons(
  changes: { path: string; keys: string[] }[],
): string[] {
  const at: Record<string, Record<string, string>> = {
    "plexus.yaml": {
      host: "the agent host",
      runtime: "the agent runtime",
      plugins: "the enabled plugins",
      packages: "the installed packages",
      git_commits: "whether changes are committed",
    },
    "config/settings.yaml": {
      plugins: "plugin settings",
      server: "server settings",
      timezone: "the time zone",
    },
  };
  const out = new Set<string>();
  for (const { path: file, keys } of changes) {
    for (const key of keys) {
      const reason = at[file]?.[key];
      if (reason) out.add(reason);
    }
    if (/^custom\/(fragments|overlays|job-types)\//.test(file)) {
      out.add("instructions and job types");
    }
  }
  return [...out];
}
