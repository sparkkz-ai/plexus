import assert from "node:assert/strict";
import test from "node:test";
import { runFixture } from "./helpers.js";
import { interfaceTests } from "./interfaces.js";

interfaceTests(
  "good-integration",
  Array.from({ length: 11 }, (_, i) => `I${i + 1}`),
);

test("plan:PS-3b interface tests with no scenario input are skipped, never passed", async () => {
  const run = await runFixture("raw-ok");
  const results = run.plugins[0].interfaceResults;
  for (const id of ["I1", "I2", "I3", "I4", "I5", "I7", "I8", "I9", "I10"]) {
    assert.equal(
      results?.[id]?.status,
      "skip",
      `${id}: ${results?.[id]?.detail}`,
    );
    assert.ok(results[id].detail);
  }
});

test("plan:PS-3b the command reports interface tests", async () => {
  const { spawn } = await import("node:child_process");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { fixture } = await import("./helpers.js");
  const bin = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "bin",
    "plexus-plugin-testkit.js",
  );
  /** @type {{code: number | null, stdout: string}} */
  const res = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, fixture("broken", "i1")]);
    let stdout = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
  });
  assert.notEqual(res.code, 0);
  assert.match(res.stdout, /not ok \d+ - I1\b/);
  assert.match(res.stdout, /^\s*ok \d+ - I11\b/m);
});
