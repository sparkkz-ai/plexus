// Unit tests for the schema-driven plugin settings form's rules
// (ux/settings.md section 1.2), against the real schemas of host-orca,
// runtime-claude-code and integration-github.

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  buildFields,
  classify,
  fieldErrors,
  parseEntry,
  prune,
  saveCalls,
  secretRows,
  settingsOf,
} from "../../../src/dashboard/shell/assets/schema-form-data.js";

/** @param {string} plugin */
const schemaOf = (plugin) =>
  JSON.parse(
    fs.readFileSync(
      new URL(`../../../plugins/${plugin}/config.schema.json`, import.meta.url),
      "utf8",
    ),
  );

test("ui:schemaForm classifies the first-party schemas", () => {
  const orca = buildFields(schemaOf("host-orca"), {});
  assert.deepEqual(
    orca.map((f) => [f.key, f.kind]),
    [
      ["orca_bin", "string"],
      ["worktree_root", "string"],
      ["agents", "map"],
    ],
  );
  assert.equal(
    orca[1].help,
    "Absolute; worktrees Orca creates for Plexus must be under it",
  );
  assert.equal(orca[2].item, "string");
  assert.deepEqual(orca[2].default, { "claude-code": "claude" });

  const claude = buildFields(schemaOf("runtime-claude-code"), {});
  assert.deepEqual(
    claude.map((f) => [f.key, f.kind]),
    [
      ["claude_bin", "string"],
      ["models", "object"],
    ],
  );
  assert.deepEqual(
    claude[1].children?.map((f) => f.key),
    ["cheap", "default", "deep", "orchestrator"],
  );

  const github = buildFields(schemaOf("integration-github"), {});
  const repos = github.find((f) => f.key === "repos");
  assert.equal(repos?.kind, "list");
  assert.equal(repos?.item, "string");
  // `me` and `accounts` are alternatives (oneOf), so neither field is required.
  assert.equal(github.find((f) => f.key === "me")?.required, false);
  assert.equal(github.find((f) => f.key === "accounts")?.kind, "yaml");
  assert.equal(
    github.find((f) => f.key === "allow_default_branch_push")?.kind,
    "boolean",
  );
});

test("ui:schemaForm falls back to YAML for what it cannot draw", () => {
  assert.equal(classify({ type: "array", items: { type: "object" } }), "yaml");
  assert.equal(
    classify({ oneOf: [{ type: "string" }, { type: "number" }] }),
    "yaml",
  );
  assert.equal(classify({ type: "object" }), "yaml");
  assert.equal(classify({ type: "string", enum: ["a", "b"] }), "enum");
  assert.equal(classify({ type: ["string", "null"] }), "string");
  assert.equal(classify({ $ref: "#/$defs/x" }), "yaml");
  /** @type {Record<string, any>} */
  let leaf = { type: "string" };
  for (let n = 0; n < 6; n++) {
    leaf = { type: "object", properties: { next: leaf } };
  }
  const deep = leaf;
  const walk = (/** @type {any[]} */ fields) =>
    fields.flatMap((f) => [f.kind, ...walk(f.children ?? [])]);
  assert.ok(walk(buildFields(deep, {})).includes("yaml"));
  // An object holding a key its open schema does not name is YAML, so a save keeps it.
  const open = {
    type: "object",
    properties: {
      o: {
        type: "object",
        additionalProperties: true,
        properties: { a: { type: "string" } },
      },
    },
  };
  assert.equal(buildFields(open, { o: { a: "x" } })[0].kind, "object");
  assert.equal(buildFields(open, { o: { a: "x", z: 1 } })[0].kind, "yaml");
});

test("ui:schemaForm settingsOf rebuilds a plugin's set values and layers from config.show", () => {
  const shown = {
    "plugins.runtime-claude-code.claude_bin": {
      value: "/x/claude",
      layer: "local",
    },
    "plugins.runtime-claude-code.models.orchestrator": {
      value: "haiku",
      layer: "user",
    },
    "plugins.integration-github.me": { value: "me", layer: "user" },
  };
  const { values, layers } = settingsOf(shown, "runtime-claude-code");
  assert.deepEqual(values, {
    claude_bin: "/x/claude",
    models: { orchestrator: "haiku" },
  });
  const fields = buildFields(schemaOf("runtime-claude-code"), values, layers);
  assert.equal(fields[0].layer, "local");
  assert.equal(fields[1].layer, null);
});

test("ui:schemaForm parseEntry reads text as the schema's type and checks it", () => {
  assert.deepEqual(parseEntry({}, "string", ""), {
    ok: true,
    value: undefined,
  });
  assert.deepEqual(parseEntry({ minimum: 1 }, "integer", "3"), {
    ok: true,
    value: 3,
  });
  assert.equal(parseEntry({ minimum: 1 }, "integer", "0").ok, false);
  assert.equal(parseEntry({}, "integer", "1.5").ok, false);
  assert.equal(parseEntry({}, "number", "abc").ok, false);
  assert.deepEqual(parseEntry({}, "boolean", "false"), {
    ok: true,
    value: false,
  });
  assert.equal(parseEntry({ enum: ["a", 2] }, "enum", "x").ok, false);
  assert.deepEqual(parseEntry({ enum: ["a", 2] }, "enum", "2"), {
    ok: true,
    value: 2,
  });
  const repo = schemaOf("integration-github").properties.repos.items;
  assert.equal(parseEntry(repo, "string", "example-org/app").ok, true);
  assert.equal(parseEntry(repo, "string", "no slash").ok, false);
});

test("ui:schemaForm saveCalls gives one config.set per changed top-level property, null to remove", () => {
  assert.deepEqual(
    saveCalls(
      "host-orca",
      { orca_bin: "orca", agents: { "claude-code": "claude" } },
      { orca_bin: "/opt/orca", agents: { "claude-code": "claude" } },
    ),
    [{ key: "plugins.host-orca.orca_bin", value: "/opt/orca" }],
  );
  assert.deepEqual(
    saveCalls(
      "runtime-claude-code",
      { models: { cheap: "haiku" }, claude_bin: "claude" },
      { models: { cheap: undefined }, claude_bin: "claude" },
    ),
    [{ key: "plugins.runtime-claude-code.models", value: null }],
  );
  assert.deepEqual(
    saveCalls("integration-github", { repos: ["a/b"] }, { repos: [] }),
    [{ key: "plugins.integration-github.repos", value: [] }],
  );
  assert.deepEqual(saveCalls("x", {}, { a: { b: undefined } }), []);
  assert.equal(prune({ a: {}, b: undefined }), undefined);
});

test("ui:schemaForm fieldErrors puts the server's refusal next to the field", () => {
  const errors = fieldErrors("host-orca", {
    message: "plugins.host-orca.agents.claude-code must be string",
    details: {
      errors: [
        {
          key: "plugins.host-orca.agents.claude-code",
          message: "must be string",
        },
        { key: "plugins.other.x", message: "elsewhere" },
      ],
    },
  });
  assert.deepEqual([...errors], [["agents.claude-code", "must be string"]]);
  assert.deepEqual(
    [...fieldErrors("host-orca", { message: "Not allowed" })],
    [["", "Not allowed"]],
  );
});

test("ui:schemaForm secretRows marks each declared secret set or missing", () => {
  assert.deepEqual(
    secretRows(
      [
        { name: "github_token", required: true },
        { name: "other", required: false },
        { name: "github_token_work", required: false, label: "work" },
      ],
      [{ name: "github_token", present: true }],
    ),
    [
      { name: "github_token", required: true, present: true },
      { name: "other", required: false, present: false },
      {
        name: "github_token_work",
        label: "work",
        required: false,
        present: false,
      },
    ],
  );
});

test("ui:schemaForm carries the first schema example of an integration-github accounts field", () => {
  const accounts = buildFields(schemaOf("integration-github"), {}).find(
    (f) => f.key === "accounts",
  );
  assert.ok(accounts);
  assert.equal(accounts.kind, "yaml");
  assert.equal(accounts.default, undefined);
  assert.deepEqual(
    /** @type {any[]} */ (accounts.example).map(
      (a) => a.token ?? a.token_secret,
    ),
    ["gh", "personal"],
  );
  assert.match(accounts.help, /token: gh/);
});
