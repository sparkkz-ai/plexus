// SE-2: role leases and takeover (behaviour `runs-sessions.md` "Role leases",
// `roles.md`; api `commands/sessions.md` session.takeover, role.show and
// state.set; plugin `host.md` section 4).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  mintToken,
  PREFIX,
  sha256Hex,
} from "../../../../src/core/auth/tokens.js";
import { loadLayer, resolveLayers } from "../../../../src/core/layers/index.js";
import { NOT_IMPLEMENTED } from "../../../../src/core/registry/stubs.js";
import { canReadBox } from "../../../../src/core/sessions/leases/index.js";
import { OPTS, openSessionsHarness } from "../harness.js";

const CORE = fileURLToPath(new URL("../../../../content/", import.meta.url));

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/** @param {any} h */
const workPath = (h) => path.resolve(h.w.dataDir, "..", "work");

/**
 * A live job orchestrator of node22 started by the registered orchestrator;
 * it holds `job_orchestrator:node22`.
 * @param {any} h
 */
async function jobOrchestrator(h) {
  const orch = await h.orchestrator();
  const started = await h.ok(
    "session.start",
    {
      role: "job_orchestrator",
      job: "node22",
      placement: { kind: "folder", path: workPath(h) },
    },
    orch.token,
  );
  const token = h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN;
  return { orch, id: started.session.id, token };
}

/**
 * A worker for a new planned run of node22, started by `token`.
 * @param {any} h
 * @param {string} token
 */
async function worker(h, token) {
  const run = await h.plannedRun();
  const res = await h.ok(
    "session.start",
    {
      role: "worker",
      job: "node22",
      run,
      placement: { kind: "folder", path: workPath(h) },
    },
    token,
  );
  return {
    run,
    session: res.session,
    token: h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN,
  };
}

let extra = 0;

/**
 * A second live session inserted as if the user had opened it, with a token.
 * @param {any} h
 * @param {string} role
 * @param {string | null} job
 */
function liveSession(h, role, job) {
  extra += 1;
  const id = `01JQB0000000000000000${String(extra).padStart(5, "0")}`;
  const token = mintToken(PREFIX.agent, (n) => Buffer.alloc(n, 100 + extra));
  const at = h.w.clock.nowMs();
  h.sessions.state.db
    .prepare(
      `INSERT INTO sessions (id, role, job, name, host, runtime, host_ref, report_to, credential,
         token_sha256, state, created_at, started_at, last_seen_at)
       VALUES (?, ?, ?, ?, 'host-fake', 'runtime-fake', ?, 'user', 'agent', ?, 'live', ?, ?, ?)`,
    )
    .run(
      id,
      role,
      job,
      `extra-${extra}`,
      JSON.stringify({ host: "fake", id: `h-extra-${extra}`, name: "x" }),
      sha256Hex(token),
      at,
      at,
      at,
    );
  return { id, token };
}

/** @param {any} h @param {string} role */
const leaseRow = (h, role) =>
  h.all(
    "SELECT role, session, previous FROM role_leases WHERE role = ?",
    role,
  )[0];

test(
  "behaviour:RS-14 takeover moves job_orchestrator:node22 to B, A gets a notice and whoami gets takeover_of A",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const a = await jobOrchestrator(h);
    const aRef = JSON.parse(h.row(a.id).host_ref);
    const b = liveSession(h, "job_orchestrator", "node22");
    const res = await h.ok(
      "session.takeover",
      { role: "job_orchestrator", job: "node22" },
      b.token,
    );
    assert.equal(res.lease.role, "job_orchestrator:node22");
    assert.equal(res.lease.session, b.id);
    assert.equal(res.previous, a.id);
    assert.equal(res.acked_seq, 0);
    assert.deepEqual(leaseRow(h, "job_orchestrator:node22"), {
      role: "job_orchestrator:node22",
      session: b.id,
      previous: a.id,
    });
    const notices = h.all(
      "SELECT kind, session FROM messages WHERE mailbox = ?",
      `session:${a.id}`,
    );
    assert.equal(notices.length, 1);
    assert.equal(notices[0].kind, "notice");
    assert.ok(notices[0].session);
    const whoami = h.plugins.params("whoami").at(-1);
    assert.deepEqual(whoami.takeover_of, aRef);
    const changed = h.events().filter((e) => e.type === "lease.changed");
    assert.deepEqual(changed.at(-1).data, {
      role: "job_orchestrator:node22",
      from_session: a.id,
      to_session: b.id,
    });
    assert.equal(h.row(a.id).state, "live");
  },
);

test(
  "behaviour:RS-15 a session that lost the lease may not read the role box; the new holder may",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const a = await jobOrchestrator(h);
    const db = h.sessions.state.db;
    const box = "role:job_orchestrator:node22";
    assert.equal(canReadBox(db, a.id, box), true);
    const b = liveSession(h, "job_orchestrator", "node22");
    await h.ok(
      "session.takeover",
      { role: "job_orchestrator", job: "node22" },
      b.token,
    );
    assert.equal(canReadBox(db, a.id, box), false);
    assert.equal(canReadBox(db, b.id, box), true);
    assert.equal(canReadBox(db, a.id, `session:${a.id}`), true);
    assert.equal(canReadBox(db, a.id, `session:${b.id}`), false);
  },
);

test(
  "behaviour:RS-16 a worker calling session.takeover {role: orchestrator} is refused forbidden",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const w = await worker(h, orch.token);
    refused(
      await h.call("session.takeover", { role: "orchestrator" }, w.token),
      "forbidden",
    );
    assert.equal(leaseRow(h, "orchestrator").session, orch.session.id);
  },
);

test(
  "behaviour:RL-04 a job orchestrator of one job taking over another job's lease is refused forbidden",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const a = await jobOrchestrator(h);
    await h.ok("job.create", { id: "other", title: "Other job" });
    refused(
      await h.call(
        "session.takeover",
        { role: "job_orchestrator", job: "other" },
        a.token,
      ),
      "forbidden",
    );
    assert.equal(leaseRow(h, "job_orchestrator:other"), undefined);
  },
);

test(
  "api:C17 state.set: a worker session is refused 403; the orchestrator lease holder gets a 16-hex rev",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const w = await worker(h, orch.token);
    const text = "## In flight\n- node22: waiting on the runner image.\n";
    refused(await h.call("state.set", { text }, w.token), "forbidden");
    const ok = await h.ok("state.set", { text }, orch.token);
    assert.match(ok.rev, /^[0-9a-f]{16}$/);
    assert.equal(
      await fs.readFile(path.join(h.w.dataDir, "STATE.md"), "utf8"),
      text,
    );
    const changed = h.events().filter((e) => e.type === "state.changed");
    assert.deepEqual(changed.at(-1).data, { rev: ok.rev });
  },
);

test(
  "plan:SE-2-1 taking over a lease the caller already holds changes nothing",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const before = h.events().length;
    const res = await h.ok(
      "session.takeover",
      { role: "orchestrator" },
      orch.token,
    );
    assert.equal(res.lease.session, orch.session.id);
    assert.equal(h.events().length, before);
    assert.equal(h.plugins.params("whoami").length, 1);
  },
);

test(
  "plan:SE-2-2 takeover needs a session token, and a job for job_orchestrator",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    refused(
      await h.call("session.takeover", { role: "orchestrator" }),
      "forbidden",
    );
    const a = await jobOrchestrator(h);
    refused(
      await h.call("session.takeover", { role: "job_orchestrator" }, a.token),
      "usage",
    );
    const b = liveSession(h, "job_orchestrator", "nope");
    refused(
      await h.call(
        "session.takeover",
        { role: "job_orchestrator", job: "nope" },
        b.token,
      ),
      "not_found",
    );
  },
);

test(
  "plan:SE-2-3 state.set checks expect_rev and the 32 KiB limit; the user may call it, the file token may not",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const first = await h.ok("state.set", { text: "one\n" });
    const res = await h.call("state.set", {
      text: "two\n",
      expect_rev: "0000000000000000",
    });
    refused(res, "conflict");
    assert.equal(res.error.details.current_rev, first.rev);
    const second = await h.ok("state.set", {
      text: "two\n",
      expect_rev: first.rev,
    });
    assert.notEqual(second.rev, first.rev);
    refused(
      await h.call("state.set", { text: "x".repeat(32 * 1024 + 1) }),
      "invalid",
    );
    refused(
      await h.call("state.set", { text: "three\n" }, h.tokens.file),
      "forbidden",
    );
  },
);

test(
  "plan:SE-2-4 report_to names the role box, which follows the lease: after takeover the new holder reads it from acked_seq",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const a = await jobOrchestrator(h);
    const w = await worker(h, a.token);
    assert.equal(w.session.report_to, "role:job_orchestrator:node22");
    h.sessions.state.db
      .prepare("INSERT INTO acks (mailbox, acked_seq) VALUES (?, 7)")
      .run("role:job_orchestrator:node22");
    const b = liveSession(h, "job_orchestrator", "node22");
    const res = await h.ok(
      "session.takeover",
      { role: "job_orchestrator", job: "node22" },
      b.token,
    );
    assert.equal(res.acked_seq, 7);
    assert.equal(h.row(w.session.id).report_to, "role:job_orchestrator:node22");
    assert.equal(
      canReadBox(h.sessions.state.db, b.id, "role:job_orchestrator:node22"),
      true,
    );
  },
);

test(
  "plan:SE-2-5 leases have no expiry: a month later the holder still holds it",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    h.w.clock.advance(31 * 24 * 60 * 60 * 1000);
    assert.equal(leaseRow(h, "orchestrator").session, orch.session.id);
    const ok = await h.ok("state.set", { text: "still here\n" }, orch.token);
    assert.match(ok.rev, /^[0-9a-f]{16}$/);
  },
);

test(
  "behaviour:RL-01 role.show: a worker is refused another role; its own role starts with the Rules and has the brief path",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const core = await loadLayer(CORE);
    /** @type {any} */ (h.sessions).instructions = {
      resolution: resolveLayers([core]),
      core,
      configDir: h.w.configDir,
    };
    const orch = await h.orchestrator();
    const w = await worker(h, orch.token);
    refused(
      await h.call("role.show", { role: "orchestrator" }, w.token),
      "forbidden",
    );
    const shown = await h.ok("role.show", { role: "worker" }, w.token);
    assert.equal(shown.role, "worker");
    assert.match(shown.text, /^## Rules\n/);
    assert.match(shown.sha256, /^[0-9a-f]{64}$/);
    const brief = path.join(
      h.w.dataDir,
      "jobs",
      "node22",
      "runs",
      w.run,
      "brief.md",
    );
    assert.ok(shown.text.includes(`\nBrief: ${brief}\n`), shown.text);
    assert.ok(shown.text.includes(`\nSession: ${w.session.id}\n`));
    const user = await h.ok("role.show", { role: "orchestrator" });
    assert.match(user.text, /^## Rules\n/);
    assert.match(user.text, /\nLease: /);
  },
);

test(
  "behaviour:RL-02 role.show: the worker footer has a Mode line only for an interactive run",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const core = await loadLayer(CORE);
    /** @type {any} */ (h.sessions).instructions = {
      resolution: resolveLayers([core]),
      core,
      configDir: h.w.configDir,
    };
    const orch = await h.orchestrator();
    const std = await worker(h, orch.token);
    const plain = await h.ok("role.show", { role: "worker" }, std.token);
    assert.ok(!/^Mode: /m.test(plain.text), plain.text);
    const run = (
      await h.ok("run.create", {
        job: "node22",
        brief: await fs.readFile(
          path.join(h.w.dataDir, "jobs", "node22", "runs", std.run, "brief.md"),
          "utf8",
        ),
        mode: "interactive",
      })
    ).run;
    await h.ok(
      "session.start",
      {
        role: "worker",
        job: "node22",
        run,
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
    const token = h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN;
    const shown = await h.ok("role.show", { role: "worker" }, token);
    assert.ok(shown.text.includes("\nMode: interactive\n"), shown.text);
    assert.match(shown.text, /## Interactive run/);
  },
);

test("plan:SE-2-6 the three SE-2 commands are no longer stubs", () => {
  for (const name of ["session.takeover", "role.show", "state.set"]) {
    assert.ok(!NOT_IMPLEMENTED.includes(name), name);
  }
});

test(
  "plan:WT-1-4 after a takeover the previous orchestrator is shown superseded, not live, until it takes the lease back",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const a = await h.orchestrator();
    const b = liveSession(h, "orchestrator", null);
    await h.ok("session.takeover", { role: "orchestrator" }, b.token);
    // In its host the old session is still running.
    assert.equal(h.row(a.session.id).state, "live");
    const shown = await h.ok("session.list", { role: "orchestrator" });
    const byId = Object.fromEntries(
      shown.items.map((/** @type {any} */ s) => [s.id, s.state]),
    );
    assert.deepEqual(byId, { [a.session.id]: "superseded", [b.id]: "live" });
    const live = await h.ok("session.list", {
      role: "orchestrator",
      state: ["live"],
    });
    assert.deepEqual(
      live.items.map((/** @type {any} */ s) => s.id),
      [b.id],
    );
    // The old session's token still works; taking the lease back clears it.
    await h.ok("session.takeover", { role: "orchestrator" }, a.token);
    const again = await h.ok("session.list", { role: "orchestrator" });
    const states = Object.fromEntries(
      again.items.map((/** @type {any} */ s) => [s.id, s.state]),
    );
    assert.deepEqual(states, { [a.session.id]: "live", [b.id]: "superseded" });
  },
);

test(
  "behaviour:RS-30 a hand-started orchestrator registers with takeover while the lease is held: one call gives it a token and the lease",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const old = await h.orchestrator({ FAKE_SESSION: "o-1" });
    const oldRef = JSON.parse(h.row(old.session.id).host_ref);
    h.knows({ FAKE_SESSION: "o-2" }, "o-2");
    const before = h.rows().length;

    const plain = await h.call(
      "session.register",
      { role: "orchestrator", env: { FAKE_SESSION: "o-2" } },
      h.tokens.file,
    );
    refused(plain, "conflict");
    assert.equal(plain.error.details.holder, old.session.id);
    assert.match(
      plain.error.message,
      /plexus session register --role orchestrator --takeover/,
    );
    assert.equal(h.rows().length, before, "a refused register adds no session");

    const reg = await h.ok(
      "session.register",
      { role: "orchestrator", env: { FAKE_SESSION: "o-2" }, takeover: true },
      h.tokens.file,
    );
    assert.equal(reg.session.state, "live");
    assert.equal(reg.lease.role, "orchestrator");
    assert.equal(reg.lease.session, reg.session.id);
    assert.deepEqual(leaseRow(h, "orchestrator"), {
      role: "orchestrator",
      session: reg.session.id,
      previous: old.session.id,
    });
    assert.equal(h.row(old.session.id).state, "live");
    assert.equal(h.row(old.session.id).end_reason, "superseded");
    const notices = h.all(
      "SELECT kind, body FROM messages WHERE mailbox = ?",
      `session:${old.session.id}`,
    );
    assert.equal(notices.length, 1);
    assert.equal(notices[0].kind, "notice");
    assert.match(notices[0].body, /took over orchestrator/);
    assert.deepEqual(h.plugins.params("whoami").at(-1).takeover_of, oldRef);

    // The token is a coordinator's: takeover is a no-op, the role box and
    // STATE.md are its own now.
    const again = await h.ok(
      "session.takeover",
      { role: "orchestrator" },
      reg.token,
    );
    assert.equal(again.lease.session, reg.session.id);
    assert.equal(again.previous, old.session.id);
    await h.ok("mail.read", { box: "role:orchestrator" }, reg.token);
    await h.ok("state.set", { text: "# Hand-over\n" }, reg.token);
    refused(
      await h.call("mail.read", { box: "role:orchestrator" }, old.token),
      "forbidden",
    );
  },
);

test(
  "behaviour:RS-31 a hand-started job orchestrator registers with takeover while job_orchestrator:node22 is held; takeover with role worker is usage",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const a = await jobOrchestrator(h);
    h.knows({ FAKE_SESSION: "j-2" }, "j-2");

    const plain = await h.call(
      "session.register",
      {
        role: "job_orchestrator",
        job: "node22",
        env: { FAKE_SESSION: "j-2" },
      },
      h.tokens.file,
    );
    refused(plain, "conflict");
    assert.equal(plain.error.details.holder, a.id);
    assert.match(
      plain.error.message,
      /--role job_orchestrator --job node22 --takeover/,
    );

    const reg = await h.ok(
      "session.register",
      {
        role: "job_orchestrator",
        job: "node22",
        env: { FAKE_SESSION: "j-2" },
        takeover: true,
      },
      h.tokens.file,
    );
    assert.equal(reg.lease.role, "job_orchestrator:node22");
    assert.equal(reg.lease.session, reg.session.id);
    assert.equal(h.row(a.id).end_reason, "superseded");
    const notices = h.all(
      "SELECT kind FROM messages WHERE mailbox = ?",
      `session:${a.id}`,
    );
    assert.deepEqual(
      notices.map((n) => n.kind),
      ["notice"],
    );
    await h.ok("mail.read", { box: "role:job_orchestrator:node22" }, reg.token);

    h.knows({ FAKE_SESSION: "w-9" }, "w-9");
    refused(
      await h.call(
        "session.register",
        {
          role: "worker",
          job: "node22",
          run: await h.plannedRun(),
          env: { FAKE_SESSION: "w-9" },
          takeover: true,
        },
        h.tokens.file,
      ),
      "usage",
    );
  },
);
