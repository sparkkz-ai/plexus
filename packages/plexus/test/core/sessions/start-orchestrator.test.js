// `session.startOrchestrator`: the user starts the orchestrator through the
// selected host and runtime, in a plain folder beside the data folder.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { OPTS, openSessionsHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

test(
  "api:SO1 startOrchestrator spawns a live orchestrator in the folder beside the data folder and takes the lease",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const res = await h.call("session.startOrchestrator", {});
    assert.equal(res.ok, true, JSON.stringify(res));
    const s = res.result.session;
    assert.equal(s.role, "orchestrator");
    assert.equal(s.state, "live");
    assert.equal(s.lease, "orchestrator");
    assert.equal(s.tier, null);
    assert.equal(s.parent, null);
    assert.equal(s.report_to, "user");
    assert.equal(s.name, "plexus");
    const folder = path.join(path.dirname(h.w.dataDir), "plexus-orchestrator");
    assert.equal(s.cwd, folder);
    assert.ok(fs.statSync(folder).isDirectory());
    const [spawn] = h.plugins.params("spawn");
    assert.equal(spawn.role, "orchestrator");
    assert.equal(spawn.parent, undefined);
    assert.deepEqual(spawn.placement, { kind: "folder", path: folder });
    assert.match(spawn.prompt, /plexus role orchestrator/);
    assert.match(spawn.prompt, /plexus session register --role orchestrator/);
    assert.match(spawn.env.PLEXUS_TOKEN, /^pxa_/);
    assert.equal(spawn.runtime.model, "model-orchestrator");
    assert.equal(spawn.keep_open, true);
  },
);

test(
  "api:SO2 startOrchestrator uses the default tier's model when the runtime has no orchestrator tier",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const call = h.plugins.call;
    h.plugins.call = async (id, method, params = {}) =>
      id === "runtime-fake" &&
      method === "model" &&
      params.tier === "orchestrator"
        ? { ok: false, code: "invalid", reason: "unknown tier" }
        : call(id, method, params);
    const res = await h.call("session.startOrchestrator", {});
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(h.row(res.result.session.id).model, "model-default");
  },
);

test(
  "api:SO3 startOrchestrator is a no-op that returns the running orchestrator while a live session holds the lease",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const res = await h.call("session.startOrchestrator", {});
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.session.id, orch.session.id);
    assert.equal(h.plugins.params("spawn").length, 0);
  },
);

test(
  "api:SO7 startOrchestrator returns an orchestrator that is still starting and spawns no second one",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    await h.w.state.writeTransaction((/** @type {any} */ tx) => {
      tx.db
        .prepare("UPDATE sessions SET state = 'starting' WHERE id = ?")
        .run(orch.session.id);
    });
    const res = await h.call("session.startOrchestrator", {});
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.session.id, orch.session.id);
    assert.equal(h.plugins.params("spawn").length, 0);
  },
);

test(
  "api:SO4 startOrchestrator maps a refused spawn to an ended session and an error",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, {
      host: {
        spawnFails: {
          ok: false,
          code: "unavailable",
          reason: "Orca is not running",
        },
      },
    });
    const res = await h.call("session.startOrchestrator", {});
    refused(res, "unavailable");
    assert.match(res.error.message, /Orca is not running/);
    const [row] = h.rows();
    assert.equal(row.state, "ended");
    assert.equal(row.end_reason, "spawn_failed");
  },
);

test(
  "api:SO5 startOrchestrator takes an absolute folder, refuses a relative one, and is for the user only",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    refused(
      await h.call("session.startOrchestrator", { folder: "relative/x" }),
      "invalid",
    );
    const orch = await h.orchestrator();
    refused(
      await h.call("session.startOrchestrator", {}, orch.token),
      "forbidden",
    );
  },
);

test(
  "api:SO6 a registered adoption of the started orchestrator keeps its lease",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const res = await h.call("session.startOrchestrator", {});
    assert.equal(res.ok, true, JSON.stringify(res));
    const id = res.result.session.id;
    h.host.known.set(JSON.stringify({ WHO: "me" }), {
      host: "fake",
      id: `h-${id}`,
      name: "plexus",
    });
    const reg = await h.call(
      "session.register",
      { role: "orchestrator", env: { WHO: "me" } },
      h.tokens.file,
    );
    assert.equal(reg.ok, true, JSON.stringify(reg));
    assert.equal(reg.result.session.id, id);
    assert.equal(reg.result.lease.role, "orchestrator");
  },
);
