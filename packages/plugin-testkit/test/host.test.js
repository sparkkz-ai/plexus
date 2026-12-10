import assert from "node:assert/strict";
import test from "node:test";
import { runFixture } from "./helpers.js";
import { allFailures, interfaceTests } from "./interfaces.js";

interfaceTests(
  "good-host",
  Array.from({ length: 11 }, (_, i) => `H${i + 1}`),
);

test("plan:CW-1-14 kit:H2 takes the last command given the spawn's env as the launch, so a host may run commands after it", async () => {
  const run = await runFixture("good-host-late");
  const plugin = run.plugins[0];
  assert.equal(plugin.interfaceResults?.H2?.status, "pass");
  assert.deepEqual(allFailures(plugin), []);
});
