import assert from "node:assert/strict";
import test from "node:test";
import { runFixture } from "./helpers.js";
import { allFailures, interfaceTests } from "./interfaces.js";

interfaceTests(
  "good-host",
  Array.from({ length: 12 }, (_, i) => `H${i + 1}`),
);

test("plan:CW-1-14 kit:H2 takes the last command given the spawn's env as the launch, so a host may run commands after it", async () => {
  const run = await runFixture("good-host-late");
  const plugin = run.plugins[0];
  assert.equal(plugin.interfaceResults?.H2?.status, "pass");
  assert.deepEqual(allFailures(plugin), []);
});

test("iter:HOST-OPEN-1 a host with only spawn and list passes every check", async () => {
  const run = await runFixture("good-host-minimal");
  const plugin = run.plugins[0];
  assert.deepEqual(plugin.inputErrors, []);
  assert.deepEqual(allFailures(plugin), []);
  for (const id of ["H1", "H2", "H5", "H9", "H12"]) {
    assert.equal(plugin.interfaceResults?.[id]?.status, "pass", id);
  }
});
