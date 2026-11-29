// Runs the contract kit on each fake plugin: `npm run test:contract`.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, "..", "bin", "plexus-plugin-testkit.js");
let failed = 0;
for (const name of ["host-fake", "runtime-fake", "integration-fake"]) {
  const res = spawnSync(process.execPath, [bin, path.join(here, name)], {
    stdio: "inherit",
  });
  if (res.status !== 0) failed++;
}
process.exit(failed === 0 ? 0 : 1);
