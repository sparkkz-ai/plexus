// Secrets the user names. A manifest may let the user add more of a declared
// secret (`named`): the token `work` of `github_token` is stored as
// `github_token_work`. A plugin receives only names that start with a secret it
// declares, so a setting cannot make it read another plugin's secret.

import { CommandError } from "../registry/errors.js";

/** The `plugin_state` row that lists the names; the values are in the store. */
const ROW = ["core", "core.named_secrets"] as const;

interface NamedDecl {
  name: string;
  named?: { settings: string[]; reserved?: string[] };
}
interface Def {
  id: string;
  secrets?: (string | NamedDecl)[];
}

export interface NamedSecrets {
  /** The named secrets of a plugin, stored or used by its settings. */
  of(id: string): { name: string; label: string }[];
  /** Throws `invalid` when the user may not use the name. */
  check(name: string): void;
  add(name: string): void;
  remove(name: string): void;
  /** The plugins whose settings use the named secret. */
  usedBy(name: string): string[];
}

/** The strings at a dotted path; `*` stands for every entry of a list. */
function stringsAt(value: unknown, path: string[]): string[] {
  if (path.length === 0) return typeof value === "string" ? [value] : [];
  const [key, ...rest] = path;
  if (key === "*") {
    return Array.isArray(value) ? value.flatMap((v) => stringsAt(v, rest)) : [];
  }
  if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) {
    return [];
  }
  return stringsAt((value as Record<string, unknown>)[key], rest);
}

export function createNamedSecrets(o: {
  defs: Def[];
  db: import("node:sqlite").DatabaseSync;
  clock: { nowMs(): number };
  configFor: (id: string) => unknown;
}): NamedSecrets {
  const { db } = o;

  const stored = (): string[] => {
    const row = db
      .prepare("SELECT value FROM plugin_state WHERE plugin = ? AND key = ?")
      .get(...ROW) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : [];
  };
  const save = (names: Set<string>) => {
    db.prepare(
      `INSERT INTO plugin_state (plugin, key, value, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (plugin, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(...ROW, JSON.stringify([...names].sort()), o.clock.nowMs());
  };

  const families = (def: Def) =>
    (def.secrets ?? []).filter(
      (d): d is Required<NamedDecl> => typeof d !== "string" && !!d.named,
    );
  const declares = (def: Def, name: string) =>
    (def.secrets ?? []).some(
      (d) => (typeof d === "string" ? d : d.name) === name,
    );
  /** The declared secret `name` is a named one of. */
  const familyOf = (def: Def, name: string) =>
    declares(def, name)
      ? undefined
      : families(def).find((d) => name.startsWith(`${d.name}_`));

  /** What the settings use: a label, or the whole name of the secret. */
  const used = (def: Def) =>
    families(def).flatMap((d) =>
      d.named.settings
        .flatMap((path) => stringsAt(o.configFor(def.id), path.split(".")))
        .filter((v) => !d.named.reserved?.includes(v))
        .map((v) =>
          v === d.name || v.startsWith(`${d.name}_`) ? v : `${d.name}_${v}`,
        ),
    );

  return {
    of(id) {
      const def = o.defs.find((d) => d.id === id);
      if (!def || families(def).length === 0) return [];
      return [...new Set([...stored(), ...used(def)])]
        .sort()
        .flatMap((name) => {
          const family = familyOf(def, name);
          return family
            ? [{ name, label: name.slice(family.name.length + 1) }]
            : [];
        });
    },
    check(name) {
      for (const def of o.defs) {
        const family = familyOf(def, name);
        const label = family && name.slice(family.name.length + 1);
        if (label && family.named.reserved?.includes(label)) {
          throw new CommandError(
            "invalid",
            `${label} has a meaning of its own in the settings of ${def.id}; choose another name.`,
          );
        }
      }
    },
    add(name) {
      if (o.defs.some((def) => familyOf(def, name))) {
        save(new Set([...stored(), name]));
      }
    },
    remove(name) {
      const names = new Set(stored());
      if (names.delete(name)) save(names);
    },
    usedBy: (name) =>
      o.defs
        .filter((def) => familyOf(def, name) && used(def).includes(name))
        .map((def) => def.id),
  };
}
