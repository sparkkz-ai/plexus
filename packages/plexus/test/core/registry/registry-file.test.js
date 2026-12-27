// Checks registry.json, the only description of the commands: its shape, its
// internal references and its examples.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { compileCustomSchema } from "../../../src/core/schemas/index.js";
import { AGENT_ONLY } from "./harness.js";

/** @param {string} name */
const read = (name) =>
  JSON.parse(
    fs.readFileSync(
      new URL(`../../../src/core/registry/${name}`, import.meta.url),
      "utf8",
    ),
  );
const registry = read("registry.json");
/** @type {any[]} */
const commands = registry.commands;

/** @param {any[]} list */
const duplicates = (list) => list.filter((x, i) => list.indexOf(x) !== i);

test("api:R1 the registry matches registry.schema.json", () => {
  const res = compileCustomSchema(read("registry.schema.json"))(registry);
  assert.deepEqual(res.errors, []);
});

test("api:R1 names, CLI forms and MCP tool names are unique", () => {
  assert.deepEqual(duplicates(commands.map((c) => c.name)), []);
  assert.deepEqual(duplicates(commands.map((c) => c.cli)), []);
  const tools = commands
    .filter((c) => c.transport.includes("mcp"))
    .map((c) => `plexus_${c.name.replace(/\./g, "_")}`);
  assert.deepEqual(duplicates(tools), []);
  assert.deepEqual(
    tools.filter((t) => t.length > 64),
    [],
  );
});

test("api:R1 every entry refers only to things that exist", () => {
  const problems = [];
  for (const c of commands) {
    const args = c.args.properties;
    const has = (/** @type {string} */ a) => Object.hasOwn(args, a);
    if (!registry.groups.includes(c.group)) problems.push(`${c.name}: group`);
    for (const e of c.errors) {
      if (!registry.errors[e.code]) problems.push(`${c.name}: ${e.code}`);
    }
    for (const a of [
      ...c.positional,
      ...(c.args.required ?? []),
      ...(c.text_args ?? []),
    ]) {
      if (!has(a)) problems.push(`${c.name}: ${a} is not an argument`);
    }
    if (c.args.additionalProperties !== false) {
      problems.push(`${c.name}: args must refuse unknown properties`);
    }
    if (
      c.paginated &&
      !(has("limit") && has("cursor") && c.result.properties?.next_cursor)
    ) {
      problems.push(`${c.name}: paginated shape`);
    }
    // Their callers differ from what their effect gives.
    const exception = AGENT_ONLY;
    if (
      !exception.includes(c.name) &&
      JSON.stringify(c.callers) !== JSON.stringify(registry.effects[c.effect])
    ) {
      problems.push(`${c.name}: callers differ from effect ${c.effect}`);
    }
    if (c.effect === "client" && c.transport.join() !== "cli") {
      problems.push(`${c.name}: a client command is CLI only`);
    }
  }
  const refs = new Set(
    [...JSON.stringify(registry).matchAll(/#\/\$defs\/([A-Za-z0-9]+)/g)].map(
      (m) => m[1],
    ),
  );
  assert.deepEqual([...refs].sort(), Object.keys(registry.$defs).sort());
  assert.deepEqual(problems, []);
});

test("api:R1 every example matches the command's own schemas", () => {
  const problems = [];
  /** @param {any} schema @param {any} value @param {string} label */
  const check = (schema, value, label) => {
    const res = compileCustomSchema({ ...schema, $defs: registry.$defs })(
      value,
    );
    for (const e of res.errors)
      problems.push(`${label}${e.path}: ${e.message}`);
  };
  for (const { name, args, result, example } of commands) {
    if (typeof example?.input === "object") {
      check(args, example.input, `${name} input `);
    }
    // An output holding "(" text is a description, not an example.
    if (
      example?.output &&
      typeof example.output === "object" &&
      !JSON.stringify(example.output).includes('"(')
    ) {
      check(result, example.output, `${name} output `);
    }
  }
  assert.deepEqual(problems, []);
});
