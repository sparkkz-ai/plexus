// HO-1a: the contract kit on the host-orca package (contract-tests.md
// section 5, P1 to P11, H1 to H4, H9, H10), replaying
// test/fixtures/host-orca/exec.json.
import assert from "node:assert/strict";
import path from "node:path";
import { before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { runPackage } from "plexus-plugin-testkit";

const PKG = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../plugins/host-orca",
);

describe("host-orca contract kit", () => {
  /** @type {any} */
  let run;
  /** @type {any} */
  let plugin;
  before(async () => {
    run = await runPackage(PKG);
    plugin = run.plugins.find((/** @type {any} */ p) => p.id === "host-orca");
  });

  /** @param {string} id @returns {any} */
  const result = (id) =>
    plugin?.results[id] ?? plugin?.interfaceResults[id] ?? null;

  /** @param {string} id @param {string} status @param {RegExp} [detail] */
  const is = (id, status, detail) => {
    assert.ok(run.manifest.ok, JSON.stringify(run.manifest.problems));
    assert.ok(plugin, "the kit ran no host-orca plugin");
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
    "H4",
    "H9",
    "H10",
  ]) {
    test(`kit:${id}`, () => is(id, "pass"));
  }

  test("plan:HO-1a-1 every call keeps to the fixtures and the schemas (A1 to A5)", () => {
    for (const id of ["A1", "A2", "A3", "A4", "A5"]) is(id, "pass");
  });

  // A host has no absent capability group, and only HTTP fixtures can carry
  // delay_ms, so the kit has no input for these; they skip and never pass.
  test("kit:P6 skips: no capability group is absent", () =>
    is("P6", "skip", /no capability group absent/));
  test("kit:P7 skips: no delayed fixture", () =>
    is("P7", "skip", /delay_ms 10000/));

  // send, release and takeover are HO-1b; until then they are unsupported.
  test("plan:HO-1a-2 send and release are not built yet (H5, H6 fail; H7, H8, H11 skip)", () => {
    is("H5", "fail", /unsupported/);
    is("H6", "fail", /unsupported/);
    is("H7", "skip", /no release scenario/);
    is("H8", "skip", /no release scenario/);
    is("H11", "skip", /takeover_of/);
  });
});
