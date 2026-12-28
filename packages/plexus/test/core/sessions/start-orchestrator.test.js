// `session.startOrchestrator`: the user starts the orchestrator through the
// selected host and runtime, in a plain folder beside the data folder.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { orchestratorFolder } from "../../../src/core/sessions/commands.js";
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
    const folder = path.join(path.dirname(h.w.dataDir), "orchestrator");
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

test("iter:ORCH-FOLDER-1 the orchestrator's folder is Plexus only when the data folder is in a plexus folder, so it is never the app's own folder", () => {
  const home = path.resolve("home");
  const of = (/** @type {string[]} */ ...data) =>
    path.relative(home, orchestratorFolder(path.join(home, ...data)));
  assert.equal(of("plexus", "data"), path.join("plexus", "Plexus"));
  assert.equal(of("Plexus", "data"), path.join("Plexus", "Plexus"));
  // Beside ~/plexus-data, Plexus would be ~/plexus where case is ignored.
  assert.equal(of("plexus-data"), "orchestrator");
});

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

/**
 * The old orchestrator's side of a replace: writes the hand-over and answers
 * the request it was sent, the first time the server waits.
 * @param {Awaited<ReturnType<typeof openSessionsHarness>>} h
 * @param {{ token: string, session: { id: string } }} old
 * @param {{ write: boolean, answer: boolean }} what
 */
function respond(h, old, what) {
  let done = false;
  h.onSleep = async () => {
    if (done) return;
    done = true;
    if (what.write) {
      await h.ok("state.set", { text: "# Hand-over\n" }, old.token);
    }
    if (what.answer) {
      const [req] = h.all(
        "SELECT id FROM messages WHERE kind = 'request' AND mailbox = ?",
        `session:${old.session.id}`,
      );
      await h.ok(
        "mail.send",
        { to: "user", kind: "answer", body: "written", reply_to: req.id },
        old.token,
      );
    }
  };
}

test(
  "api:SO8 replace asks the live orchestrator for its hand-over, starts a new one without the lease, and the new one takes over",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const old = await h.orchestrator();
    respond(h, old, { write: true, answer: true });
    const res = await h.call("session.startOrchestrator", { replace: true });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.stale_state, false);
    assert.equal(res.result.previous, old.session.id);
    const [req] = h.all(
      "SELECT * FROM messages WHERE kind = 'request' AND mailbox = ?",
      `session:${old.session.id}`,
    );
    assert.match(req.body, /state\.set/);
    assert.equal(req.from_actor, "user");
    const s = res.result.session;
    assert.notEqual(s.id, old.session.id);
    assert.equal(s.state, "live");
    assert.equal(s.lease, null);
    assert.equal(h.row(old.session.id).state, "live");
    const [spawn] = h.plugins.params("spawn");
    assert.match(spawn.prompt, /already approved/);
    assert.match(
      spawn.prompt,
      /session register --role orchestrator --takeover/,
    );
    assert.match(spawn.prompt, /STATE\.md/);
    assert.match(spawn.prompt, /board show/);
    h.knows({ WHO: "new" }, `h-${s.id}`);
    const reg = await h.ok(
      "session.register",
      { role: "orchestrator", env: { WHO: "new" }, takeover: true },
      h.tokens.file,
    );
    assert.equal(reg.session.id, s.id, "the started session is adopted");
    assert.equal(reg.lease?.session, s.id, "register with takeover took it");
    const took = await h.ok(
      "session.takeover",
      { role: "orchestrator" },
      reg.token,
    );
    assert.equal(took.previous, old.session.id);
    assert.equal(took.lease.session, s.id);
    const notice = h.all(
      "SELECT body FROM messages WHERE kind = 'notice' AND mailbox = ?",
      `session:${old.session.id}`,
    );
    assert.equal(notice.length, 1);
    assert.equal(h.row(old.session.id).state, "live");
  },
);

test(
  "api:SO9 replace continues with stale_state when the old orchestrator is silent for 90 seconds",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const old = await h.orchestrator();
    const start = h.w.clock.nowMs();
    const res = await h.call("session.startOrchestrator", { replace: true });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.stale_state, true);
    assert.ok(h.w.clock.nowMs() - start >= 90 * 1000);
    assert.equal(res.result.session.state, "live");
    assert.equal(h.row(old.session.id).state, "live");
  },
);

test(
  "api:SO10 replace stops waiting when STATE.md changes without an answer",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const old = await h.orchestrator();
    respond(h, old, { write: true, answer: false });
    const start = h.w.clock.nowMs();
    const res = await h.call("session.startOrchestrator", { replace: true });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.stale_state, false);
    assert.ok(h.w.clock.nowMs() - start < 10 * 1000);
  },
);

test(
  "api:SO11 replace is idempotent while a replacement is in flight, also for concurrent calls",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const old = await h.orchestrator();
    respond(h, old, { write: true, answer: true });
    const [a, b] = await Promise.all([
      h.call("session.startOrchestrator", { replace: true }),
      h.call("session.startOrchestrator", { replace: true }),
    ]);
    assert.equal(a.ok, true, JSON.stringify(a));
    assert.equal(b.ok, true, JSON.stringify(b));
    assert.equal(a.result.session.id, b.result.session.id);
    const again = await h.call("session.startOrchestrator", { replace: true });
    assert.equal(again.result.session.id, a.result.session.id);
    assert.equal(h.plugins.params("spawn").length, 1);
    assert.equal(
      h.all("SELECT 1 FROM messages WHERE kind = 'request'").length,
      1,
    );
  },
);

test(
  "api:SO12 replace with no live orchestrator is a plain start",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const res = await h.call("session.startOrchestrator", { replace: true });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.session.lease, "orchestrator");
    assert.equal(
      h.all("SELECT 1 FROM messages WHERE kind = 'request'").length,
      0,
    );
    assert.doesNotMatch(
      h.plugins.params("spawn")[0].prompt,
      /already approved/,
    );
  },
);

test(
  "plan:WT-1-2f the orchestrator's first turn names this server's data folder and its STATE.md",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const res = await h.call("session.startOrchestrator", {});
    assert.equal(res.ok, true, JSON.stringify(res));
    const [spawn] = h.plugins.params("spawn");
    const dir = path.resolve(h.w.dataDir);
    assert.ok(spawn.prompt.includes(`Your Plexus data folder is ${dir};`));
    assert.ok(spawn.prompt.includes(path.join(dir, "STATE.md")));
  },
);
