// SE-1a: the session registry, first part (api `commands/sessions.md`,
// behaviour `runs-sessions.md` and `auth.md`, plugin `host.md` 1 to 3).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { assembleRole } from "../../../src/core/assembler/index.js";
import { sha256Hex } from "../../../src/core/auth/tokens.js";
import { expireStarting } from "../../../src/core/sessions/index.js";
import { runCli } from "../../../src/front/cli/index.js";
import { createHttpHandler } from "../../../src/front/http/index.js";
import { runMcp } from "../../../src/front/mcp/index.js";
import { startTestServer } from "../../helpers/index.js";
import { LOADED } from "../registry/harness.js";
import { BRIEF, OPTS, openSessionsHarness } from "./harness.js";

const SESSION_KEYS = Object.keys(
  /** @type {any} */ (LOADED.registry.$defs).Session.properties,
).sort();

/** @param {any} res @param {string} code @param {number} [status] */
function refused(res, code, status) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
  if (status !== undefined) assert.equal(res.status, status);
}

/** @param {any} s */
function isSession(s) {
  assert.deepEqual(Object.keys(s).sort(), SESSION_KEYS);
}

/** @param {any} h */
const workPath = (h) => path.resolve(h.w.dataDir, "..", "work");

/**
 * Starts a worker for a new planned run as the registered orchestrator.
 * @param {any} h
 * @param {Record<string, unknown>} [extra]
 */
async function startWorker(h, extra = {}) {
  const orch = await h.orchestrator();
  const run = await h.plannedRun();
  const res = await h.call(
    "session.start",
    {
      role: "worker",
      job: "node22",
      run,
      placement: { kind: "folder", path: workPath(h) },
      ...extra,
    },
    orch.token,
  );
  return { orch, run, res };
}

/**
 * Asserts that no token appears in events, log lines or `extra`.
 * @param {any} h @param {string[]} tokens @param {unknown[]} [extra]
 */
function leaksNone(h, tokens, extra = []) {
  const text = JSON.stringify([
    h.events(),
    h.logged.map((/** @type {any} */ l) => [l.message, String(l.error)]),
    h.rows(),
    extra,
  ]);
  for (const t of tokens) assert.ok(!text.includes(t), "a token leaked");
}

test(
  "behaviour:RS-01 a cli start makes the session live with host_ref stored, the run running and PLEXUS_TOKEN in the spawn env",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { run, res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    const s = res.result.session;
    isSession(s);
    assert.equal(s.state, "live");
    assert.deepEqual(s.host_ref, {
      host: "fake",
      id: `h-${s.id}`,
      name: "node22-1",
    });
    assert.equal(res.result.host_call, null);
    assert.equal(res.result.instructions, null);
    const [spawn] = h.plugins.params("spawn");
    assert.match(spawn.env.PLEXUS_TOKEN, /^pxa_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(Object.keys(spawn.env), ["PLEXUS_TOKEN"]);
    const record = await h.runJson(run);
    assert.equal(record.status, "running");
    assert.equal(record.session, s.id);
    assert.deepEqual(record.placement, { kind: "folder", path: workPath(h) });
    assert.equal(JSON.parse(h.row(s.id).host_ref).id, `h-${s.id}`);
  },
);

test(
  "api:SM1 a worker start for a planned run on a cli host: live, run running, parent = caller",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, run, res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    const s = res.result.session;
    assert.equal(s.state, "live");
    assert.equal(s.parent, orch.session.id);
    assert.equal(s.report_to, "role:orchestrator");
    assert.equal((await h.runJson(run)).status, "running");
    const types = h.events().map((e) => e.type);
    assert.ok(types.includes("session.started"));
    assert.ok(types.includes("run.status"));
  },
);

test(
  "behaviour:RS-02 a second worker for a running run is refused conflict",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { orch, run, res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    const again = await h.call(
      "session.start",
      {
        role: "worker",
        job: "node22",
        run,
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
    refused(again, "conflict");
    assert.equal(h.plugins.params("spawn").length, 1);
  },
);

test(
  "api:SM2 a worker start for a done run is refused conflict",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const run = await h.plannedRun();
    const rel = `jobs/node22/runs/${run}/run.json`;
    const record = JSON.parse(/** @type {string} */ (await h.w.read(rel)));
    await h.w.put(
      rel,
      `${JSON.stringify({ ...record, status: "done" }, null, 2)}\n`,
    );
    const res = await h.call("session.start", {
      role: "worker",
      job: "node22",
      run,
      placement: { kind: "folder", path: workPath(h) },
    });
    refused(res, "conflict");
    assert.equal(h.rows().length, 0);
  },
);

test(
  "behaviour:RS-03 a failed spawn ends the session spawn_failed, refuses its token and leaves the run planned",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, {
      host: {
        spawnFails: { ok: false, code: "invalid", reason: "bad folder" },
      },
    });
    const { run, res } = await startWorker(h);
    refused(res, "invalid");
    const [spawn] = h.plugins.params("spawn");
    const token = spawn.env.PLEXUS_TOKEN;
    const row = h.rows().find((r) => r.role === "worker");
    assert.equal(row.state, "ended");
    assert.equal(row.end_reason, "spawn_failed");
    refused(await h.call("auth.whoami", {}, token), "forbidden", 401);
    assert.equal((await h.runJson(run)).status, "planned");
  },
);

test(
  "behaviour:RS-04 an agent-tool start returns the host call, confirm makes it live, and an unconfirmed one ends after 10 minutes",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { spawn: "agent-tool" } });
    const { orch, run, res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    const s = res.result.session;
    assert.equal(s.state, "starting");
    assert.equal(res.result.host_call.tool, "Agent");
    assert.match(res.result.host_call.input.env.PLEXUS_TOKEN, /^pxa_/);
    assert.equal((await h.runJson(run)).status, "planned");

    const live = await h.ok(
      "session.confirm",
      { session: s.id.slice(-8), host_ref: { id: "w-77" } },
      orch.token,
    );
    isSession(live);
    assert.equal(live.state, "live");
    assert.equal(live.host_ref.id, "w-77");
    assert.equal((await h.runJson(run)).status, "running");

    // A second start that is never confirmed.
    const run2 = await h.plannedRun();
    const second = await h.ok(
      "session.start",
      {
        role: "worker",
        job: "node22",
        run: run2,
        placement: { kind: "folder", path: workPath(h) },
      },
      orch.token,
    );
    const token = h.plugins.params("spawn")[1].env.PLEXUS_TOKEN;
    h.w.clock.advance(9 * 60000);
    assert.equal(await expireStarting(h.sessions), 0);
    assert.equal(h.row(second.session.id).state, "starting");
    h.w.clock.advance(60000);
    assert.equal(await expireStarting(h.sessions), 1);
    const row = h.row(second.session.id);
    assert.equal(row.state, "ended");
    assert.equal(row.end_reason, "start_timeout");
    assert.equal((await h.runJson(run2)).status, "planned");
    refused(await h.call("auth.whoami", {}, token), "forbidden", 401);
    assert.equal(h.row(s.id).state, "live");
  },
);

test(
  "behaviour:RS-05 a none host refuses unsupported and writes no session",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { spawn: "none" } });
    const run = await h.plannedRun();
    const res = await h.call("session.start", {
      role: "worker",
      job: "node22",
      run,
      placement: { kind: "folder", path: workPath(h) },
    });
    refused(res, "unsupported");
    assert.equal(h.rows().length, 0);
    assert.equal(h.plugins.params("spawn").length, 0);
  },
);

test(
  "behaviour:RS-17 two registers with env the host recognises return the same session",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const first = await h.orchestrator();
    const second = await h.orchestrator();
    assert.equal(first.session.id, second.session.id);
    assert.equal(h.rows().length, 1);
  },
);

test(
  "behaviour:RS-18 register orchestrator while a live session holds the lease is refused conflict",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    await h.orchestrator({ FAKE_SESSION: "o-1" });
    h.knows({ FAKE_SESSION: "o-2" }, "o-2");
    const res = await h.call(
      "session.register",
      { role: "orchestrator", env: { FAKE_SESSION: "o-2" } },
      h.tokens.file,
    );
    refused(res, "conflict");
    assert.equal(h.rows().length, 1);
  },
);

test(
  "api:SM4 register orchestrator while another live session holds the lease: conflict (takeover is SE-2's)",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const held = await h.orchestrator({ FAKE_SESSION: "o-1" });
    assert.equal(held.lease.role, "orchestrator");
    assert.equal(held.lease.session, held.session.id);
    assert.equal(held.session.lease, "orchestrator");
    h.knows({ FAKE_SESSION: "o-2" }, "o-2");
    const res = await h.call(
      "session.register",
      { role: "orchestrator", env: { FAKE_SESSION: "o-2" } },
      h.tokens.file,
    );
    refused(res, "conflict");
    assert.equal(res.error.details.holder, held.session.id);
    assert.equal(h.rows().length, 1, "no session is registered");
    const leases = h.all("SELECT role, session FROM role_leases");
    assert.deepEqual(leases, [
      { role: "orchestrator", session: held.session.id },
    ]);
  },
);

test(
  "behaviour:RS-22 a spawn: user start returns instructions, and register {session} makes that session live",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { spawn: "user" } });
    const { run, res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.match(res.result.instructions, /Open a session named node22-1/);
    assert.equal(res.result.host_call, null);
    const id = res.result.session.id;
    assert.equal(res.result.session.state, "starting");

    h.knows({ FAKE_SESSION: "u-1" }, "u-1");
    const reg = await h.ok(
      "session.register",
      {
        role: "worker",
        job: "node22",
        run,
        session: id.slice(-8),
        env: { FAKE_SESSION: "u-1" },
      },
      h.tokens.file,
    );
    assert.equal(reg.session.id, id);
    assert.equal(reg.session.state, "live");
    assert.equal(reg.session.host_ref.id, "u-1");
    assert.equal((await h.runJson(run)).status, "running");
    const who = await h.ok("auth.whoami", {}, reg.token);
    assert.equal(who.session.id, id);
  },
);

test(
  "behaviour:AUTH-01 the spawn env token starts pxa_ and the server stores only its SHA-256",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    const token = h.plugins.params("spawn")[0].env.PLEXUS_TOKEN;
    assert.ok(token.startsWith("pxa_"));
    const row = h.row(res.result.session.id);
    assert.equal(row.token_sha256, sha256Hex(token));
    assert.ok(!JSON.stringify(h.rows()).includes(token));
  },
);

test(
  "behaviour:AUTH-05 a second register returns the same session; the second token works and the first is refused",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const first = await h.orchestrator();
    const second = await h.orchestrator();
    assert.equal(first.session.id, second.session.id);
    assert.notEqual(first.token, second.token);
    refused(await h.call("auth.whoami", {}, first.token), "forbidden", 401);
    assert.equal(
      (await h.ok("auth.whoami", {}, second.token)).session.id,
      first.session.id,
    );
  },
);

test(
  "api:C5 whoami with the PLEXUS_TOKEN host-fake received names worker W; the token is in no result, event or log",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    const token = h.plugins.params("spawn")[0].env.PLEXUS_TOKEN;
    const who = await h.ok("auth.whoami", {}, token);
    assert.equal(who.credential, "agent");
    isSession(who.session);
    assert.equal(who.session.id, res.result.session.id);
    assert.equal(who.session.role, "worker");
    leaksNone(h, [token], [res, who]);
  },
);

test(
  "api:C13 poll session P: job.log 403, inbox.add for its source succeeds, for another source 403",
  OPTS,
  async (t) => {
    /** @type {Map<string, string>} */
    const sources = new Map();
    const h = await openSessionsHarness(t, {
      pollSource: (id) => sources.get(id) ?? null,
    });
    const token = `pxa_${"P".repeat(43)}`;
    const id = h.idGen.next();
    h.w.state.db
      .prepare(
        `INSERT INTO sessions (id, role, name, host, runtime, report_to, credential, token_sha256, state, created_at)
       VALUES (?, 'poll', 'poll-pack-feed', 'host-fake', 'runtime-fake', 'user', 'agent', ?, 'live', 1)`,
      )
      .run(id, sha256Hex(token));
    sources.set(id, "pack/feed");
    refused(
      await h.call("job.log", { id: "node22", text: "hello" }, token),
      "forbidden",
      403,
    );
    const ok = await h.call(
      "inbox.add",
      { source: "pack/feed", key: "k1", title: "One" },
      token,
    );
    assert.equal(ok.ok, true, JSON.stringify(ok));
    refused(
      await h.call(
        "inbox.add",
        { source: "pack/other", key: "k1", title: "One" },
        token,
      ),
      "forbidden",
      403,
    );
  },
);

test(
  "api:C15 the agent file token calling session.done, session.takeover, state.set and inbox.add gets 403",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const calls = [
      ["session.done", {}],
      ["session.takeover", { role: "orchestrator" }],
      ["state.set", { text: "x" }],
      ["inbox.add", { source: "pack/feed", key: "k", title: "t" }],
    ];
    for (const [name, input] of calls) {
      refused(
        await h.call(String(name), input, h.tokens.file),
        "forbidden",
        403,
      );
    }
  },
);

test(
  "api:C16 register orchestrator with the file token returns a pxa_ token naming the session; a second register revokes it",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const first = await h.orchestrator();
    assert.match(first.token, /^pxa_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(first.environment, [`PLEXUS_TOKEN=${first.token}`]);
    isSession(first.session);
    assert.equal(first.session.role, "orchestrator");
    assert.equal(first.session.state, "live");
    assert.equal(first.session.report_to, "user");
    assert.equal(first.pid, null);
    const who = await h.ok("auth.whoami", {}, first.token);
    assert.equal(who.session.id, first.session.id);
    await h.orchestrator();
    refused(await h.call("auth.whoami", {}, first.token), "forbidden", 401);
    const started = h.events().filter((e) => e.type === "session.started");
    assert.equal(started.length, 1);
    assert.equal(started[0].actor, "agent");
    leaksNone(h, [first.token]);
  },
);

test(
  "api:SM8 the server passes the request's env and pids to whoami unchanged and returns the matched pid",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    h.knows({ ORCA_TERMINAL: "t-1" }, "t-1");
    const res = await h.ok(
      "session.register",
      { role: "orchestrator", env: { ORCA_TERMINAL: "t-1" }, pids: [4241, 1] },
      h.tokens.file,
    );
    const [who] = h.plugins.params("whoami");
    assert.deepEqual(who, { env: { ORCA_TERMINAL: "t-1" }, pids: [4241, 1] });
    assert.equal(res.pid, 4241);
  },
);

test(
  "behaviour:RS-23 a registered hand-started orchestrator: later CLI and MCP calls act as it, the cache is owner-only, another host session falls back to the file token",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, {
      handlers: {
        "host.status": () => ({
          host: "host-fake",
          runtime: "runtime-fake",
          capabilities: {
            spawn: "cli",
            wake: "live",
            completion_push: false,
            whoami_env: ["FAKE_SESSION"],
          },
          state: "ready",
        }),
      },
    });
    h.knows({ FAKE_SESSION: "o-1" }, "o-1");
    const VERSION = "1.0.0";
    const PID = 48211;
    const started = "2027-03-03T08:59:58+00:00";
    const handler = createHttpHandler({
      invoke: h.invoke,
      registry: LOADED,
      credentials: h.auth.credentials,
      ids: () => h.idGen.next(),
      rev: () => h.w.state.storeRev(),
      health: { version: VERSION, api: 1, pid: PID, started },
      log: () => {},
    });
    const srv = await startTestServer(handler, t);
    await fs.mkdir(path.join(h.w.dataDir, ".plexus"), { recursive: true });
    await fs.writeFile(
      path.join(h.w.dataDir, ".plexus", "server.json"),
      JSON.stringify({
        pid: PID,
        port: srv.port,
        version: VERSION,
        api: 1,
        format_version: 1,
        started,
      }),
    );
    const root = path.dirname(h.w.dataDir);
    const cache = path.join(root, "cache");
    const home = path.join(root, "home");
    await fs.mkdir(home, { recursive: true });

    /** @param {string[]} argv @param {Record<string, string>} extra */
    const cli = async (argv, extra) => {
      let stdout = "";
      let stderr = "";
      const code = await runCli(argv, {
        env: {
          PLEXUS_DATA: h.w.dataDir,
          PLEXUS_CONFIG_DIR: h.w.configDir,
          XDG_CACHE_HOME: cache,
          ...extra,
        },
        cwd: root,
        homedir: home,
        platform: "linux",
        version: VERSION,
        ids: () => h.idGen.next(),
        ancestorPids: async () => [4242, 4241, 1],
        readStdin: async () => "",
        stdout: { write: (/** @type {string} */ s) => (stdout += s) },
        stderr: { write: (/** @type {string} */ s) => (stderr += s) },
      });
      return { code, stdout, stderr };
    };

    const reg = await cli(
      ["--json", "session", "register", "--role", "orchestrator"],
      {
        FAKE_SESSION: "o-1",
      },
    );
    assert.equal(reg.code, 0, reg.stderr);
    const id = JSON.parse(reg.stdout).result.session.id;

    const who = await cli(["--json", "auth", "whoami"], {
      FAKE_SESSION: "o-1",
    });
    assert.equal(who.code, 0, who.stderr);
    assert.equal(JSON.parse(who.stdout).result.session.id, id);

    const other = await cli(["--json", "auth", "whoami"], {
      FAKE_SESSION: "o-2",
    });
    assert.equal(other.code, 0, other.stderr);
    assert.equal(JSON.parse(other.stdout).result.session, null);

    const dir = path.join(cache, "plexus", "sessions");
    const [name] = await fs.readdir(dir);
    if (process.platform !== "win32") {
      assert.equal((await fs.stat(path.join(dir, name))).mode & 0o777, 0o600);
    }

    // The MCP server of the same host session.
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    stdout.setEncoding("utf8");
    let out = "";
    /** @type {(v: any) => void} */
    let resolve = () => {};
    const reply = new Promise((r) => {
      resolve = r;
    });
    stdout.on("data", (chunk) => {
      out += chunk;
      const nl = out.indexOf("\n");
      if (nl >= 0) resolve(JSON.parse(out.slice(0, nl)));
    });
    runMcp({
      env: {
        PLEXUS_DATA: h.w.dataDir,
        XDG_CACHE_HOME: cache,
        FAKE_SESSION: "o-1",
      },
      platform: "linux",
      home,
      ancestors: [4242, 4241, 1],
      version: VERSION,
      stdin,
      stdout,
      stderr,
    });
    t.after(() => stdin.end());
    stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "plexus_auth_whoami", arguments: {} },
      })}\n`,
    );
    const msg = await reply;
    assert.equal(msg.result.isError, false, JSON.stringify(msg));
    assert.equal(JSON.parse(msg.result.content[0].text).session.id, id);
  },
);

test(
  "plan:SE-1a-1 without permission files nothing is spawned; with them, they reach the runtime launch and the host spawn",
  OPTS,
  async (t) => {
    for (const permissionsFor of [
      null,
      async () => {
        throw new Error("no permission files");
      },
    ]) {
      const h = await openSessionsHarness(t, { permissionsFor });
      const { res } = await startWorker(h);
      refused(res, "unavailable");
      assert.equal(h.plugins.params("spawn").length, 0);
      assert.equal(h.rows().filter((r) => r.role === "worker").length, 0);
    }

    const agent = await openSessionsHarness(t);
    assert.equal((await startWorker(agent)).res.ok, true);
    assert.deepEqual(agent.permissionCalls, [
      { runtime: "runtime-fake", role: "worker" },
    ]);
    const [spawn] = agent.plugins.params("spawn");
    assert.deepEqual(spawn.folder_files, [
      { path: ".fake/settings.json", content: '{"role":"worker"}' },
    ]);
    assert.deepEqual(spawn.runtime, { name: "fake", model: "model-default" });
    assert.equal(agent.plugins.params("launch").length, 0);

    const argv = await openSessionsHarness(t, {
      host: { runtime_launch: "argv" },
    });
    assert.equal((await startWorker(argv)).res.ok, true);
    const [launch] = argv.plugins.params("launch");
    assert.equal(launch.role, "worker");
    assert.equal(launch.interactive, true);
    assert.equal(launch.model, "model-default");
    assert.deepEqual(launch.permission_argv, [
      "--settings",
      "/perm/worker.json",
    ]);
    const [spawn2] = argv.plugins.params("spawn");
    assert.deepEqual(spawn2.runtime, {
      name: "fake",
      model: "model-default",
      argv: ["fake-agent", "--settings", "/perm/worker.json"],
      env: { FAKE_HARNESS: "1" },
    });
    assert.equal(spawn2.folder_files, undefined);
  },
);

test(
  "plan:SE-1a-2 the start prompt is the role's prompts.md section plus the caller's prompt; name, tier and model defaults",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { run, res } = await startWorker(h, { prompt: "Be quick." });
    assert.equal(res.ok, true, JSON.stringify(res));
    const [spawn] = h.plugins.params("spawn");
    const brief = path.join(
      h.w.dataDir,
      "jobs",
      "node22",
      "runs",
      run,
      "brief.md",
    );
    assert.equal(
      spawn.prompt,
      `Run \`plexus role worker\`, then do the brief at ${brief}\n\nBe quick.`,
    );
    assert.equal(spawn.name, "node22-1");
    assert.equal(spawn.role, "worker");
    assert.equal(spawn.keep_open, false);
    assert.deepEqual(spawn.placement, { kind: "folder", path: workPath(h) });
    assert.deepEqual(h.plugins.params("model"), [{ tier: "default" }]);
    const s = res.result.session;
    assert.equal(s.model, "model-default");
    assert.equal(s.tier, "default");
    assert.equal(s.runtime, "runtime-fake");
    assert.equal(s.host, "host-fake");
    assert.equal(s.cwd, workPath(h));
    // The parent's host ref is passed to the host.
    assert.equal(spawn.parent.id, "o-1");
  },
);

test(
  "plan:SE-1a-3 a job orchestrator start takes its lease when live, and a second start while it is live is refused conflict",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const input = {
      role: "job_orchestrator",
      job: "node22",
      placement: { kind: "folder", path: workPath(h) },
    };
    const first = await h.ok("session.start", input, orch.token);
    assert.equal(first.session.name, "node22");
    assert.equal(first.session.lease, "job_orchestrator:node22");
    assert.deepEqual(
      h.all(
        "SELECT role, session FROM role_leases WHERE role <> 'orchestrator'",
      ),
      [{ role: "job_orchestrator:node22", session: first.session.id }],
    );
    const [spawn] = h.plugins.params("spawn");
    assert.equal(
      spawn.prompt,
      "Run `plexus role job_orchestrator --job node22`, then follow it.",
    );
    const changed = h.events().filter((e) => e.type === "lease.changed");
    assert.deepEqual(changed.at(-1).data, {
      role: "job_orchestrator:node22",
      from_session: null,
      to_session: first.session.id,
    });
    refused(await h.call("session.start", input, orch.token), "conflict");
  },
);

test(
  "plan:SE-1a-4 session.start and session.confirm refusals",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { spawn: "agent-tool" } });
    const run = await h.plannedRun();
    const folder = { kind: "folder", path: workPath(h) };
    refused(
      await h.call("session.start", {
        role: "worker",
        job: "node22",
        placement: folder,
      }),
      "usage",
    );
    refused(
      await h.call("session.start", {
        role: "worker",
        job: "nope",
        run,
        placement: folder,
      }),
      "not_found",
    );
    refused(
      await h.call("session.start", {
        role: "worker",
        job: "node22",
        run: "99",
        placement: folder,
      }),
      "not_found",
    );
    refused(
      await h.call("session.start", {
        role: "worker",
        job: "node22",
        run,
        placement: { kind: "folder", path: "relative/path" },
      }),
      "invalid",
    );
    refused(
      await h.call("session.start", {
        role: "worker",
        job: "node22",
        run,
        placement: { kind: "new_worktree", repo: workPath(h) },
      }),
      "invalid",
    );
    refused(
      await h.call(
        "session.start",
        {
          role: "worker",
          job: "node22",
          run,
          placement: folder,
        },
        "x".repeat(4),
      ),
      "forbidden",
    );

    const started = await h.ok("session.start", {
      role: "worker",
      job: "node22",
      run,
      placement: folder,
    });
    const id = started.session.id;
    // An agent that is not the parent may not confirm.
    const other = await h.orchestrator();
    refused(
      await h.call(
        "session.confirm",
        { session: id, host_ref: { id: "w-1" } },
        other.token,
      ),
      "forbidden",
    );
    refused(
      await h.call("session.confirm", {
        session: "ZZZZZZZZ",
        host_ref: { id: "w-1" },
      }),
      "not_found",
    );
    const live = await h.ok("session.confirm", {
      session: id,
      host_ref: { id: "w-1" },
    });
    assert.equal(live.state, "live");
    // A repeat with the same ref changes nothing; another ref is a conflict.
    assert.equal(
      (await h.ok("session.confirm", { session: id, host_ref: { id: "w-1" } }))
        .state,
      "live",
    );
    refused(
      await h.call("session.confirm", { session: id, host_ref: { id: "w-2" } }),
      "conflict",
    );

    h.host.down = {
      ok: false,
      code: "disabled",
      reason: "plugin host-fake is disabled",
    };
    const run2 = await h.plannedRun();
    refused(
      await h.call("session.start", {
        role: "worker",
        job: "node22",
        run: run2,
        placement: folder,
      }),
      "unavailable",
    );
  },
);

test(
  "plan:SE-1a-5 session.register refusals: a session token, an unknown role, and a caller the host does not know",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    refused(
      await h.call(
        "session.register",
        { role: "orchestrator", env: { FAKE_SESSION: "o-1" } },
        orch.token,
      ),
      "forbidden",
    );
    // A host session matching no recorded session, so none is adopted
    // (SCR-061).
    h.knows({ FAKE_SESSION: "r-1" }, "r-1");
    refused(
      await h.call(
        "session.register",
        { role: "reviewer", env: { FAKE_SESSION: "r-1" } },
        h.tokens.file,
      ),
      "usage",
    );
    refused(
      await h.call(
        "session.register",
        {
          role: "job_orchestrator",
          job: "node22",
          env: { FAKE_SESSION: "nobody" },
        },
        h.tokens.file,
      ),
      "unsupported",
    );
    refused(
      await h.call(
        "session.register",
        {
          role: "worker",
          job: "node22",
          run: "77",
          env: { FAKE_SESSION: "o-1" },
        },
        h.tokens.file,
      ),
      "not_found",
    );
  },
);

test("plan:SE-1a-6 assembleRole takes footer values only, not pre-rendered lines", () => {
  assert.throws(
    () =>
      assembleRole(
        /** @type {any} */ ({
          resolution: { fragments: [], roles: new Map() },
          core: { fragments: [], protected: [] },
          role: "worker",
          footer: ["Session: x"],
        }),
      ),
    TypeError,
  );
});

void BRIEF;

test(
  "plan:FU-10-2 session.start passes the runtime's describe capabilities.agent to the host spawn as runtime.agent",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, { host: { agent: "fakey" } });
    const { res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    const [spawn] = h.plugins.params("spawn");
    assert.deepEqual(spawn.runtime, {
      name: "fake",
      agent: "fakey",
      model: "model-default",
    });
  },
);

test(
  "plan:FU-10-3 auth.whoami shows the session's times in settings.timezone, as the session commands do",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    h.settings.timezone = "Pacific/Auckland";
    const { res } = await startWorker(h);
    assert.equal(res.ok, true, JSON.stringify(res));
    const token = h.plugins.params("spawn")[0].env.PLEXUS_TOKEN;
    const who = await h.ok("auth.whoami", {}, token);
    assert.match(res.result.session.started, /\+1[23]:00$/);
    assert.equal(who.session.started, res.result.session.started);
  },
);

test(
  "plan:WT-1-2d a worker started with no placement runs in the workers folder beside the data folder, which Plexus creates",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const run = await h.plannedRun();
    const folder = path.join(path.dirname(h.w.dataDir), "workers");
    const res = await h.ok(
      "session.start",
      { role: "worker", job: "node22", run },
      orch.token,
    );
    assert.equal((await fs.stat(folder)).isDirectory(), true);
    const [spawn] = h.plugins.params("spawn");
    assert.deepEqual(spawn.placement, { kind: "folder", path: folder });
    assert.equal(res.session.cwd, folder);
    const record = JSON.parse(
      /** @type {string} */ (
        await h.w.read(`jobs/node22/runs/${run}/run.json`)
      ),
    );
    assert.deepEqual(record.placement, { kind: "folder", path: folder });
  },
);

test(
  "plan:WT-1-2e a placement inside another Plexus data folder, or in the orchestrator's folder, is refused invalid",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const orch = await h.orchestrator();
    const run = await h.plannedRun();
    const other = path.join(path.dirname(h.w.dataDir), "prototype-data");
    await fs.mkdir(path.join(other, ".plexus"), { recursive: true });
    await fs.mkdir(path.join(other, "jobs"), { recursive: true });
    const inside = path.join(other, "jobs", "j", "runs", "1", "work");
    for (const placement of [
      { kind: "worktree", path: inside },
      { kind: "folder", path: other },
      { kind: "new_worktree", repo: inside, branch: "b" },
      {
        kind: "folder",
        path: path.join(path.dirname(h.w.dataDir), "orchestrator"),
      },
    ]) {
      const res = await h.call(
        "session.start",
        { role: "worker", job: "node22", run, placement },
        orch.token,
      );
      refused(res, "invalid");
    }
    await assert.rejects(fs.stat(path.join(other, "jobs", "j")));
    assert.deepEqual(h.plugins.params("spawn"), []);
    // This server's own data folder is not another one.
    const own = await h.call(
      "session.start",
      {
        role: "worker",
        job: "node22",
        run,
        placement: { kind: "folder", path: h.w.dataDir },
      },
      orch.token,
    );
    assert.equal(own.ok, true, JSON.stringify(own));
  },
);
