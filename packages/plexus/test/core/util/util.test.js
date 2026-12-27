import assert from "node:assert/strict";
import test from "node:test";
import { retryBusy } from "../../../src/core/util/index.js";

/** Fails `times` times with `code`. @param {number} times @param {string} code */
function failing(times, code) {
  let calls = 0;
  return {
    calls: () => calls,
    fn: async () => {
      calls += 1;
      if (calls <= times) throw Object.assign(new Error(code), { code });
      return "done";
    },
  };
}

test("util:retryBusy tries a held file six times, waiting longer each time", async () => {
  /** @type {number[]} */
  const waits = [];
  const sleep = async (/** @type {number} */ ms) => waits.push(ms);

  const held = failing(5, "EBUSY");
  assert.equal(await retryBusy(held.fn, sleep), "done");
  assert.deepEqual(waits, [25, 50, 100, 200, 400]);

  const stuck = failing(9, "EPERM");
  await assert.rejects(retryBusy(stuck.fn, sleep), { code: "EPERM" });
  assert.equal(stuck.calls(), 6);

  const missing = failing(1, "ENOENT");
  await assert.rejects(retryBusy(missing.fn, sleep), { code: "ENOENT" });
  assert.equal(missing.calls(), 1);
});
