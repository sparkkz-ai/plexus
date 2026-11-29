// Runs the contract kit on each fake plugin and on the host plugins whose
// host tests all run: `npm run test:contract`.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, "..", "bin", "plexus-plugin-testkit.js");
let failed = 0;
const folders = [
  ...["host-fake", "runtime-fake", "integration-fake"].map((name) =>
    path.join(here, name),
  ),
  path.join(here, "..", "..", "plexus", "plugins", "host-orca"),
];
for (const folder of folders) {
  const res = spawnSync(process.execPath, [bin, folder], {
    stdio: "inherit",
  });
  if (res.status !== 0) failed++;
}
process.exit(failed === 0 ? 0 : 1);
