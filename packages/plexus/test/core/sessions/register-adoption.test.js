// FU-22: `session.register` adopts a non-ended session whose recorded
// `host_ref` matches the caller's whoami ref (SCR-061; behaviour
// `runs-sessions.md` session.register step 2, api `commands/sessions.md`,
// plugin `host.md` sections 2.5 and 6).

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { mintToken, PREFIX, sha256Hex } from "../../../src/core/auth/tokens.js";
import { OPTS, openSessionsHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/** @param {any} h */
const workPath = (h) => path.resolve(h.w.dataDir, "..", "work");

/**
 * Starts a session of `role` as the registered orchestrator on the cli fake
 * host, which records `host_ref` `{host: "fake", id: "h-<id>"}`. Makes the
 * fake host know `env` as that host session, as Orca's whoami does for a
 * spawned worker. Resolves with the session id, its spawn token and `env`.
 * @param {any} h
 * @param {"worker" | "job_orchestrator"} role
 */
async function spawned(h, role) {
  const orch = await h.orchestrator();
  /** @type {Record<string, unknown>} */
  const input = {
    role,
    job: "node22",
    placement: { kind: "folder", path: workPath(h) },
  };
  if (role === "worker") input.run = await h.plannedRun();
  const res = await h.ok("session.start", input, orch.token);
  const id = res.session.id;
  const env = { FAKE_SESSION: `w-${id}` };
  h.knows(env, `h-${id}`);
  return {
    orch,
    id,
    env,
    token: h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN,
  };
}

/** @param {any} h @param {Record<string, unknown>} input */
const register = (h, input) => h.call("session.register", input, h.tokens.file);

/** @param {any} h @param {string} role */
const leaseRow = (h, role) =>
  h.all(
    "SELECT role, session, acquired_at, previous FROM role_leases WHERE role = ?",
    role,
  );

test(
  "plan:FU-22-1 a spawned worker registering with only its role is adopted: same session, re-minted token, old token refused",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const w = await spawned(h, "worker");
    const before = h.row(w.id);
    const count = h.rows().length;
    const res = await register(h, { role: "worker", env: w.env });
    assert.equal(res.ok, true, JSON.stringify(res));
    const out = res.result;
    assert.equal(out.session.id, w.id);
    assert.equal(out.session.state, "live");
    assert.equal(h.rows().length, count);
    assert.match(out.token, /^pxa_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(out.token, w.token);
    assert.deepEqual(out.environment, [`PLEXUS_TOKEN=${out.token}`]);
    assert.equal((await h.ok("auth.whoami", {}, out.token)).session.id, w.id);
    refused(await h.call("auth.whoami", {}, w.token), "forbidden");
    // The recorded ref is kept, not replaced by whoami's (its name differs).
    assert.equal(h.row(w.id).host_ref, before.host_ref);
    assert.equal(JSON.parse(before.host_ref).name, "node22-1");
  },
);

test(
  "plan:FU-22-2 the adopted session keeps its role whatever role the caller names, reviewer included",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const w = await spawned(h, "worker");
    const res = await register(h, { role: "reviewer", env: w.env });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.session.id, w.id);
    assert.equal(res.result.session.role, "worker");
    assert.equal(h.row(w.id).role, "worker");
    const again = await register(h, {
      role: "orchestrator",
      env: w.env,
    });
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(again.result.session.role, "worker");
    assert.equal(again.result.lease, null);
  },
);

test(
  "plan:FU-22-3 role reviewer is refused usage when no session is adopted",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    h.knows({ FAKE_SESSION: "r-1" }, "r-1");
    refused(
      await register(h, { role: "reviewer", env: { FAKE_SESSION: "r-1" } }),
      "usage",
    );
    assert.equal(h.rows().length, 0);
  },
);

test(
  "plan:FU-22-4 an ended session is not adopted: the call registers a new session",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const j = await spawned(h, "job_orchestrator");
    await h.ok("session.release", { session: j.id }, j.orch.token);
    assert.equal(h.row(j.id).state, "ended");
    // A matching ended session with role reviewer named still refuses usage.
    refused(await register(h, { role: "reviewer", env: j.env }), "usage");
    const res = await register(h, {
      role: "job_orchestrator",
      job: "node22",
      env: j.env,
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.notEqual(res.result.session.id, j.id);
    assert.equal(res.result.session.state, "live");
    assert.equal(res.result.session.report_to, "user");
    assert.equal(h.row(j.id).state, "ended");
  },
);

test(
  "plan:FU-22-5 no matching session registers as before: a new live session that takes the free lease",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const w = await spawned(h, "worker");
    h.knows({ FAKE_SESSION: "j-1" }, "j-1");
    const count = h.rows().length;
    const res = await register(h, {
      role: "job_orchestrator",
      job: "node22",
      env: { FAKE_SESSION: "j-1" },
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    const s = res.result.session;
    assert.notEqual(s.id, w.id);
    assert.equal(s.role, "job_orchestrator");
    assert.equal(s.report_to, "user");
    assert.equal(h.rows().length, count + 1);
    assert.equal(res.result.lease.role, "job_orchestrator:node22");
    assert.equal(res.result.lease.session, s.id);
    assert.ok(
      h
        .events()
        .some((e) => e.type === "session.started" && e.session === s.id),
    );
  },
);

test(
  "plan:FU-22-6 an adopted job orchestrator keeps its lease unchanged: same row, no lease.changed",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const j = await spawned(h, "job_orchestrator");
    const lease = leaseRow(h, "job_orchestrator:node22");
    assert.equal(lease[0].session, j.id);
    const changes = h.events().filter((e) => e.type === "lease.changed").length;
    h.w.clock.advance(60000);
    const res = await register(h, {
      role: "job_orchestrator",
      job: "node22",
      env: j.env,
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.session.id, j.id);
    assert.equal(res.result.session.role, "job_orchestrator");
    assert.equal(res.result.lease.role, "job_orchestrator:node22");
    assert.equal(res.result.lease.session, j.id);
    assert.deepEqual(leaseRow(h, "job_orchestrator:node22"), lease);
    assert.equal(
      h.events().filter((e) => e.type === "lease.changed").length,
      changes,
    );
  },
);

test(
  "plan:FU-22-7 a session that lost its lease is adopted without the lease and without conflict",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const j = await spawned(h, "job_orchestrator");
    const bToken = mintToken(PREFIX.agent, (n) => Buffer.alloc(n, 201));
    const at = h.w.clock.nowMs();
    const b = "01JQB000000000000000FU2207";
    h.sessions.state.db
      .prepare(
        `INSERT INTO sessions (id, role, job, name, host, runtime, host_ref, report_to, credential,
           token_sha256, state, created_at, started_at, last_seen_at)
         VALUES (?, 'job_orchestrator', 'node22', 'b', 'host-fake', 'runtime-fake', ?, 'user', 'agent', ?, 'live', ?, ?, ?)`,
      )
      .run(
        b,
        JSON.stringify({ host: "fake", id: "h-b", name: "b" }),
        sha256Hex(bToken),
        at,
        at,
        at,
      );
    await h.ok(
      "session.takeover",
      { role: "job_orchestrator", job: "node22" },
      bToken,
    );
    const lease = leaseRow(h, "job_orchestrator:node22");
    assert.equal(lease[0].session, b);
    const res = await register(h, {
      role: "job_orchestrator",
      job: "node22",
      env: j.env,
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.session.id, j.id);
    assert.equal(res.result.lease, null);
    assert.deepEqual(leaseRow(h, "job_orchestrator:node22"), lease);
  },
);

test(
  "plan:FU-22-8 adoption stores only the new token's hash; the token is in no row, event or log",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const w = await spawned(h, "worker");
    const res = await register(h, { role: "worker", env: w.env });
    assert.equal(res.ok, true, JSON.stringify(res));
    const token = res.result.token;
    assert.equal(h.row(w.id).token_sha256, sha256Hex(token));
    const text = JSON.stringify([
      h.rows(),
      h.events(),
      h.logged.map((/** @type {any} */ l) => [l.message, String(l.error)]),
    ]);
    assert.ok(!text.includes(token), "the token leaked");
    assert.ok(!text.includes(token.slice(4)), "the token body leaked");
  },
);

test(
  "plan:FU-22-9 an adopted reviewer session gets a pxr_ token that auth accepts; its old token is refused",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const old = mintToken(PREFIX.reviewer, (n) => Buffer.alloc(n, 202));
    const id = "01JQB000000000000000FU2209";
    const at = h.w.clock.nowMs();
    // A live reviewer as the outbox review start records it, once its host
    // ref is known.
    h.sessions.state.db
      .prepare(
        `INSERT INTO sessions (id, role, name, host, runtime, host_ref, report_to, credential,
           token_sha256, reviewer, action_id, state, created_at, started_at, last_seen_at)
         VALUES (?, 'reviewer', 'review-1', 'host-fake', 'runtime-fake', ?, 'user', 'reviewer',
           ?, 'default', '01JQB000000000000000ACT209', 'live', ?, ?, ?)`,
      )
      .run(
        id,
        JSON.stringify({ host: "fake", id: "h-r", name: "review-1" }),
        sha256Hex(old),
        at,
        at,
        at,
      );
    assert.equal((await h.ok("auth.whoami", {}, old)).session.id, id);
    const env = { FAKE_SESSION: "r-adopt" };
    h.knows(env, "h-r");
    const res = await register(h, { role: "reviewer", env });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.session.id, id);
    assert.equal(res.result.session.role, "reviewer");
    assert.match(res.result.token, /^pxr_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(res.result.environment, [
      `PLEXUS_TOKEN=${res.result.token}`,
    ]);
    assert.equal(
      (await h.ok("auth.whoami", {}, res.result.token)).session.id,
      id,
    );
    refused(await h.call("auth.whoami", {}, old), "forbidden");
    assert.equal(h.row(id).token_sha256, sha256Hex(res.result.token));
  },
);
