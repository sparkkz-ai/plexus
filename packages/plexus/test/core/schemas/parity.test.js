import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../");

test("schema:DS-2-parity-01 byte-for-byte parity of bundled schemas against spec schemas", () => {
  const groups = [
    { dir: "data", expectedCount: 12 },
    { dir: "plugin", expectedCount: 6 },
    { dir: "ux", expectedCount: 2 },
  ];

  let totalSchemas = 0;

  for (const { dir, expectedCount } of groups) {
    const specDir = path.join(REPO_ROOT, "spec", dir, "schemas");
    const bundledDir = path.join(
      REPO_ROOT,
      "packages/plexus/src/core/schemas/defs",
      dir,
    );

    assert.ok(
      fs.existsSync(bundledDir),
      `Bundled schema directory does not exist: ${bundledDir}`,
    );

    const specFiles = fs
      .readdirSync(specDir)
      .filter((f) => f.endsWith(".schema.json"))
      .sort();
    const bundledFiles = fs
      .readdirSync(bundledDir)
      .filter((f) => f.endsWith(".schema.json"))
      .sort();

    assert.strictEqual(
      specFiles.length,
      expectedCount,
      `Spec schemas in ${dir} count should be ${expectedCount}`,
    );
    assert.deepStrictEqual(
      bundledFiles,
      specFiles,
      `Bundled schema file names in ${dir} must match spec schema file names exactly`,
    );

    for (const file of specFiles) {
      const specPath = path.join(specDir, file);
      const bundledPath = path.join(bundledDir, file);

      const specBytes = fs.readFileSync(specPath);
      const bundledBytes = fs.readFileSync(bundledPath);

      assert.strictEqual(
        bundledBytes.equals(specBytes),
        true,
        `Bundled schema ${dir}/${file} does not match spec/${dir}/schemas/${file} byte-for-byte`,
      );
      totalSchemas++;
    }
  }

  assert.strictEqual(totalSchemas, 20, "Total bundled schemas must equal 20");
});
