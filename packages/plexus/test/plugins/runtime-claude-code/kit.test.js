// RC-1: the contract kit on the runtime-claude-code package (contract-tests.md
// section 5, P1 to P11, R1 to R6). The plugin runs with a fixture home folder,
// never the real one.
import assert from "node:assert/strict";
import path from "node:path";
import { before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runPackage } from "plexus-plugin-testkit";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "../../../plugins/runtime-claude-code");
const HOME = path.join(HERE, "home");

describe("runtime-claude-code contract kit", () => {
  /** @type {any} */
  let run;
  /** @type {any} */
  let plugin;
  before(async () => {
    run = await runPackage(PKG, {
      env: { ...process.env, HOME, USERPROFILE: HOME },
    });
    plugin = run.plugins.find(
      (/** @type {any} */ p) => p.id === "runtime-claude-code",
    );
  });

  /** @param {string} id @returns {any} */
  const result = (id) =>
    plugin?.results[id] ?? plugin?.interfaceResults[id] ?? null;

  /** @param {string} id */
  const ready = (id) => {
    assert.ok(run.manifest.ok, JSON.stringify(run.manifest.problems));
    assert.ok(plugin, "the kit ran no runtime-claude-code plugin");
    assert.deepEqual(plugin.inputErrors, []);
    return result(id);
  };

  for (const id of [
    "P1",
    "P2",
    "P3",
    "P4",
    "P5",
    "P6",
    "P7",
    "P8",
    "P9",
    "P10",
    "P11",
    "R1",
    "R2",
    "R3",
    "R4",
    "R5",
    "R6",
  ]) {
    test(`kit:${id}`, () => {
      const r = ready(id);
      // A runtime has no capability group to declare absent (P6) and makes
      // no request a delayed fixture could hold (P7); the kit skips them.
      const expected = ["P6", "P7"].includes(id) ? "skip" : "pass";
      assert.equal(r?.status, expected, `${id}: ${r?.detail}`);
    });
  }

  test("RC-1 every call keeps to the schemas and the process rules (A1 to A5)", () => {
    for (const id of ["A1", "A2", "A3", "A4", "A5"]) {
      const r = ready(id);
      assert.equal(r?.status, "pass", `${id}: ${r?.detail}`);
    }
  });

  test("RC-1 installSkills is RC-2: R7 and R8 never pass", () => {
    for (const id of ["R7", "R8"]) {
      assert.notEqual(ready(id)?.status, "pass", id);
    }
  });
});
