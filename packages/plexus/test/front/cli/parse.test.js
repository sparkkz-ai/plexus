// The CLI syntax (cli.md section 1): every command's CLI form parses its
// registry example input back to the same object, and the parsing rules.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { REGISTRY } from "../../../src/core/registry/index.js";
import { configDir, dataDir } from "../../../src/front/cli/folders.js";
import { parseArgv } from "../../../src/front/cli/parse.js";
import { createTempFolders } from "../../helpers/index.js";

const CLI_COMMANDS = REGISTRY.commands.filter((c) =>
  c.transport.includes("cli"),
);

/** @param {string} name */
const flag = (name) => `--${name.replaceAll("_", "-")}`;

/** @param {unknown} v */
function text(v) {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  return JSON.stringify(v);
}

/**
 * Renders an input as CLI words: positional args in place (or as flags when
 * `positionalAsFlags`), booleans as `--x`/`--no-x`, arrays as repeated flags,
 * objects as JSON text, and `text_args` as `--<arg>-file` when `files` is set.
 * @param {(typeof REGISTRY.commands)[number] & { text_args?: string[] }} entry
 * @param {Record<string, unknown>} input
 * @param {{ positionalAsFlags?: boolean, files?: Map<string, string> }} [opts]
 */
function render(entry, input, opts = {}) {
  const words = entry.cli.split(" ");
  const rest = [];
  for (const [k, v] of Object.entries(input)) {
    // `init` and `restore` take the global `--data` as their `data` arg.
    if (k === "data" && entry.effect === "client") {
      rest.push("--data", String(v));
      continue;
    }
    if (entry.positional.includes(k) && !opts.positionalAsFlags) continue;
    if (opts.files && entry.text_args?.includes(k)) {
      const file = `${entry.name}-${k}.txt`;
      opts.files.set(file, String(v));
      rest.push(`${flag(k)}-file`, file);
    } else if (typeof v === "boolean") {
      rest.push(v ? flag(k) : `--no-${flag(k).slice(2)}`);
    } else if (Array.isArray(v)) {
      for (const item of v) rest.push(flag(k), text(item));
    } else {
      rest.push(flag(k), text(v));
    }
  }
  const positional = opts.positionalAsFlags
    ? []
    : entry.positional.filter((k) => k in input).map((k) => text(input[k]));
  return [...words, ...positional, ...rest];
}

test("plan:RG-2-1 every command's CLI form parses its example input to the same object", async (t) => {
  const folders = await createTempFolders(t);
  assert.ok(CLI_COMMANDS.length > 80);
  for (const entry of CLI_COMMANDS) {
    const input = entry.example.input;
    for (const positionalAsFlags of [false, true]) {
      const argv = render(entry, input, { positionalAsFlags });
      const parsed = await parseArgv(argv, { cwd: folders.rootDir });
      assert.equal(parsed.kind, "command", entry.name);
      assert.equal(parsed.entry?.name, entry.name, argv.join(" "));
      assert.deepEqual(parsed.input, input, `${entry.name}: ${argv.join(" ")}`);
    }
    const files = new Map();
    const argv = render(entry, input, { files });
    for (const [file, body] of files) {
      await fs.writeFile(path.join(folders.rootDir, file), body);
    }
    const parsed = await parseArgv(argv, { cwd: folders.rootDir });
    assert.deepEqual(parsed.input, input, `${entry.name} with files`);
  }
});

test("plan:RG-2-2 syntax: words, kebab flags, types, arrays, JSON and --", async () => {
  /** @param {string[]} argv */
  const p = (argv) => parseArgv(argv, { cwd: "." });

  let r = await p(["job", "set-fields", "node22", "--title", "New"]);
  assert.equal(r.entry?.name, "job.setFields");
  assert.deepEqual(r.input, { id: "node22", title: "New" });

  r = await p([
    "job",
    "move",
    "node22",
    "waiting",
    "--waiting-on",
    "CI runner image from example-team",
  ]);
  assert.deepEqual(r.input, {
    id: "node22",
    status: "waiting",
    waiting_on: "CI runner image from example-team",
  });

  r = await p(["job", "list", "--status", "active", "--status", "waiting"]);
  assert.deepEqual(r.input, { status: ["active", "waiting"] });

  // A JSON array value is the whole array; it mixes with repeated flags.
  r = await p(["job", "list", "--status", '["active","waiting"]']);
  assert.deepEqual(r.input, { status: ["active", "waiting"] });
  r = await p(["job", "list", "--status", "done", "--status", '["active"]']);
  assert.deepEqual(r.input, { status: ["done", "active"] });
  const rules = [
    { action: "pr.create", repo: "example-org/app" },
    { action: "comment", repo: "example-org/app" },
  ];
  r = await p([
    "policy",
    "set",
    "github",
    "--auto-when",
    JSON.stringify(rules),
  ]);
  assert.deepEqual(r.input.auto_when, rules);
  r = await p([
    "policy",
    "set",
    "github",
    "--auto-when",
    JSON.stringify(rules[0]),
    "--auto-when",
    JSON.stringify(rules[1]),
  ]);
  assert.deepEqual(r.input.auto_when, rules);
  r = await p(["policy", "set", "github", "--auto-when", "[]"]);
  assert.deepEqual(r.input.auto_when, []);

  r = await p(["mail", "ack", "--upto", "42"]);
  assert.deepEqual(r.input, { upto: 42 });
  await assert.rejects(p(["mail", "ack", "--upto", "4x"]), { code: "usage" });
  await assert.rejects(p(["mail", "ack", "--upto", "4.5"]), {
    code: "usage",
  });

  r = await p(["job", "list", "--archived"]);
  assert.deepEqual(r.input, { archived: true });
  r = await p(["job", "list", "--no-archived"]);
  assert.deepEqual(r.input, { archived: false });

  r = await p([
    "outbox",
    "draft",
    "--target",
    '{"repo":"example-org/app","number":412}',
  ]);
  assert.deepEqual(r.input, {
    target: { repo: "example-org/app", number: 412 },
  });
  await assert.rejects(p(["outbox", "draft", "--target", "{bad"]), {
    code: "usage",
  });

  // config set: the value is JSON, else a string.
  r = await p(["config", "set", "server.port", "7421"]);
  assert.deepEqual(r.input, { key: "server.port", value: 7421 });
  r = await p(["config", "set", "ui.name", "hello world"]);
  assert.deepEqual(r.input, { key: "ui.name", value: "hello world" });

  // Fixed flag, matched longest first.
  r = await p(["compact", "--history", "--paths", "a.log"]);
  assert.equal(r.entry?.name, "storage.compactHistory");
  assert.deepEqual(r.input, { paths: ["a.log"] });
  r = await p(["storage"]);
  assert.equal(r.entry?.name, "storage.report");

  // Global flags anywhere; `--` ends flags.
  r = await p(["job", "--json", "log", "--quiet", "--", "--all"]);
  assert.equal(r.entry?.name, "job.log");
  assert.equal(r.globals.json, true);
  assert.equal(r.globals.quiet, true);
  assert.equal(r.globals.all, false);
  assert.deepEqual(r.input, { id: "--all" });
  await assert.rejects(p(["job", "log", "--", "a", "b"]), { code: "usage" });

  r = await p(["--data", "/tmp/d", "--all", "job", "list"]);
  assert.equal(r.globals.data, "/tmp/d");
  assert.equal(r.globals.all, true);

  // doctor --check sets strict.
  r = await p(["doctor", "--check"]);
  assert.deepEqual(r.input, { strict: true });

  r = await p(["help"]);
  assert.equal(r.kind, "help");
  r = await p(["--version"]);
  assert.equal(r.kind, "version");
  r = await p(["job", "move", "--help"]);
  assert.equal(r.kind, "help");
  assert.equal(r.entry?.name, "job.move");
});

test("plan:RG-2-3 syntax errors are usage", async () => {
  /** @param {string[]} argv */
  const p = (argv) => parseArgv(argv, { cwd: "." });
  await assert.rejects(p(["job", "frobnicate"]), { code: "usage" });
  await assert.rejects(p(["job", "list", "--nope", "x"]), { code: "usage" });
  await assert.rejects(p(["job", "show", "a", "b"]), { code: "usage" });
  await assert.rejects(p(["job", "show", "a", "--id", "b"]), {
    code: "usage",
  });
  await assert.rejects(p(["job", "show", "--id"]), { code: "usage" });
  await assert.rejects(p(["job", "show", "a", "--note", "x", "--note", "y"]), {
    code: "usage",
  });
  await assert.rejects(p(["open", "--print"]), { code: "usage" });
  // `file.open` has no CLI transport.
  await assert.rejects(p(["file", "open", "a.md"]), { code: "usage" });
});

test("plan:RG-2-4 text args read a file or stdin; both forms is usage", async (t) => {
  const folders = await createTempFolders(t);
  await fs.writeFile(path.join(folders.rootDir, "notes.md"), "# Notes\nx\n");
  const opts = {
    cwd: folders.rootDir,
    readStdin: async () => "from stdin",
  };
  let r = await parseArgv(
    ["job", "set-section", "node22", "Where I am", "--text-file", "notes.md"],
    opts,
  );
  assert.deepEqual(r.input, {
    id: "node22",
    section: "Where I am",
    text: "# Notes\nx\n",
  });
  assert.deepEqual(r.fileArgs, ["text"]);
  r = await parseArgv(["job", "log", "node22", "--text-file", "-"], opts);
  assert.deepEqual(r.input, { id: "node22", text: "from stdin" });
  await assert.rejects(
    parseArgv(
      ["job", "log", "node22", "--text", "a", "--text-file", "notes.md"],
      opts,
    ),
    { code: "usage" },
  );
  await assert.rejects(
    parseArgv(["job", "log", "node22", "--text-file", "missing.md"], opts),
    { code: "usage" },
  );
  // The server reads it as an object where the action's content is one.
  await fs.writeFile(path.join(folders.rootDir, "issue.json"), '{"a": 1}\n');
  r = await parseArgv(
    ["outbox", "edit", "9f2c41aa", "--content-file", "issue.json"],
    opts,
  );
  assert.equal(r.input.content, '{"a": 1}\n');
  // Only text args have a -file form.
  await assert.rejects(
    parseArgv(["job", "show", "node22", "--note-file", "notes.md"], opts),
    { code: "usage" },
  );
});

test("issue:396 --content is sent as typed, text that looks like JSON included", async () => {
  const draft = ["outbox", "draft", "--integration", "github"];
  for (const content of ["412", '{"a":1}', '"quoted"', "null", "[1]"]) {
    for (const argv of [
      [...draft, "--content", content],
      ["outbox", "edit", "9f2c41aa", `--content=${content}`],
    ]) {
      const r = await parseArgv(argv, { cwd: "." });
      assert.equal(r.input.content, content, argv.join(" "));
    }
  }
});

test("plan:RG-2-5 folders: config folder and data folder order", async (t) => {
  const folders = await createTempFolders(t);
  const home = folders.rootDir;
  assert.equal(
    configDir({
      env: { PLEXUS_CONFIG_DIR: "/c" },
      platform: "linux",
      homedir: home,
    }),
    "/c",
  );
  assert.equal(
    configDir({ env: {}, platform: "darwin", homedir: home }),
    path.join(home, "Library", "Application Support", "plexus"),
  );
  assert.equal(
    configDir({ env: { APPDATA: "/ad" }, platform: "win32", homedir: home }),
    path.join("/ad", "plexus"),
  );
  assert.equal(
    configDir({
      env: { XDG_CONFIG_HOME: "/x" },
      platform: "linux",
      homedir: home,
    }),
    path.join("/x", "plexus"),
  );
  assert.equal(
    configDir({ env: {}, platform: "linux", homedir: home }),
    path.join(home, ".config", "plexus"),
  );

  const env = { PLEXUS_CONFIG_DIR: folders.configDir };
  const base = { platform: "linux", homedir: home, cwd: home };
  assert.equal(
    await dataDir({ ...base, flag: "d1", env: { ...env, PLEXUS_DATA: "/e" } }),
    path.resolve(home, "d1"),
  );
  assert.equal(
    await dataDir({ ...base, env: { ...env, PLEXUS_DATA: "/e" } }),
    path.resolve(home, "/e"),
  );
  assert.equal(
    await dataDir({ ...base, env }),
    path.join(home, "plexus", "data"),
  );
  await fs.writeFile(
    path.join(folders.configDir, "location.json"),
    JSON.stringify({ data: folders.dataDir }),
  );
  assert.equal(await dataDir({ ...base, env }), folders.dataDir);
});
