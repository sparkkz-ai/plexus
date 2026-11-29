import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../../");

test("data:DS-4-parity-01 bundled schema.sql is byte-for-byte equal to spec/data/sql/schema.sql", () => {
  const spec = fs.readFileSync(
    path.join(REPO_ROOT, "spec", "data", "sql", "schema.sql"),
  );
  const bundled = fs.readFileSync(
    path.join(
      REPO_ROOT,
      "packages",
      "plexus",
      "src",
      "core",
      "store",
      "state",
      "schema.sql",
    ),
  );
  assert.ok(spec.length > 0);
  assert.ok(spec.equals(bundled), "bundled schema.sql differs from the spec");
});
