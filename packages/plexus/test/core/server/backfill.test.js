// SL-2: `plugins.<id>.backfill_hours` is a one-shot setting. It is reset to 0
// after the first poll that used it, and when the plugin is disabled; a
// disable also clears the plugin's poll cursor.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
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
const ID = "integration-pollfake";
const SOURCE = `poll:${ID}`;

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

/** @param {any} h */
async function polls(h) {
  const file = path.join(
    h.rootDir,
    "cache",
    "plexus",
    "plugins",
    ID,
    "polls.jsonl",
  );
  const text = await fs.readFile(file, "utf8").catch(() => "");
  return text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** @param {any} h @returns {string | null} */
function storedCursor(h) {
  const db = new DatabaseSync(path.join(h.dataDir, ".plexus", "state.db"), {
    readOnly: true,
  });
  try {
    const row = /** @type {any} */ (
      db.prepare("SELECT cursor FROM cursors WHERE source = ?").get(SOURCE)
    );
    return row ? row.cursor : null;
  } finally {
    db.close();
  }
}

/** @param {number} port */
async function backfillSetting(port) {
  const shown = await call(port, "config.show", {
    key: `plugins.${ID}.backfill_hours`,
  });
  return shown.result?.values?.[`plugins.${ID}.backfill_hours`]?.value;
}

/** @param {any} t @param {number} hours */
async function started(t, hours) {
  const h = await openServerHarness(t);
  await commitFile(
    h.configDir,
    "config/settings.yaml",
    `timezone: UTC\nplugins:\n  ${ID}:\n    backfill_hours: ${hours}\n`,
    "seed backfill",
  );
  const def = {
    id: ID,
    interface: "integration",
    dir: FIXTURES,
    entry: { node: "poll-plugin.js" },
    capabilities: { poll: true },
  };
  const server = await h.start({
    secrets: createMemorySecretStore(),
    plugins: [def],
  });
  return { h, port: server.port };
}

test(
  "behaviour:SL2-10 the first poll gets backfill_hours, then the setting is 0 and later polls continue the cursor",
  OPTS,
  async (t) => {
    const { h, port } = await started(t, 24);
    assert.equal(await backfillSetting(port), 24);
    await call(port, "schedule.run", { id: SOURCE });
    await waitFor(async () => (await polls(h)).length >= 1, "the first poll");
    const first = (await polls(h))[0];
    assert.equal(first.cursor, null);
    assert.equal(first.config.backfill_hours, 24);
    await waitFor(
      async () => (await backfillSetting(port)) === 0,
      "the setting to be reset",
    );
    assert.equal(storedCursor(h), "1");

    await waitFor(async () => {
      await call(port, "schedule.run", { id: SOURCE });
      return (await polls(h)).length >= 2;
    }, "the second poll");
    const second = (await polls(h))[1];
    assert.equal(second.cursor, "1");
    assert.equal(second.config.backfill_hours, 0);
  },
);

test(
  "behaviour:SL2-11 disabling clears the poll cursor and resets backfill_hours; re-enabling starts with 0",
  OPTS,
  async (t) => {
    const { h, port } = await started(t, 0);
    await call(port, "schedule.run", { id: SOURCE });
    await waitFor(() => storedCursor(h) !== null, "a stored cursor");

    const set = await call(port, "config.set", {
      key: `plugins.${ID}.backfill_hours`,
      value: 12,
    });
    assert.equal(set.ok, true, JSON.stringify(set));
    const off = await call(port, "plugin.disable", { id: ID });
    assert.equal(off.ok, true, JSON.stringify(off));
    assert.equal(storedCursor(h), null);
    assert.equal(await backfillSetting(port), 0);

    const before = (await polls(h)).length;
    const on = await call(port, "plugin.enable", { id: ID });
    assert.equal(on.ok, true, JSON.stringify(on));
    await waitFor(async () => {
      await call(port, "schedule.run", { id: SOURCE });
      return (await polls(h)).length > before;
    }, "a poll after enabling");
    const again = (await polls(h))[before];
    assert.equal(again.cursor, null);
    assert.equal(again.config.backfill_hours, 0);
  },
);

test(
  "behaviour:SL3-10 enabling a plugin polls it at once, without a schedule.run",
  OPTS,
  async (t) => {
    const { h, port } = await started(t, 0);
    const off = await call(port, "plugin.disable", { id: ID });
    assert.equal(off.ok, true, JSON.stringify(off));
    const before = (await polls(h)).length;
    const on = await call(port, "plugin.enable", { id: ID });
    assert.equal(on.ok, true, JSON.stringify(on));
    await waitFor(
      async () => (await polls(h)).length > before,
      "a poll started by the enable",
    );
  },
);
