import assert from "node:assert/strict";
import test from "node:test";
import { failures, P_IDS, runFixture } from "./helpers.js";

for (const id of P_IDS) {
  test(`kit:${id}`, async (t) => {
    await t.test("passes against the plugin built with serve", async () => {
      const run = await runFixture("good");
      assert.equal(run.plugins.length, 1);
      const result = run.plugins[0].results[id];
      assert.equal(result.status, "pass", result.detail);
    });
    await t.test(
      "fails against its broken plugin, and only there",
      async () => {
        const run = await runFixture(`broken/${id.toLowerCase()}`);
        const { results } = run.plugins[0];
        assert.equal(results[id].status, "fail", results[id].detail);
        assert.deepEqual(
          failures(results).filter((f) => !f.startsWith(`${id}:`)),
          [],
        );
      },
    );
  });
}
