// The scheduler entry `poll:<plugin id>` exists for every integration, also
// one enabled or recovered after start-up. A run for a plugin whose `describe`
// declares `capabilities.poll: false` ends `ok` without calling the plugin
// (plugin integration.md 1).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { commitFile, createMemorySecretStore } from "../../helpers/index.js";
import {
  FIXTURES,
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
  waitFor,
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

/**
 * @param {any} t
 * @param {{ held?: boolean }} [o] `held`: plexus.yaml lists only the other
 *   plugin, so this one is disabled at start and never described.
 */
async function started(t, o = {}) {
  const h = await openServerHarness(t);
  if (o.held) {
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nplugins:\n  - integration-other\n",
      "seed plugins",
    );
  }
  const server = await h.start({
    secrets: createMemorySecretStore(),
    plugins: [def(POLLS), def(NOPOLL), def("integration-other")],
  });
  return { h, port: server.port };
}

/** @param {any} h @param {string} id @returns {Promise<number>} */
async function pollCalls(h, id) {
  const file = path.join(
    h.rootDir,
    "cache",
    "plexus",
    "plugins",
    id,
    "polls.jsonl",
  );
  const text = await fs.readFile(file, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).length;
}

/** @param {number} port @returns {Promise<any[]>} */
async function schedules(port) {
  const listed = await call(port, "schedule.list", {});
  assert.equal(listed.ok, true, JSON.stringify(listed));
  return listed.result.schedules;
}

/** @param {number} port @param {string} id */
async function entry(port, id) {
  return (await schedules(port)).find((s) => s.id === `poll:${id}`);
}

/**
 * Runs the entry and waits until that run has ended. A poll that
 * `plugin.enable` started may still be running, and `schedule.run` refuses
 * while it is, so a `conflict` waits for the entry to be idle and tries
 * again. The entry stays running until a run's exit is recorded on its row
 * (SCH-12), so the first idle state after `schedule.run` succeeds has this
 * run's exit.
 * @param {number} port @param {string} id
 */
async function runAndWait(port, id) {
  for (;;) {
    const run = await call(port, "schedule.run", { id: `poll:${id}` });
    if (run.ok) break;
    assert.equal(run.error?.code, "conflict", JSON.stringify(run));
    await waitFor(
      async () => (await entry(port, id))?.running === false,
      `${id} to be idle before a run`,
    );
  }
  await waitFor(
    async () => (await entry(port, id))?.running === false,
    `${id} to finish a run`,
  );
  return entry(port, id);
}

test(
  "behaviour:SL3-20 an integration declaring poll: true has a poll: entry",
  OPTS,
  async (t) => {
    const { port } = await started(t);
    assert.ok(await entry(port, POLLS));
  },
);

test(
  "behaviour:SL3-21 an integration declaring poll: false has a poll: entry whose run is ok and does not call the plugin",
  OPTS,
  async (t) => {
    const { h, port } = await started(t);
    assert.ok(await entry(port, NOPOLL));
    const row = await runAndWait(port, NOPOLL);
    assert.equal(row.last_exit, "ok", JSON.stringify(row));
    assert.equal(await pollCalls(h, NOPOLL), 0);
  },
);

test(
  "behaviour:SL3-22 enabling an integration declaring poll: false succeeds and its poll never fails",
  OPTS,
  async (t) => {
    const { port } = await started(t);
    const off = await call(port, "plugin.disable", { id: NOPOLL });
    assert.equal(off.ok, true, JSON.stringify(off));
    const on = await call(port, "plugin.enable", { id: NOPOLL });
    assert.equal(on.ok, true, JSON.stringify(on));
    const row = await runAndWait(port, NOPOLL);
    assert.equal(row.last_exit, "ok", JSON.stringify(row));
  },
);

test(
  "behaviour:SL3-23 a poll: true integration disabled at start and enabled later gets a working poll: entry without a restart",
  OPTS,
  async (t) => {
    const { h, port } = await started(t, { held: true });
    const list = await call(port, "plugin.list", {});
    const state = list.result.plugins.find(
      (/** @type {any} */ p) => p.id === POLLS,
    );
    assert.equal(state.state, "disabled", JSON.stringify(state));
    const on = await call(port, "plugin.enable", { id: POLLS });
    assert.equal(on.ok, true, JSON.stringify(on));
    assert.ok(await entry(port, POLLS), "poll entry after enable");
    const row = await runAndWait(port, POLLS);
    assert.equal(row.last_exit, "ok", JSON.stringify(row));
    // `plugin.enable` also starts a poll of its own.
    assert.ok((await pollCalls(h, POLLS)) >= 1);
  },
);

test(
  "behaviour:SL3-24 a poll: false integration disabled at start and enabled later never records a failed poll",
  OPTS,
  async (t) => {
    const { h, port } = await started(t, { held: true });
    const on = await call(port, "plugin.enable", { id: NOPOLL });
    assert.equal(on.ok, true, JSON.stringify(on));
    const row = await runAndWait(port, NOPOLL);
    assert.equal(row.last_exit, "ok", JSON.stringify(row));
    assert.equal(await pollCalls(h, NOPOLL), 0);
  },
);
