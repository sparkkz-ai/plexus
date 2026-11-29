// Output for a person (cli.md section 4) and help (section 7).

import { callersOf, REGISTRY } from "../../core/registry/index.js";
import { kebab, kindOf } from "./parse.js";

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** @param {unknown} v */
const scalar = (v) =>
  v === null || ["string", "number", "boolean"].includes(typeof v);

/** @param {unknown} v */
function cell(v) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return ULID.test(v) ? v.slice(-8) : v;
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/**
 * An aligned table with short ids; the columns are the first item's
 * top-level scalar fields.
 * @param {Record<string, unknown>[]} items
 */
export function table(items) {
  if (items.length === 0) return "";
  const cols = Object.keys(items[0]).filter((k) => scalar(items[0][k]));
  const rows = [cols, ...items.map((it) => cols.map((c) => cell(it?.[c])))];
  const widths = cols.map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows
    .map((r) =>
      r
        .map((v, i) => (i < r.length - 1 ? v.padEnd(widths[i]) : v))
        .join("  ")
        .trimEnd(),
    )
    .map((line) => `${line}\n`)
    .join("");
}

/** @param {unknown} v */
const isPage = (v) =>
  !!v && typeof v === "object" && Array.isArray(/** @type {any} */ (v).items);

/** @param {string} s */
const line = (s) => (s.endsWith("\n") ? s : `${s}\n`);

/**
 * @param {string} name The command name.
 * @param {unknown} result
 */
export function formatResult(name, result) {
  const r = /** @type {any} */ (result);
  if (name === "role.show" && typeof r?.text === "string") return line(r.text);
  if (isPage(r)) {
    const more = r.next_cursor ? `more: --cursor ${r.next_cursor}\n` : "";
    return table(r.items) + more;
  }
  if (Array.isArray(r)) return table(r);
  if (r && typeof r === "object") {
    return Object.entries(r)
      .map(([k, v]) =>
        line(`${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`),
      )
      .join("");
  }
  return line(String(r));
}

/** @param {any} schema */
function typeName(schema) {
  if (typeof schema?.$ref === "string")
    return schema.$ref.replace("#/$defs/", "");
  if (Array.isArray(schema?.enum)) return schema.enum.join("|");
  const kind = kindOf(schema);
  return kind === "jsonOrString" ? "json|string" : kind;
}

/** `plexus help`: groups and their commands. */
export function helpAll() {
  const cli = REGISTRY.commands.filter((c) => c.transport.includes("cli"));
  let out =
    "Usage: plexus [--json] [--quiet] [--data <dir>] [--all] <command> [args]\n";
  for (const group of /** @type {string[]} */ (
    /** @type {unknown} */ (REGISTRY.groups)
  )) {
    const cmds = cli.filter((c) => c.group === group);
    const width = Math.max(0, ...cmds.map((c) => c.cli.length));
    out += `\n${group}\n`;
    for (const c of cmds)
      out += `  plexus ${c.cli.padEnd(width)}  ${c.summary}\n`;
  }
  return out;
}

/**
 * `plexus <words> --help`.
 * @param {import("./parse.js").Entry} entry
 */
export function helpCommand(entry) {
  const props = /** @type {Record<string, any>} */ (
    entry.args.properties ?? {}
  );
  const required = /** @type {string[]} */ (entry.args.required ?? []);
  const pos = entry.positional.map((p) => ` <${p}>`).join("");
  let out = `${entry.summary}\n\nUsage: plexus ${entry.cli}${pos}${
    Object.keys(props).length > entry.positional.length ? " [flags]" : ""
  }\n`;
  if (Object.keys(props).length) out += "\nArgs:\n";
  for (const [k, s] of Object.entries(props)) {
    const extra = [
      required.includes(k) ? "required" : "",
      s.default !== undefined ? `default ${JSON.stringify(s.default)}` : "",
      entry.text_args?.includes(k) ? `or --${kebab(k)}-file <path>` : "",
    ].filter(Boolean);
    out += `  --${kebab(k)} <${typeName(s)}>${extra.length ? `  (${extra.join("; ")})` : ""}\n`;
  }
  out += `\neffect: ${entry.effect}\n`;
  if (entry.effect !== "client")
    out += `callers: ${callersOf(REGISTRY, entry).join(", ")}\n`;
  const notes = /** @type {{ notes?: string }} */ (entry).notes;
  if (notes) out += `\n${notes}\n`;
  return out;
}
