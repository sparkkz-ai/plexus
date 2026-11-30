// OP-1b: the server wires `backup.create` and `storage.compactHistory`.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createMemorySecretStore } from "../../helpers/index.js";
import {
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
} from "../server/harness.js";

/**
 * @param {number} port
 * @param {string} name
 * @param {unknown} input
 */
async function post(port, name, input) {
  const res = await fetch(`http://127.0.0.1:${port}/api/cmd/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${USER_TOKEN}`,
      "X-Plexus-Client": "other",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  return /** @type {any} */ (await res.json());
}

test("plan:OP-1b-6 the server answers backup.create and storage.compactHistory", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openServerHarness(t);
  const server = await h.start({ secrets: createMemorySecretStore() });
  const dir = path.join(h.rootDir, "backups");
  await fs.mkdir(dir);

  const early = await post(server.port, "storage.compactHistory", {
    paths: ["old.log"],
  });
  assert.equal(early.ok, false);
  assert.equal(early.error.code, "conflict", JSON.stringify(early));

  const body = await post(server.port, "backup.create", { dir });
  assert.equal(body.ok, true, JSON.stringify(body));
  const names = await fs.readdir(body.result.path);
  for (const want of [
    "data.bundle",
    "config.bundle",
    "state.db",
    "manifest.json",
  ]) {
    assert.ok(names.includes(want), names.join(", "));
  }

  const preview = await post(server.port, "storage.compactHistory", {
    paths: ["old.log"],
  });
  assert.equal(preview.ok, true, JSON.stringify(preview));
  assert.equal(preview.result.applied, false);
});
