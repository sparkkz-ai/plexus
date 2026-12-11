// The contract kit on integration-confluence (contract-tests.md section 5),
// replaying test/fixtures/integration-confluence/.
import assert from "node:assert/strict";
import path from "node:path";
import { before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runPackage } from "plexus-plugin-testkit";

const PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/integration-confluence",
);

describe("integration-confluence contract kit", () => {
  /** @type {any} */
  let run;
  /** @type {any} */
  let plugin;
  before(async () => {
    run = await runPackage(PKG);
    plugin = run.plugins.find(
      (/** @type {any} */ p) => p.id === "integration-confluence",
    );
  });

  /** @param {string} id @returns {any} */
  const result = (id) =>
    plugin?.results[id] ?? plugin?.interfaceResults[id] ?? null;

  /** @param {string} id @param {string} status @param {string} [detail] */
  const is = (id, status, detail) => {
    assert.ok(run.manifest.ok, JSON.stringify(run.manifest.problems));
    assert.ok(plugin, "the kit ran no integration-confluence plugin");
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
    "P6",
    "P8",
    "P9",
    "P10",
    "P11",
    "A1",
    "A2",
    "A3",
    "A4",
    "A5",
    "I6",
    "I7",
    "I8",
    "I9",
    "I11",
  ]) {
    test(`kit:${id}`, () => is(id, "pass"));
  }

  test("kit:I1 to I4 skip: the plugin declares no refs and no poll", () => {
    is("I1", "skip", "refs capability is false");
    is("I3", "skip", "poll capability is false");
  });

  // The page body is sent as ADF converted from the Markdown content, so no
  // request holds the content unchanged; behaviour:CONF-SEND-01 and 02 check
  // the requests instead.
  test("kit:I10 skips: there is no actions.send scenario", () => {
    is("I10", "skip", "no actions.send scenario with request");
  });
});
