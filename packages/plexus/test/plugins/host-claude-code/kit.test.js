// HC-1a, HC-1b: the contract kit on the host-claude-code package
// (contract-tests.md section 5, P1 to P11, H1 to H11), replaying
// test/fixtures/host-claude-code/ with the records in
// test/home/.claude/sessions/: the plugin always reads ~/.claude (host.md 7,
// SCR-036), so the kit runs it with that test folder as its home.
import assert from "node:assert/strict";
import path from "node:path";
import { before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runPackage } from "plexus-plugin-testkit";

const PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/host-claude-code",
);

describe("host-claude-code contract kit", () => {
  /** @type {any} */
  let run;
  /** @type {any} */
  let plugin;
  before(async () => {
    const home = path.join(PKG, "test", "home");
    run = await runPackage(PKG, {
      env: { ...process.env, HOME: home, USERPROFILE: home },
    });
    plugin = run.plugins.find(
      (/** @type {any} */ p) => p.id === "host-claude-code",
    );
  });

  /** @param {string} id @returns {any} */
  const result = (id) =>
    plugin?.results[id] ?? plugin?.interfaceResults[id] ?? null;

  /** @param {string} id @param {string} status @param {RegExp} [detail] */
  const is = (id, status, detail) => {
    assert.ok(run.manifest.ok, JSON.stringify(run.manifest.problems));
    assert.ok(plugin, "the kit ran no host-claude-code plugin");
    assert.deepEqual(plugin.inputErrors, []);
    assert.equal(result(id)?.status, status, `${id}: ${result(id)?.detail}`);
    if (detail) assert.match(String(result(id)?.detail), detail);
  };

  for (const id of [
    "P1",
    "P2",
    "P3",
    "P4",
    "P5",
    "P8",
    "P9",
    "P10",
    "P11",
    "H1",
    "H2",
    "H3",
    "H5",
    "H6",
    "H7",
    "H8",
    "H9",
    "H10",
    "H11",
  ]) {
    test(`kit:${id}`, () => is(id, "pass"));
  }

  test("HC-1a every call keeps to the fixtures and the schemas (A1 to A5)", () => {
    for (const id of ["A1", "A2", "A3", "A4", "A5"]) is(id, "pass");
  });

  // An argv host has no absent capability group, no HTTP and no folder_files,
  // so the kit has no input for these; they skip and never pass.
  test("kit:P6 skips: no capability group is absent", () =>
    is("P6", "skip", /no capability group absent/));
  test("kit:P7 skips: no delayed fixture", () =>
    is("P7", "skip", /delay_ms 10000/));
  test("kit:H4 skips: runtime_launch is argv", () =>
    is("H4", "skip", /runtime_launch is not agent/));
});
