// IS-1: the contract kit on the integration-slack skeleton (contract-tests.md
// section 5: P1 to P11, I1, I3, I4, I6, I7), replaying
// test/fixtures/integration-slack/.
import assert from "node:assert/strict";
import path from "node:path";
import { before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runPackage } from "plexus-plugin-testkit";

const PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/integration-slack",
);

describe("integration-slack contract kit", () => {
  /** @type {any} */
  let run;
  /** @type {any} */
  let plugin;
  before(async () => {
    run = await runPackage(PKG);
    plugin = run.plugins.find(
      (/** @type {any} */ p) => p.id === "integration-slack",
    );
  });

  /** @param {string} id @returns {any} */
  const result = (id) =>
    plugin?.results[id] ?? plugin?.interfaceResults[id] ?? null;

  /** @param {string} id @param {string} status @param {string} [detail] */
  const is = (id, status, detail) => {
    assert.ok(run.manifest.ok, JSON.stringify(run.manifest.problems));
    assert.ok(plugin, "the kit ran no integration-slack plugin");
    assert.deepEqual(plugin.inputErrors, []);
    assert.equal(result(id)?.status, status, `${id}: ${result(id)?.detail}`);
    if (detail !== undefined) assert.equal(result(id)?.detail, detail);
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
    "I3",
    "I4",
    "I6",
    "I7",
  ]) {
    test(`kit:${id}`, () => is(id, "pass"));
  }

  // All three groups are declared, so P6 has nothing to call.
  test("kit:P6", () =>
    is("P6", "skip", "the plugin declares no capability group absent"));

  test("plan:IS-1-1 every call keeps to the fixtures and the schemas (A1 to A5)", () => {
    for (const id of ["A1", "A2", "A3", "A4", "A5"]) is(id, "pass");
  });

  test("plan:IS-1-2 validate and preview make only GET requests and keep the target (I8, I9)", () => {
    is("I8", "pass");
    is("I9", "pass");
  });

  test("plan:IS-1-3 the skeleton's untested cases skip and never pass", () => {
    is("I2", "skip", "no refs.get scenario");
    is("I5", "skip", "no scenario call reached a 429 fixture");
    is("I10", "skip", "no actions.send scenario with request");
    is("I11", "skip", "no fixture with status 401");
  });
});
