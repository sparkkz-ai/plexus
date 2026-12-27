// The fresh start of docs/move-to-this-version.md: job folders copied into a
// new data folder are all a job needs; the database holds none of it.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { initGitRepo } from "../../helpers/index.js";
import {
  CARD,
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
} from "./harness.js";

test("a job folder copied into a new data folder is on the board, and its card can change", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openServerHarness(t);
  const old = path.join(h.rootDir, "old-data");
  await fs.rename(h.dataDir, old);
  await fs.mkdir(h.dataDir);
  await initGitRepo(h.dataDir);
  await fs.copyFile(
    path.join(old, ".gitignore"),
    path.join(h.dataDir, ".gitignore"),
  );
  // A card from before the Sessions section was dropped.
  const card = (await fs.readFile(path.join(old, CARD), "utf8")).replace(
    "## Log\n",
    "## Sessions\n\n- 3QZ1A9GF job_orchestrator live\n\n## Log\n",
  );
  await fs.cp(path.join(old, "jobs"), path.join(h.dataDir, "jobs"), {
    recursive: true,
  });
  await h.put(CARD, card);

  const server = await h.start();
  const call = async (
    /** @type {string} */ name,
    /** @type {object} */ body,
  ) => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/cmd/${name}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-plexus-client": "other",
        authorization: `Bearer ${USER_TOKEN}`,
      },
      body: JSON.stringify(body),
    });
    return /** @type {any} */ (await res.json());
  };
  const list = await call("job.list", {});
  assert.deepEqual(
    list.result.items.map((/** @type {any} */ j) => j.id),
    ["node22"],
    JSON.stringify(list),
  );
  const logged = await call("job.log", { id: "node22", text: "Moved over" });
  assert.equal(logged.ok, true, JSON.stringify(logged));
  assert.match((await h.read(CARD)) ?? "", /Moved over/);
});
