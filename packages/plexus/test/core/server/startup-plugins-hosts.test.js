// FU-19: the `starting_plugins` cases review:SV-8#1 found untested (N1, N2):
// a host plugin that still has a live session starts although `host:` selects
// another (plugin README 2.6), and a runtime that fails to start does not
// fail the start-up and is not sent the agent files.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { commitFile, createMemorySecretStore } from "../../helpers/index.js";
import { FIXTURES, openServerHarness, TEST_TIMEOUT_MS } from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };

/** @param {string} id @param {"host" | "runtime"} kind @param {string} [file] */
const agent = (id, kind, file = "agent.js") => ({
  id,
  interface: kind,
  dir: FIXTURES,
  entry: { node: file },
});

/** @param {import("./harness.js").ServerHarness} h @param {string} id @param {string} host */
async function seedLiveSession(h, id, host) {
  await h.db((db) =>
    db
      .prepare(
        `INSERT INTO sessions (id, role, name, host, runtime, host_ref, report_to, credential, token_sha256, state, created_at, started_at, last_seen_at)
         VALUES (?, 'orchestrator', 'orc', ?, 'runtime-fake', '{"id":"ref-1"}', 'user', 'agent', ?, 'live', ?, ?, ?)`,
      )
      .run(
        id,
        host,
        "a".repeat(64),
        h.clock.nowMs(),
        h.clock.nowMs(),
        h.clock.nowMs(),
      ),
  );
}

/** @param {any} server */
const states = (server) =>
  Object.fromEntries(
    server.supervisor.list().map((/** @type {any} */ p) => [p.id, p.state]),
  );

test(
  "plan:FU-19-3 a host plugin with a live session starts although host: selects another",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: fake\nruntime: fake\nplugins:\n  - host-fake\n  - host-other\n  - host-idle\n  - runtime-fake\n",
      "seed",
    );
    await seedLiveSession(h, "01HZZZZZZZZZZZZZZZZZZZZZZ3", "host-other");
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: [
        agent("host-fake", "host"),
        agent("host-other", "host"),
        agent("host-idle", "host"),
        agent("runtime-fake", "runtime"),
      ],
    });
    const s = states(server);
    assert.equal(s["host-fake"], "ready");
    assert.equal(s["host-other"], "ready");
    // Listed, not selected and without a live session.
    assert.equal(s["host-idle"], "disabled");
  },
);

test(
  "plan:FU-19-4 a runtime plugin that fails to start does not fail the start and gets no agent files",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await commitFile(
      h.configDir,
      "plexus.yaml",
      "format_version: 5\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]\ngit_commits: true\nhost: fake\nruntime: dead\nplugins:\n  - host-fake\n  - runtime-dead\n",
      "seed",
    );
    const server = await h.start({
      secrets: createMemorySecretStore(),
      plugins: [
        agent("host-fake", "host"),
        agent("runtime-dead", "runtime", "missing-entry.js"),
      ],
    });
    assert.equal(server.state(), "running");
    const s = states(server);
    assert.equal(s["host-fake"], "ready");
    assert.notEqual(s["runtime-dead"], "ready");
    const row = await h.db((db) =>
      db.prepare("SELECT * FROM plugin_state WHERE key = 'core.skills'").get(),
    );
    assert.equal(row, undefined);
    await assert.rejects(
      fs.access(
        path.join(
          h.rootDir,
          "cache",
          "plexus",
          "plugins",
          "runtime-dead",
          "calls.jsonl",
        ),
      ),
    );
  },
);
