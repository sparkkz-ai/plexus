// session.focus (api `commands/sessions.md`, plugin `host.md` 2.6): brings a
// session's view forward through the host plugin's optional `focus`.

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { OPTS, openSessionsHarness } from "./harness.js";

/** @param {any} h */
const workPath = (h) => path.resolve(h.w.dataDir, "..", "work");

/** @param {any} h */
async function worker(h) {
  const orch = await h.orchestrator();
  const run = await h.plannedRun();
  const { session } = await h.ok(
    "session.start",
    {
      role: "worker",
      job: "node22",
      run,
      placement: { kind: "folder", path: workPath(h) },
    },
    orch.token,
  );
  const [spawn] = h.plugins.params("spawn").slice(-1);
  return {
    orch,
    session,
    token: /** @type {string} */ (spawn.env.PLEXUS_TOKEN),
  };
}

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

test(
  "behaviour:RS-35 the user focuses a session: the host gets its ref, with the session's folder as worktree when the ref has none",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { focus: true } });
    const { session } = await worker(h);
    const out = await h.ok("session.focus", { session: session.id });
    assert.deepEqual(out, { session: session.id, focused: "workspace" });
    const [call] = h.plugins.params("focus");
    assert.equal(call.ref.id, `h-${session.id}`);
    assert.equal(call.ref.worktree, session.cwd);
  },
);

test(
  "behaviour:RS-36 the orchestrator may focus a session; a worker may not",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { focus: true } });
    const { orch, session, token } = await worker(h);
    const out = await h.ok(
      "session.focus",
      { session: session.id },
      orch.token,
    );
    assert.equal(out.focused, "workspace");
    refused(
      await h.call("session.focus", { session: session.id }, token),
      "forbidden",
    );
    assert.equal(h.plugins.params("focus").length, 1);
  },
);

test(
  "behaviour:RS-37 a host without the focus capability makes session.focus unsupported and focus is not called",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await worker(h);
    refused(
      await h.call("session.focus", { session: session.id }),
      "unsupported",
    );
    assert.equal(h.plugins.params("focus").length, 0);
  },
);

test(
  "behaviour:RS-38 an ended session is not_found; a host answer not_found stays not_found; other failures are unavailable",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { focus: true } });
    const { session } = await worker(h);
    const host = /** @type {any} */ (h.host);
    host.focusFails = { ok: false, code: "not_found", reason: "no workspace" };
    refused(
      await h.call("session.focus", { session: session.id }),
      "not_found",
    );
    host.focusFails = {
      ok: false,
      code: "unavailable",
      reason: "Orca is down",
    };
    refused(
      await h.call("session.focus", { session: session.id }),
      "unavailable",
    );
    host.focusFails = null;
    await h.ok("session.release", { session: session.id });
    refused(
      await h.call("session.focus", { session: session.id }),
      "not_found",
    );
  },
);
