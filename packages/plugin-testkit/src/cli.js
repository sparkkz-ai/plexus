// Run by bin/plexus-plugin-testkit.js under `node --test-reporter=tap`:
// computes the results, then reports each as a node:test test.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { parseArgs } from "node:util";
import { runPackage, TEST_IDS } from "./run-package.js";

const USAGE =
  "usage: plexus-plugin-testkit <package dir> [--plugin <id>] [--record]";

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  allowPositionals: true,
  options: {
    plugin: { type: "string" },
    record: { type: "boolean", default: false },
  },
});

/** @type {any} */
let run = null;
/** @type {string | null} */
let error = null;
if (positionals.length !== 1) {
  error = USAGE;
} else {
  try {
    run = await runPackage(positionals[0], {
      plugin: values.plugin,
      record: values.record,
    });
  } catch (err) {
    error = /** @type {Error} */ (err).message;
  }
}

if (error !== null) {
  const message = error;
  test("plexus-plugin-testkit", () => {
    assert.fail(message);
  });
} else {
  const { manifest } = run;
  describe(`manifest ${manifest.manifest?.id ?? run.pkgDir}`, () => {
    const parsed = !manifest.problems.some(
      (/** @type {any} */ p) => p.rule === "M1",
    );
    for (let n = 1; n <= 12; n++) {
      const rule = `M${n}`;
      const found = manifest.problems.filter(
        (/** @type {any} */ p) => p.rule === rule,
      );
      test(rule, (t) => {
        if (found.length > 0) {
          assert.fail(
            found
              .map(
                (/** @type {any} */ p) =>
                  `${p.code}${p.field === undefined ? "" : ` at ${p.field || "/"}`}: ${p.reason}`,
              )
              .join("; "),
          );
        }
        if (!parsed && n > 1) t.skip("not checked: the manifest failed M1");
      });
    }
  });
  for (const plugin of run.plugins) {
    describe(plugin.id, () => {
      if (plugin.inputErrors.length > 0) {
        test("inputs", () => {
          assert.fail(plugin.inputErrors.join("; "));
        });
      }
      const all = { ...plugin.results, ...plugin.interfaceResults };
      for (const id of [...TEST_IDS, ...Object.keys(plugin.interfaceResults)]) {
        const result = all[id];
        test(id, (t) => {
          if (result.status === "skip") t.skip(result.detail);
          else if (result.status === "fail") assert.fail(result.detail);
        });
      }
    });
  }
}
