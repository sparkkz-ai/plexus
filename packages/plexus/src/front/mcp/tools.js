// MCP tool definitions built from the bundled registry (mcp.md section 2).

import { roleMayCall } from "../../core/roles/index.js";

/**
 * @typedef {import("../../core/registry/load.js").Registry} Registry
 * @typedef {import("../../core/registry/load.js").CommandEntry} CommandEntry
 *
 * @typedef {object} Tool
 * @property {string} name
 * @property {string} description
 * @property {Record<string, any>} inputSchema
 * @property {{ readOnlyHint: boolean, idempotentHint: boolean, destructiveHint: boolean, openWorldHint: boolean }} annotations
 */

/** Commands that may send outward (T7). */
const OPEN_WORLD = new Set([
  "outbox.approve",
  "outbox.approveFromChat",
  "outbox.submit",
]);

/**
 * T3: `plexus_` + the command name with `.` replaced by `_`.
 * @param {string} name
 */
export function toolName(name) {
  return `plexus_${name.replaceAll(".", "_")}`;
}

/**
 * T5: a copy of `schema` with every `#/$defs/...` reference inlined.
 * @param {any} schema
 * @param {Record<string, any>} defs
 * @returns {any}
 */
export function inlineRefs(schema, defs) {
  if (Array.isArray(schema)) return schema.map((s) => inlineRefs(s, defs));
  if (!schema || typeof schema !== "object") return schema;
  if (typeof schema.$ref === "string" && schema.$ref.startsWith("#/$defs/")) {
    const { $ref, ...rest } = schema;
    const target = inlineRefs(defs[$ref.slice("#/$defs/".length)], defs);
    return { ...target, ...inlineRefs(rest, defs) };
  }
  /** @type {Record<string, any>} */
  const out = {};
  for (const [k, v] of Object.entries(schema)) out[k] = inlineRefs(v, defs);
  return out;
}

/**
 * @param {Registry} registry
 * @param {CommandEntry} entry
 * @returns {Tool}
 */
function toolOf(registry, entry) {
  const notes = /** @type {any} */ (entry).notes;
  return {
    name: toolName(entry.name),
    description: `${entry.summary}\nEffect: ${entry.effect}.${notes ? `\n${notes}` : ""}`,
    inputSchema: inlineRefs(entry.args, registry.$defs),
    annotations: {
      readOnlyHint: entry.effect === "read",
      idempotentHint:
        entry.idempotent === "yes" || entry.idempotent === "keyed",
      destructiveHint: false,
      openWorldHint: OPEN_WORLD.has(entry.name),
    },
  };
}

/**
 * T1, T8: one tool per command with `mcp` in `transport` and the credential
 * kind in `callers`, narrowed by the session role when it is known.
 * `role` is a session role, `null` for a credential with no session (reads and
 * `session.register` only), or `undefined` when it could not be found out
 * (the list for the credential kind).
 * @param {Registry} registry
 * @param {"agent" | "reviewer"} kind
 * @param {string | null} [role]
 * @returns {Tool[]}
 */
export function buildTools(registry, kind, role) {
  return registry.commands
    .filter(
      (c) =>
        c.transport.includes("mcp") &&
        (c.callers ?? registry.effects[c.effect] ?? []).includes(kind) &&
        (role === undefined ||
          (role === null
            ? c.effect === "read" || c.name === "session.register"
            : roleMayCall(c, role))),
    )
    .map((c) => toolOf(registry, c));
}
