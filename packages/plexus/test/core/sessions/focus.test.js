// session.focus (api `commands/sessions.md`, plugin `host.md` 2.6): brings a
// session's view forward through the host plugin's optional `focus`.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { OPTS, openSessionsHarness } from "./harness.js";

const HOST_SCHEMA = new URL(
  "../../../src/core/schemas/defs/plugin/host.schema.json",
  import.meta.url,
);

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
    const h = await openSessionsHarness(t, { host: { focus: "workspace" } });
    const { session } = await worker(h);
    const out = await h.ok("session.focus", { session: session.id });
    assert.deepEqual(out, {
      session: session.id,
      host: "Fake",
      focused: "workspace",
      hint: null,
      command: null,
    });
    const [call] = h.plugins.params("focus");
    assert.equal(call.ref.id, `h-${session.id}`);
    assert.equal(call.ref.worktree, session.cwd);
  },
);

test(
  "iter:ORCA-FRONT-3 a host's own link reaches the caller; a web or script link is refused",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, {
      host: { focus: "workspace", link: "fake://" },
    });
    const { session } = await worker(h);
    const out = await h.ok("session.focus", { session: session.id });
    assert.equal(out.link, "fake://");
    const { $defs } = JSON.parse(await fs.readFile(HOST_SCHEMA, "utf8"));
    for (const name of ["focusResult", "spawnResult"]) {
      const link = new RegExp($defs[name].oneOf[0].properties.link.pattern);
      assert.ok(link.test("orca://"), name);
      for (const bad of ["https://example.com", "javascript:alert(1)", "x"]) {
        assert.ok(!link.test(bad), `${name} ${bad}`);
      }
    }
  },
);

test(
  "behaviour:RS-36 the orchestrator may focus a session; a worker may not",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { focus: "workspace" } });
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
  "behaviour:RS-37 a host that cannot focus, or fails to, answers none and says where the session is",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await worker(h);
    const host = /** @type {any} */ (h.host);
    host.focusFails = { ok: false, code: "unsupported", reason: "no focus" };
    const where = `Open ${session.name} in Fake, in ${session.cwd}.`;
    assert.deepEqual(await h.ok("session.focus", { session: session.id }), {
      session: session.id,
      host: "Fake",
      focused: "none",
      hint: where,
      command: null,
    });
    host.focusFails = { ok: false, code: "unavailable", reason: "it is down" };
    const out = await h.ok("session.focus", { session: session.id });
    assert.equal(out.focused, "none");
    assert.equal(out.hint, `${where} (it is down)`);
  },
);

test("behaviour:RS-38 an ended session is not_found", OPTS, async (t) => {
  const h = await openSessionsHarness(t, { host: { focus: "workspace" } });
  const { session } = await worker(h);
  await h.ok("session.release", { session: session.id });
  refused(await h.call("session.focus", { session: session.id }), "not_found");
});

test(
  "iter:HOST-OPEN-3 releasing a session of a host that cannot close sessions ends it in Plexus",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await worker(h);
    h.host.releaseFails = {
      ok: false,
      code: "unsupported",
      reason: "no release",
    };
    await h.ok("session.release", { session: session.id });
    const { items } = await h.ok("session.list", { id: [session.id] });
    assert.equal(items[0].state, "ended");
  },
);
