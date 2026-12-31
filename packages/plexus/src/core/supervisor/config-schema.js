// What the dashboard needs to draw a plugin's settings: its `config_schema`
// file and the secrets its manifest declares (plugin README 2.5).

import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";

/**
 * @typedef {{ def(id: string): import("./index.js").PluginDef, has(id: string): boolean, ids(): string[] }} DefSource
 */

/**
 * @param {DefSource} supervisor
 * @param {Pick<import("../secrets/named.ts").NamedSecrets, "of">} [named]
 */
export function createSchemaReader(supervisor, named) {
  /** @type {Map<string, { schema: Record<string, any> | null }>} */
  const cache = new Map();

  /**
   * The plugin's config schema, or null when it has none or cannot be read.
   * @param {string} id
   * @returns {Promise<Record<string, any> | null>}
   */
  async function schema(id) {
    if (!supervisor.has(id)) return null;
    const def = supervisor.def(id);
    if (!def.config_schema) return null;
    const file = path.join(def.dir, def.config_schema);
    const hit = cache.get(file);
    if (hit) return hit.schema;
    /** @type {Record<string, any> | null} */
    let parsed = null;
    try {
      const value = YAML.parse(await fs.readFile(file, "utf8"), {
        version: "1.2",
      });
      if (value && typeof value === "object" && !Array.isArray(value)) {
        parsed = value;
      }
    } catch {
      parsed = null;
    }
    cache.set(file, { schema: parsed });
    return parsed;
  }

  /**
   * The secrets the plugin declares, with whether each is required, then
   * those the user named. `named`: the user may add more of this one.
   * @param {string} id
   * @returns {{ name: string, required: boolean, named?: true, label?: string }[]}
   */
  function secrets(id) {
    if (!supervisor.has(id)) return [];
    const declared = (supervisor.def(id).secrets ?? []).map((d) =>
      typeof d === "string"
        ? { name: d, required: true }
        : {
            name: d.name,
            required: d.required !== false,
            ...(d.named ? { named: /** @type {const} */ (true) } : {}),
          },
    );
    const own = (named?.of(id) ?? []).map((s) => ({ ...s, required: false }));
    return [...declared, ...own];
  }

  return { schema, secrets };
}
