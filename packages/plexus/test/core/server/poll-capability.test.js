// The scheduler entry `poll:<plugin id>` exists only for an integration whose
// `describe` declares `capabilities.poll: true` (plugin integration.md 1).

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemorySecretStore } from "../../helpers/index.js";
import {
  FIXTURES,
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
} from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const POLLS = "integration-pollfake";
const NOPOLL = "integration-nopoll";

/** @param {number} port @param {string} name @param {Record<string, unknown>} args */
async function call(port, name, args) {
  const res = await fetch(`http://127.0.0.1:${port}/api/cmd/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${USER_TOKEN}`,
      "X-Plexus-Client": "other",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  return /** @type {any} */ (await res.json());
}

/** @param {string} id */
const def = (id) => ({
  id,
  interface: "integration",
  dir: FIXTURES,
  entry: { node: "poll-plugin.js" },
});

/** @param {any} t */
async function started(t) {
  const h = await openServerHarness(t);
  const server = await h.start({
    secrets: createMemorySecretStore(),
    plugins: [def(POLLS), def(NOPOLL)],
  });
  return server.port;
}

/** @param {number} port @returns {Promise<string[]>} */
async function entryIds(port) {
  const listed = await call(port, "schedule.list", {});
  assert.equal(listed.ok, true, JSON.stringify(listed));
  return listed.result.schedules.map((/** @type {any} */ s) => s.id);
}

test(
  "behaviour:SL3-20 an integration declaring poll: true has a poll: entry",
  OPTS,
  async (t) => {
    const ids = await entryIds(await started(t));
    assert.ok(ids.includes(`poll:${POLLS}`), ids.join(", "));
  },
);

test(
  "behaviour:SL3-21 an integration declaring poll: false has no poll: entry",
  OPTS,
  async (t) => {
    const port = await started(t);
    const ids = await entryIds(port);
    assert.ok(!ids.includes(`poll:${NOPOLL}`), ids.join(", "));
    const run = await call(port, "schedule.run", { id: `poll:${NOPOLL}` });
    assert.equal(run.ok, false);
    assert.equal(run.error?.code, "not_found", JSON.stringify(run));
  },
);

test(
  "behaviour:SL3-22 enabling an integration without a poll: entry succeeds",
  OPTS,
  async (t) => {
    const port = await started(t);
    const off = await call(port, "plugin.disable", { id: NOPOLL });
    assert.equal(off.ok, true, JSON.stringify(off));
    const on = await call(port, "plugin.enable", { id: NOPOLL });
    assert.equal(on.ok, true, JSON.stringify(on));
    assert.ok(!(await entryIds(port)).includes(`poll:${NOPOLL}`));
  },
);
