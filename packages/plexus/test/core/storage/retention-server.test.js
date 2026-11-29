// FU-20: the server gives `core:retention` its cache folder, so scheduled
// retention prunes `<OS cache dir>/plexus/scratch/` (data `state.md` section 6).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createMemorySecretStore } from "../../helpers/index.js";
import {
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
  waitFor,
} from "../server/harness.js";

test("plan:FU-20-13 the server's core:retention job prunes scratch in the OS cache folder", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openServerHarness(t);
  const run = path.join(h.rootDir, "cache", "plexus", "scratch", "j1", "1");
  await fs.mkdir(run, { recursive: true });
  await fs.writeFile(path.join(run, "a.txt"), "x");
  // Modified at the epoch: older than any limit whatever the clock reads.
  await fs.utimes(path.join(run, "a.txt"), 1, 1);
  await fs.utimes(run, 1, 1);
  const server = await h.start({ secrets: createMemorySecretStore() });

  const res = await fetch(
    `http://127.0.0.1:${server.port}/api/cmd/schedule.run`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${USER_TOKEN}`,
        "X-Plexus-Client": "other",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: "core:retention" }),
    },
  );
  const body = /** @type {any} */ (await res.json());
  assert.equal(body.ok, true, JSON.stringify(body));
  await waitFor(
    () =>
      fs.stat(run).then(
        () => false,
        () => true,
      ),
    "scratch pruned",
  );
});
