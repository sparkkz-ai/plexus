// IG-1a, IG-1b, IG-2: the contract kit on the integration-github package
// (contract-tests.md section 5, P1 to P11, I1 to I11), replaying
// test/fixtures/integration-github/.
import assert from "node:assert/strict";
import path from "node:path";
import { before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runPackage } from "plexus-plugin-testkit";

const PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/integration-github",
);

describe("integration-github contract kit", () => {
  /** @type {any} */
  let run;
  /** @type {any} */
  let plugin;
  before(async () => {
    run = await runPackage(PKG);
    plugin = run.plugins.find(
      (/** @type {any} */ p) => p.id === "integration-github",
    );
  });

  /** @param {string} id @returns {any} */
  const result = (id) =>
    plugin?.results[id] ?? plugin?.interfaceResults[id] ?? null;

  /** @param {string} id @param {string} status */
  const is = (id, status) => {
    assert.ok(run.manifest.ok, JSON.stringify(run.manifest.problems));
    assert.ok(plugin, "the kit ran no integration-github plugin");
    assert.deepEqual(plugin.inputErrors, []);
    assert.equal(result(id)?.status, status, `${id}: ${result(id)?.detail}`);
  };

  for (const id of [
    "P1",
    "P2",
    "P3",
    "P4",
    "P5",
    "P7",
    "P8",
    "P9",
    "P10",
    "P11",
    "I1",
    "I2",
    "I3",
    "I4",
    "I5",
    "I6",
    "I7",
    "I8",
    "I9",
    "I10",
    "I11",
  ]) {
    test(`kit:${id}`, () => is(id, "pass"));
  }

  // IG-2 declares every capability group, so no method can be absent.
  test("kit:P6", () => is("P6", "skip"));

  test("IG-1a every call keeps to the fixtures and the schemas (A1 to A5)", () => {
    for (const id of ["A1", "A2", "A3", "A4", "A5"]) is(id, "pass");
  });

  test("IG-1a init gives unauthorized for a 401 and ok when offline (I11)", () => {
    is("I11", "pass");
  });
});
