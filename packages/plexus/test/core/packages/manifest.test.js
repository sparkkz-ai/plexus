// Manifest rules M1 to M12 (plugin README 2.5; contract-tests.md group M),
// run through `package.inspect` with the contract kit's fixture manifests.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { validateManifest } from "../../../src/core/packages/index.js";
import {
  KIT_MANIFESTS,
  rejection,
  setup,
  writeFiles,
  writePackage,
} from "./helpers.js";

/** @param {string} name */
const fixture = (name) => path.join(KIT_MANIFESTS, name);

/**
 * The rule ids named by an error's `details.errors` messages.
 * @param {any} err
 * @returns {string[]}
 */
function rules(err) {
  return (err.details?.errors ?? []).map(
    (/** @type {{message: string}} */ e) => e.message.split(" ")[0],
  );
}

/**
 * Passing fixture inspects; failing fixture fails with `code` naming rule Mn.
 * @param {import("node:test").TestContext} t
 * @param {number} n
 * @param {"invalid" | "conflict"} code
 */
async function passAndFail(t, n, code) {
  const { commands } = await setup(t);
  const plan = await commands["package.inspect"]({
    source: fixture(`m${n}-pass`),
  });
  assert.equal(plan.id, `m${n}-pass`);
  assert.match(plan.plan_sha256, /^[0-9a-f]{64}$/);
  const err = await rejection(
    commands["package.inspect"]({ source: fixture(`m${n}-fail`) }),
  );
  assert.equal(err.code, code, err.message);
  assert.ok(rules(err).includes(`M${n}`), JSON.stringify(err.details));
  for (const e of err.details.errors) {
    assert.equal(typeof e.path, "string");
    assert.equal(typeof e.message, "string");
  }
  return err;
}

test("kit:M1", async (t) => {
  const err = await passAndFail(t, 1, "invalid");
  const m1 = err.details.errors.find((/** @type {any} */ e) =>
    e.message.startsWith("M1"),
  );
  assert.equal(m1.path, "/colour");

  const { commands, rootDir } = await setup(t);
  const bad = path.join(rootDir, "bad-yaml");
  await writeFiles(bad, { "plexus-extension.yaml": "id: [unclosed\n" });
  const yamlErr = await rejection(commands["package.inspect"]({ source: bad }));
  assert.equal(yamlErr.code, "invalid");
  assert.ok(rules(yamlErr).includes("M1"));

  const identity = path.join(rootDir, "identity");
  await writeFiles(identity, {
    "plexus-extension.yaml":
      "id: identity\nversion: 1.0.0\nplugins:\n  - id: integration-x\n    interface: integration\n    entry: {node: p.js}\n    env_passthrough: [ORCA_AGENT_SESSION_ID]\n",
    "p.js": "",
  });
  const [prefixed] = (await validateManifest(identity)).problems;
  assert.equal(prefixed.rule, "M1");
  assert.equal(prefixed.field, "/plugins/0/env_passthrough/0");

  const missing = path.join(rootDir, "no-manifest");
  await writeFiles(missing, { "README.md": "x\n" });
  const missingErr = await rejection(
    commands["package.inspect"]({ source: missing }),
  );
  assert.equal(missingErr.code, "invalid");
});

test("kit:M3", async (t) => {
  await passAndFail(t, 3, "invalid");
});

test("kit:M4", async (t) => {
  await passAndFail(t, 4, "invalid");
});

test("kit:M5", async (t) => {
  await passAndFail(t, 5, "conflict");

  const { commands, rootDir } = await setup(t);
  const other = path.join(rootDir, "other");
  await writePackage(other, { id: "other-pack", plugin: "integration-five-b" });
  const plan = await commands["package.inspect"]({ source: other });
  await commands["package.add"]({
    source: other,
    confirm: plan.plan_sha256,
  });
  const err = await rejection(
    commands["package.inspect"]({ source: fixture("m5-pass") }),
  );
  assert.equal(err.code, "conflict");
  assert.ok(rules(err).includes("M5"));
});

test("kit:M6", async (t) => {
  await passAndFail(t, 6, "invalid");
});

test("kit:M7", async (t) => {
  await passAndFail(t, 7, "invalid");
  const { rootDir } = await setup(t);
  const dir = path.join(rootDir, "bad-role");
  await writeFiles(dir, {
    "plexus-extension.yaml":
      "id: bad-role\nversion: 1.0.0\nfragments:\n  - {file: note.md, roles: [chef]}\n",
    "note.md": "x\n",
  });
  assert.equal((await validateManifest(dir)).problems[0].rule, "M7");
});

test("kit:M8", async (t) => {
  await passAndFail(t, 8, "invalid");
  const { commands, rootDir } = await setup(t);
  const dir = path.join(rootDir, "schema-not-json-schema");
  await writeFiles(dir, {
    "plexus-extension.yaml": `id: bad-schema\nversion: 1.0.0\nconfig_schema: c.json\n`,
    "c.json": '{"type": 12}',
  });
  const err = await rejection(commands["package.inspect"]({ source: dir }));
  assert.ok(rules(err).includes("M8"));
});

test("kit:M9", async (t) => {
  await passAndFail(t, 9, "invalid");
});

test("kit:M10", async (t) => {
  const { commands, rootDir } = await setup(t);
  const unknown = path.join(rootDir, "unknown-command");
  await writeFiles(unknown, {
    "plexus-extension.yaml":
      "id: unknown-command\nversion: 1.0.0\ndashboard:\n  - {type: action, kind: job, label: Nope, command: job.nope}\n",
  });
  assert.equal((await validateManifest(unknown)).problems[0].rule, "M10");
  const pass = await commands["package.inspect"]({
    source: fixture("m10-pass"),
  });
  assert.equal(pass.id, "m10-pass");
  // M10 disables only the contribution: the package still inspects.
  const plan = await commands["package.inspect"]({
    source: fixture("m10-fail"),
  });
  assert.equal(plan.id, "m10-fail");
  const res = await validateManifest(fixture("m10-fail"));
  assert.equal(res.ok, true);
  const [problem] = res.problems.filter((p) => p.rule === "M10");
  assert.equal(problem.field, "/dashboard/0");
  assert.equal(problem.disabled, true);
  assert.deepEqual((await validateManifest(fixture("m10-pass"))).problems, []);
});

test("kit:M11", async (t) => {
  await passAndFail(t, 11, "invalid");
  const res = await validateManifest(fixture("m11-fail"), {
    core: true,
  });
  assert.deepEqual(res.problems, []);
});

test("kit:M12", async (t) => {
  await passAndFail(t, 12, "invalid");
  const { commands, rootDir } = await setup(t);
  const dir = path.join(rootDir, "bad-job-type");
  await fs.mkdir(dir);
  await writeFiles(dir, {
    "plexus-extension.yaml": `id: bad-job-type\nversion: 1.0.0\njob_types:\n  - job-types/bug.yaml\n`,
    "job-types/bug.yaml": "name: bug\n",
  });
  const err = await rejection(commands["package.inspect"]({ source: dir }));
  assert.ok(rules(err).includes("M12"));
});
