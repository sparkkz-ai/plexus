// The user's whole-file versions of built-in and package resources. For each
// one the server remembers (in the `meta` table) the hash of the user's file
// and of the text it replaced, so it can say when the replaced text has
// changed since the user wrote theirs.

import type { DatabaseSync } from "node:sqlite";
import { type Layer, resolveLayers } from "./resolve.js";
import { resourceSha256 } from "./sections.js";

export type Override = {
  /** Relative to the config folder. */
  path: string;
  /** The user's text, and the text it replaces. */
  text: string;
  base: string;
  /** Why the user's text is not used, or null when it is. */
  problem: string | null;
};

type Seen = Record<string, { own: string; base: string }>;

const KEY = "override_bases";

function read(db: DatabaseSync): Seen {
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(KEY) as
    | { value: string }
    | undefined;
  return row ? (JSON.parse(row.value) as Seen) : {};
}

/** Paths of the overrides whose replaced text changed since they were written. */
export function changedOverrides(
  db: DatabaseSync,
  overrides: Override[],
): Set<string> {
  const seen = read(db);
  return new Set(
    overrides
      .filter((o) => {
        const was = seen[o.path];
        return (
          was?.own === resourceSha256(o.text) &&
          was.base !== resourceSha256(o.base)
        );
      })
      .map((o) => o.path),
  );
}

/**
 * Remembers what each override replaces now: for a new one, one whose text
 * changed, and each of `saved`. Others keep what they had; ones that are gone
 * are dropped.
 */
export function recordOverrides(
  db: DatabaseSync,
  layers: Layer[],
  saved: string[] = [],
): void {
  // A layer that failed to load says nothing about its overrides.
  const loaded = (type: string) => layers.some((l) => l.type === type);
  if (!loaded("core") || !loaded("user")) return;
  const seen = read(db);
  const next: Seen = {};
  for (const o of resolveLayers(layers).overrides) {
    const own = resourceSha256(o.text);
    const was = seen[o.path];
    next[o.path] =
      was?.own === own && !saved.includes(o.path)
        ? was
        : { own, base: resourceSha256(o.base) };
  }
  if (JSON.stringify(next) === JSON.stringify(seen)) return;
  db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(KEY, JSON.stringify(next));
}
