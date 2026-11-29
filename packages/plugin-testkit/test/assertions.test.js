import assert from "node:assert/strict";
import test from "node:test";
import { A_IDS, failures, runFixture } from "./helpers.js";

/** @type {Record<string, string[]>} */
const BROKEN = {
  A1: ["broken/a1"],
  A2: ["broken/a2"],
  A3: ["broken/a3"],
  A4: ["broken/a4"],
  A5: ["broken/a5-read", "broken/a5-write"],
};

for (const id of A_IDS) {
  test(`kit:${id}`, async (t) => {
    await t.test("passes against the plugin built with serve", async () => {
      const run = await runFixture("good");
      const result = run.plugins[0].results[id];
      assert.equal(result.status, "pass", result.detail);
    });
    for (const rel of BROKEN[id]) {
      await t.test(`fails against ${rel}, and only there`, async () => {
        const run = await runFixture(rel);
        const { results } = run.plugins[0];
        assert.equal(results[id].status, "fail", results[id].detail);
        assert.deepEqual(
          failures(results).filter((f) => !f.startsWith(`${id}:`)),
          [],
        );
      });
    }
  });
}
