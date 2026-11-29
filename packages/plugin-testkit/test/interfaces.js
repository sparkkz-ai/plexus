import assert from "node:assert/strict";
import test from "node:test";
import { failures, runFixture } from "./helpers.js";

/**
 * Every failed check of a plugin run, P, A and interface tests alike.
 * @param {any} plugin
 */
export function allFailures(plugin) {
  return [
    ...failures(plugin.results),
    ...failures(plugin.interfaceResults ?? {}),
  ];
}

/**
 * Declares `kit:<id>` for each interface test id: it passes against the good
 * plugin of the interface and fails against its broken plugin, and only there.
 * @param {string} good fixture folder of the good plugin
 * @param {string[]} ids
 */
export function interfaceTests(good, ids) {
  test(`plan:PS-3b ${good} passes every check`, async () => {
    const run = await runFixture(good);
    assert.equal(run.plugins.length, 1);
    assert.deepEqual(allFailures(run.plugins[0]), []);
  });
  for (const id of ids) {
    test(`kit:${id}`, async (t) => {
      await t.test("passes against the plugin built with serve", async () => {
        const run = await runFixture(good);
        const result = run.plugins[0].interfaceResults?.[id];
        assert.equal(result?.status, "pass", result?.detail);
      });
      await t.test(
        "fails against its broken plugin, and only there",
        async () => {
          const run = await runFixture(`broken/${id.toLowerCase()}`);
          const plugin = run.plugins[0];
          const result = plugin.interfaceResults?.[id];
          assert.equal(result?.status, "fail", result?.detail);
          assert.deepEqual(
            allFailures(plugin).filter((f) => !f.startsWith(`${id}:`)),
            [],
          );
        },
      );
    });
  }
}
