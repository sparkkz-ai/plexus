// Parses `plexus` command lines against the registry (cli.md section 1).

import fs from "node:fs/promises";
import path from "node:path";
import { REGISTRY } from "../../core/registry/index.js";

/** @typedef {import("../../core/registry/load.js").CommandEntry & { text_args?: string[] }} Entry */

/** A command line that breaks the syntax: `usage`, exit 2. */
export class CliUsageError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.code = "usage";
    /** @type {Globals | undefined} */
    this.globals = undefined;
  }
}

/**
 * @typedef {object} Globals
 * @property {boolean} json
 * @property {boolean} quiet
 * @property {boolean} all
 * @property {boolean} help
 * @property {boolean} version
 * @property {string} [data]
 *
 * @typedef {object} Parsed
 * @property {"command" | "help" | "version"} kind
 * @property {Entry} [entry]
 * @property {Record<string, unknown>} input
 * @property {Globals} globals
 * @property {string[]} fileArgs Text args read from a file or stdin.
 */

/** @type {Record<string, "json" | "quiet" | "all" | "help" | "version">} */
const GLOBAL_FLAGS = {
  "--json": "json",
  "--quiet": "quiet",
  "--all": "all",
  "--help": "help",
  "--version": "version",
};

/** @param {any} schema @returns {any} */
function resolve(schema) {
  let s = schema ?? {};
  while (typeof s.$ref === "string") {
    s = /** @type {any} */ (REGISTRY.$defs)[s.$ref.replace("#/$defs/", "")];
  }
  return s;
}

/**
 * How the CLI reads an arg's text: `string`, `integer`, `number`,
 * `boolean`, `array`, `json` (JSON text) or `jsonOrString` (JSON, else the
 * text itself, for args that also take a plain string).
 * @param {any} schema
 * @returns {string}
 */
export function kindOf(schema) {
  const s = resolve(schema);
  const alts = s.anyOf ?? s.oneOf;
  if (Array.isArray(alts)) {
    const kinds = new Set(alts.map(kindOf));
    if (kinds.size === 1) return [...kinds][0];
    return kinds.has("string") ? "jsonOrString" : "json";
  }
  if (Array.isArray(s.type)) {
    if (s.type.length === 1) return kindOf({ type: s.type[0] });
    return s.type.includes("string") ? "jsonOrString" : "json";
  }
  if (typeof s.type === "string") {
    return s.type === "object" || s.type === "null" ? "json" : s.type;
  }
  const values = s.enum ?? ("const" in s ? [s.const] : null);
  if (values) {
    return values.every((/** @type {unknown} */ v) => typeof v === "string")
      ? "string"
      : "json";
  }
  return "jsonOrString";
}

/** @param {any} schema */
export const itemsOf = (schema) => resolve(schema).items;

const CANDIDATES = REGISTRY.commands
  .filter((c) => c.transport.includes("cli"))
  .map((c) => {
    const parts = c.cli.split(" ");
    return {
      entry: /** @type {Entry} */ (c),
      words: parts.filter((p) => !p.startsWith("--")),
      fixed: parts.filter((p) => p.startsWith("--")),
    };
  })
  .sort(
    (a, b) =>
      b.words.length + b.fixed.length - (a.words.length + a.fixed.length),
  );

/**
 * Finds the command with the longest matching `cli` value.
 * @param {string[]} head Words before `--`.
 */
function match(head) {
  for (const c of CANDIDATES) {
    if (!c.words.every((w, i) => head[i] === w)) continue;
    const rest = head.slice(c.words.length);
    if (!c.fixed.every((f) => rest.includes(f))) continue;
    return {
      entry: c.entry,
      used: c.words.length,
      rest: rest.filter((w) => !c.fixed.includes(w)),
    };
  }
  return null;
}

/**
 * @param {string} kind
 * @param {string} raw
 * @param {string} arg
 */
function convert(kind, raw, arg) {
  const bad = () =>
    new CliUsageError(`--${kebab(arg)}: not a valid ${kind}: ${raw}`);
  switch (kind) {
    case "integer":
      if (!/^-?\d+$/.test(raw)) throw bad();
      return Number(raw);
    case "number": {
      const n = Number(raw);
      if (raw.trim() === "" || !Number.isFinite(n)) throw bad();
      return n;
    }
    case "json":
      try {
        return JSON.parse(raw);
      } catch {
        throw bad();
      }
    case "jsonOrString":
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    case "boolean":
      throw bad();
    default:
      return raw;
  }
}

/**
 * The elements of `raw` when it is JSON text of an array, else null.
 * @param {string} raw
 * @returns {unknown[] | null}
 */
function jsonArray(raw) {
  if (!raw.trimStart().startsWith("[")) return null;
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** @param {string} name */
export const kebab = (name) => name.replaceAll("_", "-");

/**
 * @param {string[]} argv
 * @param {{ cwd: string, readStdin?: () => Promise<string> }} opts
 * @returns {Promise<Parsed>}
 */
export async function parseArgv(argv, opts) {
  /** @type {Globals} */
  const globals = {
    json: false,
    quiet: false,
    all: false,
    help: false,
    version: false,
  };
  try {
    return await parse(argv, opts, globals);
  } catch (err) {
    if (err instanceof CliUsageError) err.globals = globals;
    throw err;
  }
}

/**
 * @param {string[]} argv
 * @param {{ cwd: string, readStdin?: () => Promise<string> }} opts
 * @param {Globals} globals
 * @returns {Promise<Parsed>}
 */
async function parse(argv, opts, globals) {
  /** @type {string[]} */
  const toks = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      toks.push(...argv.slice(i));
      break;
    }
    if (a in GLOBAL_FLAGS) globals[GLOBAL_FLAGS[a]] = true;
    else if (a === "--data") {
      if (i + 1 >= argv.length)
        throw new CliUsageError("--data needs a folder");
      globals.data = argv[++i];
    } else if (a.startsWith("--data=")) globals.data = a.slice(7);
    else toks.push(a);
  }
  const end = toks.indexOf("--");
  const head = end < 0 ? toks : toks.slice(0, end);
  const tail = end < 0 ? [] : toks.slice(end + 1);
  if (head.length === 0) {
    return {
      kind: globals.version && !globals.help ? "version" : "help",
      input: {},
      globals,
      fileArgs: [],
    };
  }
  if (head[0] === "help") {
    const m = head.length > 1 ? match(head.slice(1)) : null;
    if (head.length > 1 && !m) {
      throw new CliUsageError(`Unknown command: ${head.slice(1).join(" ")}`);
    }
    return { kind: "help", entry: m?.entry, input: {}, globals, fileArgs: [] };
  }
  const m = match(head);
  if (!m) throw new CliUsageError(`Unknown command: ${head.join(" ")}`);
  const { entry } = m;
  if (globals.help)
    return { kind: "help", entry, input: {}, globals, fileArgs: [] };

  /** @type {Record<string, any>} */
  const props = entry.args.properties ?? {};
  /** @type {Record<string, unknown>} */
  const input = {};
  /** @type {string[]} */
  const fileArgs = [];
  /** @type {string[]} */
  const positional = [];
  /** @param {string} arg @param {unknown} value */
  const set = (arg, value) => {
    if (kindOf(props[arg]) === "array") {
      const list = /** @type {unknown[]} */ (input[arg] ?? []);
      input[arg] = [...list, value];
    } else if (arg in input) {
      throw new CliUsageError(`--${kebab(arg)} was given twice`);
    } else input[arg] = value;
  };
  /** @param {string} arg @param {string} raw */
  const setText = (arg, raw) => {
    // A text arg is sent as typed: the server knows whether it means JSON.
    const kind = entry.text_args?.includes(arg) ? "string" : kindOf(props[arg]);
    if (kind === "array") {
      // cli.md section 1: a value that is a JSON array is the whole array.
      const list = jsonArray(raw);
      if (list) {
        input[arg] ??= [];
        for (const item of list) set(arg, item);
        return;
      }
    }
    const itemKind = kind === "array" ? kindOf(itemsOf(props[arg])) : kind;
    set(arg, convert(itemKind, raw, arg));
  };

  const rest = m.rest;
  for (let k = 0; k < rest.length; k++) {
    const a = rest[k];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    let name = a.slice(2);
    /** @type {string | undefined} */
    let value;
    const eq = name.indexOf("=");
    if (eq >= 0) {
      value = name.slice(eq + 1);
      name = name.slice(0, eq);
    }
    const arg = name.replaceAll("-", "_");
    // cli.md section 6: `plexus doctor --check` sets `strict`.
    if (entry.name === "doctor.run" && arg === "check" && value === undefined) {
      set("strict", true);
      continue;
    }
    const base = arg.slice(0, -5);
    if (
      !(arg in props) &&
      arg.endsWith("_file") &&
      entry.text_args?.includes(base)
    ) {
      const file = value ?? rest[++k];
      if (file === undefined) throw new CliUsageError(`--${name} needs a path`);
      if (fileArgs.includes(base) || base in input) {
        throw new CliUsageError(`--${kebab(base)} was given twice`);
      }
      input[base] = await readText(file, opts);
      fileArgs.push(base);
      continue;
    }
    if (
      !(arg in props) &&
      arg.startsWith("no_") &&
      kindOf(props[arg.slice(3)]) === "boolean"
    ) {
      if (value !== undefined)
        throw new CliUsageError(`--${name} takes no value`);
      set(arg.slice(3), false);
      continue;
    }
    if (!(arg in props)) throw new CliUsageError(`Unknown flag --${name}`);
    if (kindOf(props[arg]) === "boolean") {
      if (value !== undefined)
        throw new CliUsageError(`--${name} takes no value`);
      set(arg, true);
      continue;
    }
    value ??= rest[++k];
    if (value === undefined) throw new CliUsageError(`--${name} needs a value`);
    if (fileArgs.includes(arg))
      throw new CliUsageError(`--${name} was given twice`);
    setText(arg, value);
  }

  positional.push(...tail);
  const open = entry.positional.filter((p) => !(p in input));
  if (positional.length > open.length) {
    throw new CliUsageError(`Unexpected argument: ${positional[open.length]}`);
  }
  positional.forEach((raw, i) => {
    setText(open[i], raw);
  });
  if (
    globals.data !== undefined &&
    entry.effect === "client" &&
    "data" in props
  ) {
    input.data = globals.data;
  }
  // `auth.signOut` declares `all` although it is a global flag name; for a
  // command that declares it, `--all` is that arg.
  if (globals.all && "all" in props) {
    globals.all = false;
    set("all", true);
  }
  /** @type {Record<string, unknown>} */
  const ordered = {};
  for (const k of entry.positional) if (k in input) ordered[k] = input[k];
  return {
    kind: "command",
    entry,
    input: Object.assign(ordered, input),
    globals,
    fileArgs,
  };
}

/**
 * @param {string} file `-` for stdin.
 * @param {{ cwd: string, readStdin?: () => Promise<string> }} opts
 */
async function readText(file, opts) {
  if (file === "-") return opts.readStdin ? opts.readStdin() : "";
  try {
    return await fs.readFile(path.resolve(opts.cwd, file), "utf8");
  } catch {
    throw new CliUsageError(`Cannot read ${file}`);
  }
}
