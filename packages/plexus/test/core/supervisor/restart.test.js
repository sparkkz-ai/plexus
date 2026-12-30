import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import nodeTest from "node:test";
import { fileURLToPath } from "node:url";
import { validateEvent } from "../../../src/core/events/index.js";
import { compileCustomSchema } from "../../../src/core/schemas/index.js";
import {
  CRASH_WINDOW_MS,
  commandErrorFor,
  createPluginCommands,
  PluginCommandError,
  RESTART_MAX_MS,
  restartDelayMs,
} from "../../../src/core/supervisor/index.js";
import { fakeDef, scriptedDef, setup, sleep, waitFor } from "./harness.js";

// A fault in a plugin process fails its test instead of hanging the run.
const TEST_TIMEOUT_MS = 60000;
/** @param {string} name @param {(t: any) => any} fn */
const test = (name, fn) => nodeTest(name, { timeout: TEST_TIMEOUT_MS }, fn);

const TOKEN = "fake-token-5c1d";
const INTEGRATION = "integration-fake";
const HOST = "host-fake";
const CRASHING = { [INTEGRATION]: { crash_on: "refs.parse" } };

const REGISTRY = JSON.parse(
  fs.readFileSync(
    fileURLToPath(
      new URL("../../../src/core/registry/registry.json", import.meta.url),
    ),
    "utf8",
  ),
);
/** @param {string} name */
const resultValidator = (name) => {
  const cmd = REGISTRY.commands.find((/** @type {any} */ c) => c.name === name);
  return compileCustomSchema({ ...cmd.result, $defs: REGISTRY.$defs });
};

/** @param {any} t @param {Record<string, any>} [extra] */
const integration = (t, extra = {}) =>
  setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
    configs: CRASHING,
    ...extra,
  });

/** @param {any} h @param {Record<string, any>} [options] */
const commandsFor = (h, options = {}) =>
  createPluginCommands({ supervisor: h.supervisor, ...options });

/** @param {any} h */
const crash = async (h) => {
  const r = await h.supervisor.call(INTEGRATION, "refs.parse", {
    text: "FAKE-1",
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "crashed");
};

/** @param {any} h @param {string} [id] */
const starts = (h, id = INTEGRATION) =>
  h.states.filter(
    (/** @type {any} */ s) => s.plugin === id && s.state === "starting",
  ).length;

/** Advances to one millisecond before `ms`, then to `ms`; the restart is due exactly then. */
/** @param {any} h @param {number} ms */
const restartsAfter = async (h, ms) => {
  const before = starts(h);
  h.timers.advance(ms - 1);
  await sleep(30);
  assert.equal(starts(h), before, `no restart before ${ms} ms`);
  h.timers.advance(1);
  assert.equal(starts(h), before + 1, `restart at ${ms} ms`);
  await waitFor(
    () => h.supervisor.state(INTEGRATION).state === "ready",
    "the restarted plugin to be ready",
  );
};

/** @param {any} h @param {string} [id] */
const pluginEvents = (h, id = INTEGRATION) =>
  h.events
    .filter(
      (/** @type {any} */ e) =>
        e.type === "plugin.state" && e.data.plugin === id,
    )
    .map((/** @type {any} */ e) => e.data);

/** @param {any} h @param {string} id */
const listed = async (h, id) => {
  const out = await commandsFor(h)["plugin.list"]({});
  return out.plugins.find((/** @type {any} */ p) => p.id === id);
};

/**
 * @param {() => Promise<unknown>} fn @param {string} code
 * @returns {Promise<PluginCommandError>}
 */
const rejectsWith = async (fn, code) => {
  /** @type {any} */
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof PluginCommandError, "a PluginCommandError");
  assert.equal(caught.code, code);
  return caught;
};

test("kit:S1 a fake that exits mid-call fails the call with crashed and is restarted after 1 s", async (t) => {
  const h = await integration(t);
  await h.supervisor.start(INTEGRATION);
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");

  await crash(h);
  assert.equal(h.crashes.length, 1);
  assert.equal(h.supervisor.state(INTEGRATION).state, "failed");
  await restartsAfter(h, 1000);

  const calls = h.calls(INTEGRATION).map((/** @type {any} */ c) => c.method);
  assert.equal(calls.filter((m) => m === "init").length, 2);
  assert.deepEqual(
    pluginEvents(h).map((e) => e.state),
    ["crashed", "restarted"],
  );
});

test("kit:S2 restart delays double, the third crash in 10 minutes disables, plugin.restart clears the count", async (t) => {
  const h = await integration(t);
  const commands = commandsFor(h);
  await h.supervisor.start(INTEGRATION);

  await crash(h);
  await restartsAfter(h, 1000);
  await crash(h);
  await restartsAfter(h, 2000);
  assert.equal((await listed(h, INTEGRATION)).crashes_10m, 2);

  const restarted = await commands["plugin.restart"]({ id: INTEGRATION });
  assert.equal(restarted.state, "ready");
  assert.equal(restarted.crashes_10m, 0);

  // Two crashes after the clear restart after 1 s and 2 s again: the count
  // restarted from zero, so neither of them is a third crash.
  await crash(h);
  await restartsAfter(h, 1000);
  await crash(h);
  await restartsAfter(h, 2000);
  await crash(h);
  assert.equal(h.supervisor.state(INTEGRATION).state, "disabled");
  const before = starts(h);
  h.timers.advance(RESTART_MAX_MS * 2);
  await sleep(30);
  assert.equal(starts(h), before, "a disabled plugin is not restarted");
  const info = await listed(h, INTEGRATION);
  assert.equal(info.state, "disabled");
  assert.equal(info.crashes_10m, 3);
  assert.deepEqual(
    pluginEvents(h)
      .map((e) => e.state)
      .slice(-2),
    ["crashed", "disabled"],
  );
  await rejectsWith(
    () => commands["plugin.restart"]({ id: INTEGRATION }),
    "conflict",
  );

  // The doubling, to its ceiling.
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8, 20].map(restartDelayMs),
    [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000],
  );
});

test("kit:S4 a fake reporting protocol 2 is disabled; the server still starts and doctor reports it", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration"), fakeDef("host")],
    secrets: { token: TOKEN },
  });
  // The fake reads its saved config at start (contract-tests.md 6, SCR-024).
  fs.mkdirSync(h.pluginDir(INTEGRATION), { recursive: true });
  fs.writeFileSync(
    path.join(h.pluginDir(INTEGRATION), "config.json"),
    `${JSON.stringify({ protocol: 2 })}\n`,
  );
  await h.supervisor.startAll();
  assert.deepEqual(h.supervisor.state(INTEGRATION), {
    state: "disabled",
    reason: "protocol_mismatch",
  });
  assert.equal(h.supervisor.state(HOST).state, "ready");
  assert.ok(
    !h.calls(INTEGRATION).some((/** @type {any} */ c) => c.method === "init"),
    "no init after a protocol mismatch",
  );
  assert.deepEqual(pluginEvents(h), [
    { plugin: INTEGRATION, state: "disabled", reason: "protocol_mismatch" },
  ]);
  const info = await listed(h, INTEGRATION);
  assert.equal(info.protocol, 2);
  assert.equal(info.state, "disabled");

  const findings = h.supervisor.doctorFindings();
  const protocol = findings.filter(
    (/** @type {any} */ f) => f.check === "plugin_protocol",
  );
  assert.equal(protocol.length, 1);
  assert.equal(protocol[0].severity, "error");
  assert.equal(protocol[0].fix, `Update plugin ${INTEGRATION}`);
  assert.match(protocol[0].message, /integration-fake/);
  assert.ok(
    !findings.some((/** @type {any} */ f) => f.message.includes(HOST)),
    "no finding for the ready plugin",
  );

  const err = await rejectsWith(
    () => commandsFor(h)["plugin.enable"]({ id: INTEGRATION }),
    "unavailable",
  );
  assert.equal(typeof err.message, "string");
  assert.deepEqual(h.supervisor.state(INTEGRATION), {
    state: "disabled",
    reason: "protocol_mismatch",
  });
});

test("plan:PS-5b-1 backoff sequence: 1 s doubling to 60 s across crashes outside the window", async (t) => {
  const h = await integration(t);
  await h.supervisor.start(INTEGRATION);
  for (const ms of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
    await crash(h);
    assert.equal((await listed(h, INTEGRATION)).crashes_10m, 1);
    await restartsAfter(h, ms);
    h.timers.advance(CRASH_WINDOW_MS + 60000);
  }
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");
});

test("plan:PS-5b-2 a crash older than 10 minutes leaves the window", async (t) => {
  const h = await integration(t);
  await h.supervisor.start(INTEGRATION);
  const t0 = h.clock.nowMs();
  await crash(h);
  await restartsAfter(h, 1000);
  await crash(h);
  await restartsAfter(h, 2000);
  h.timers.advance(t0 + CRASH_WINDOW_MS + 1 - h.clock.nowMs());
  await crash(h);
  assert.equal(h.supervisor.state(INTEGRATION).state, "failed");
  assert.equal((await listed(h, INTEGRATION)).crashes_10m, 2);
  await restartsAfter(h, 4000);
});

test("plan:PS-5b-3 plugin.restart cancels a pending restart and clears the count", async (t) => {
  const h = await integration(t);
  const commands = commandsFor(h);
  await h.supervisor.start(INTEGRATION);
  await crash(h);
  await restartsAfter(h, 1000);
  await crash(h);
  // The 2 s restart is pending; plugin.restart runs the start sequence now.
  const before = starts(h);
  const out = await commands["plugin.restart"]({ id: INTEGRATION });
  assert.equal(out.state, "ready");
  assert.equal(out.crashes_10m, 0);
  assert.equal(starts(h), before + 1);
  h.timers.advance(5000);
  await sleep(30);
  assert.equal(starts(h), before + 1, "the pending restart was cancelled");
  assert.equal(pluginEvents(h).at(-1)?.state, "restarted");

  await crash(h);
  await restartsAfter(h, 1000);
});

test("plan:PS-5b-4 each crash is one plugin.state event with state crashed", async (t) => {
  const h = await integration(t);
  await h.supervisor.start(INTEGRATION);
  await crash(h);
  await restartsAfter(h, 1000);
  await crash(h);
  await restartsAfter(h, 2000);
  await crash(h);
  const events = pluginEvents(h);
  assert.deepEqual(
    events.map((e) => e.state),
    ["crashed", "restarted", "crashed", "restarted", "crashed", "disabled"],
  );
  assert.equal(h.crashes.length, 3);
  for (const e of h.events) {
    assert.equal(e.type, "plugin.state");
    validateEvent({ type: e.type, actor: "server", data: e.data });
  }
  const finding = h.supervisor
    .doctorFindings()
    .find((/** @type {any} */ f) => f.check === "plugin_state");
  assert.ok(finding, "a plugin_state finding");
  assert.equal(finding.severity, "error");
  assert.equal(finding.fix, `plexus plugin enable ${INTEGRATION}`);
});

test("plan:PS-5b-5 the doctor finding for a crashed plugin carries its last 20 stderr lines", async (t) => {
  const h = await integration(t);
  await h.supervisor.start(INTEGRATION);
  await crash(h);
  const finding = h.supervisor
    .doctorFindings()
    .find((/** @type {any} */ f) => f.check === "plugin_state");
  assert.ok(finding, "a plugin_state finding while failed after a crash");
  assert.equal(finding.fix, `plexus plugin restart ${INTEGRATION}`);
  const tail = h.supervisor.crashStderr(INTEGRATION);
  assert.ok(Array.isArray(tail));
  assert.ok(tail.length <= 20);
  for (const line of tail) assert.ok(finding.message.includes(line));
});

test("plan:PS-5b-10 the plugin_state finding holds the stderr lines written before the crash", async (t) => {
  const h = await setup(t, { plugins: [scriptedDef()] });
  const id = "integration-scripted";
  await h.supervisor.start(id);
  // The scripted plugin logs its pid at start and answers refs.get with an
  // id the server never sent: a crash.
  const r = await h.supervisor.call(id, "refs.get", { refs: [] });
  assert.equal(r.code, "crashed");
  const tail = h.supervisor.crashStderr(id);
  assert.ok(
    tail.some((line) => /^pid \d+$/.test(line)),
    "the start line is in the tail",
  );
  const finding = h.supervisor
    .doctorFindings()
    .find((/** @type {any} */ f) => f.check === "plugin_state");
  assert.ok(finding);
  for (const line of tail) assert.ok(finding.message.includes(line));
});

test("plan:PS-5b-6 plugin.list results match the registry schema", async (t) => {
  const h = await setup(t, {
    plugins: [
      fakeDef("integration", { package: "fake-pack", version: "1.2.3" }),
      fakeDef("host"),
    ],
    secrets: { token: TOKEN },
  });
  const commands = commandsFor(h);
  const check = resultValidator("plugin.list");
  const before = await commands["plugin.list"]({});
  assert.deepEqual(check(before).errors, []);
  assert.deepEqual(
    before.plugins.map((/** @type {any} */ p) => [p.id, p.state, p.protocol]),
    [
      [INTEGRATION, "stopped", null],
      [HOST, "stopped", null],
    ],
  );
  await h.supervisor.startAll();
  const after = await commands["plugin.list"]({});
  assert.deepEqual(check(after).errors, []);
  assert.deepEqual(after.plugins[0], {
    id: INTEGRATION,
    interface: "integration",
    package: "fake-pack",
    version: "0.1.0",
    protocol: 1,
    state: "ready",
    crashes_10m: 0,
    last_error: null,
    problems: [],
  });
  assert.equal(after.plugins[1].package, HOST);
});

test("plan:PS-5b-7 plugin.enable, plugin.disable and plugin.restart: results and errors", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration"), fakeDef("host")],
    secrets: { token: TOKEN },
  });
  const commands = commandsFor(h, {
    isSelected: (/** @type {string} */ id) => id === HOST,
  });
  const pluginResult = resultValidator("plugin.enable");
  await h.supervisor.startAll();

  for (const name of ["plugin.enable", "plugin.disable", "plugin.restart"]) {
    await rejectsWith(
      () => /** @type {any} */ (commands)[name]({ id: "integration-nope" }),
      "not_found",
    );
  }
  await rejectsWith(() => commands["plugin.disable"]({ id: HOST }), "conflict");
  assert.equal(h.supervisor.state(HOST).state, "ready");

  const disabled = await commands["plugin.disable"]({ id: INTEGRATION });
  assert.deepEqual(pluginResult(disabled).errors, []);
  assert.equal(disabled.state, "disabled");
  assert.equal(
    (await h.supervisor.call(INTEGRATION, "refs.parse", { text: "x" })).code,
    "disabled",
  );
  const again = await commands["plugin.disable"]({ id: INTEGRATION });
  assert.equal(again.state, "disabled");
  assert.deepEqual(
    pluginEvents(h).map((e) => e.state),
    ["disabled"],
    "disabling twice records one event",
  );
  await rejectsWith(
    () => commands["plugin.restart"]({ id: INTEGRATION }),
    "conflict",
  );

  const enabled = await commands["plugin.enable"]({ id: INTEGRATION });
  assert.deepEqual(pluginResult(enabled).errors, []);
  assert.equal(enabled.state, "ready");
  assert.equal(pluginEvents(h).at(-1)?.state, "enabled");
  const enabledAgain = await commands["plugin.enable"]({ id: INTEGRATION });
  assert.equal(enabledAgain.state, "ready");

  const restarted = await commands["plugin.restart"]({ id: INTEGRATION });
  assert.deepEqual(pluginResult(restarted).errors, []);
  assert.equal(restarted.state, "ready");
  assert.equal(pluginEvents(h).at(-1)?.state, "restarted");
});

test("plan:PS-5b-8 plugin.enable with an invalid config is invalid; a failed start is unavailable", async (t) => {
  let valid = true;
  const h = await setup(t, {
    plugins: [fakeDef("integration"), fakeDef("host")],
    secrets: { token: TOKEN },
    configs: { [HOST]: { fail: { init: "internal" } } },
    validateConfig: (id) =>
      id === INTEGRATION && !valid ? "repos must be an array" : null,
  });
  const commands = commandsFor(h);
  valid = false;
  const err = await rejectsWith(
    () => commands["plugin.enable"]({ id: INTEGRATION }),
    "invalid",
  );
  assert.ok(Array.isArray(err.details.errors));
  assert.equal(err.details.errors.length, 1);
  assert.equal(err.details.errors[0].message, "repos must be an array");
  assert.equal(typeof err.details.errors[0].path, "string");
  assert.deepEqual(h.supervisor.state(INTEGRATION), {
    state: "failed",
    reason: "config_invalid",
  });
  valid = true;
  assert.equal(
    (await commands["plugin.enable"]({ id: INTEGRATION })).state,
    "ready",
  );

  await h.supervisor.start(HOST);
  assert.deepEqual(h.supervisor.state(HOST), {
    state: "failed",
    reason: "init:internal",
  });
  const failed = await rejectsWith(
    () => commands["plugin.restart"]({ id: HOST }),
    "unavailable",
  );
  assert.deepEqual(failed.details, {
    state: "failed",
    state_reason: "init:internal",
  });
  const why = "init:internal: fail configured for init";
  assert.equal((await listed(h, HOST)).last_error, why);
  assert.deepEqual(h.supervisor.doctorFindings(), [
    {
      check: "plugin_state",
      severity: "error",
      message: `Plugin ${HOST} did not start: ${why}`,
      fix: `plexus plugin restart ${HOST}`,
    },
  ]);
});

test("plugins:problems-01 problems from init and poll are listed and in doctor until a later poll leaves them out", async (t) => {
  const id = "integration-scripted";
  const h = await setup(t, {
    plugins: [scriptedDef()],
    configs: { [id]: { problems: ["one: sign in"] } },
  });
  const check = resultValidator("plugin.list");
  const problems = async () => {
    const list = await commandsFor(h)["plugin.list"]({});
    assert.deepEqual(check(list).errors, []);
    return list.plugins[0].problems;
  };
  await h.supervisor.start(id);
  assert.equal(h.supervisor.state(id).state, "ready");
  assert.deepEqual(await problems(), ["one: sign in"]);
  const [finding] = h.supervisor.doctorFindings();
  assert.equal(finding.severity, "warn");
  assert.equal(finding.message, `Plugin ${id}: one: sign in`);

  const poll = (/** @type {any} */ config) =>
    h.supervisor.call(id, "poll", { config, cursor: null, jobs: [] });
  await poll({ problems: ["two: sign in", 7] });
  assert.deepEqual(await problems(), ["two: sign in"]);
  await poll({ fail: "unavailable" });
  assert.deepEqual(
    await problems(),
    ["two: sign in"],
    "an outage says nothing",
  );
  await poll({ fail: "unauthorized" });
  assert.deepEqual(await problems(), ["poll refused"]);
  await poll({});
  assert.deepEqual(await problems(), []);
  assert.deepEqual(h.supervisor.doctorFindings(), []);
});

test("plan:PS-5b-9 plugin results map to registry codes (README 4.3)", () => {
  const cases = {
    unsupported: "unsupported",
    invalid: "invalid",
    not_found: "not_found",
    conflict: "conflict",
    refused: "conflict",
    internal: "internal",
    unauthorized: "unavailable",
    rate_limited: "unavailable",
    unavailable: "unavailable",
    timeout: "unavailable",
    crashed: "unavailable",
    disabled: "unavailable",
  };
  for (const [pluginCode, code] of Object.entries(cases)) {
    const err = commandErrorFor({ ok: false, code: pluginCode, reason: "why" });
    assert.ok(err instanceof PluginCommandError);
    assert.equal(err.code, code, pluginCode);
    assert.deepEqual(err.details, { plugin_code: pluginCode, reason: "why" });
  }
});

/**
 * A call to a disabled plugin returns `disabled` at once, without reaching
 * the process, and maps to `unavailable`.
 * @param {any} h @param {string} id @param {string} method @param {Record<string, unknown>} params
 */
const refusedAtOnce = async (h, id, method, params) => {
  const pending = h.supervisor.call(id, method, params);
  let settled = false;
  pending.then(() => {
    settled = true;
  });
  await sleep(0);
  assert.equal(settled, true, "settled without waiting");
  const result = await pending;
  assert.equal(result.code, "disabled");
  const err = commandErrorFor(result);
  assert.equal(err.code, "unavailable");
  assert.equal(err.details.plugin_code, "disabled");
  assert.ok(
    !h.calls(id).some((/** @type {any} */ c) => c.method === method),
    `${method} did not reach the plugin`,
  );
};

test("plan:PS-5b-11 a direct start cancels a pending restart, so a later crash keeps the backoff order", async (t) => {
  const h = await integration(t);
  await h.supervisor.start(INTEGRATION);
  await crash(h);
  // The 1 s restart is pending; a direct start brings the plugin up now.
  await h.supervisor.start(INTEGRATION);
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");
  assert.equal(h.timers.pending(), 0, "the pending restart was cancelled");
  await crash(h);
  assert.equal(h.timers.pending(), 1, "one restart pending");
  await restartsAfter(h, 2000);
});

test("plan:PS-5b-12 a backoff restart overtaken by disable or stop emits no restarted", async (t) => {
  for (const action of ["disable", "stop"]) {
    const h = await integration(t);
    await h.supervisor.start(INTEGRATION);
    await crash(h);
    const before = starts(h);
    h.timers.advance(1000);
    assert.equal(starts(h), before + 1, "the backoff restart is in flight");
    await h.drive(h.supervisor[action](INTEGRATION));
    await sleep(30);
    assert.deepEqual(
      pluginEvents(h).map((e) => e.state),
      action === "disable" ? ["crashed", "disabled"] : ["crashed"],
      action,
    );
    assert.equal(
      h.supervisor.state(INTEGRATION).state,
      action === "disable" ? "disabled" : "stopped",
    );
  }
});

test("behaviour:PL-01 a draft for a disabled integration is refused unavailable", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
  });
  await h.supervisor.start(INTEGRATION);
  await commandsFor(h)["plugin.disable"]({ id: INTEGRATION });
  await refusedAtOnce(h, INTEGRATION, "actions.validate", {
    action: "note.post",
    target: { channel: "general" },
    content: "hello",
  });
});

test("behaviour:PL-02 session.start through a disabled host plugin is refused unavailable", async (t) => {
  const h = await setup(t, { plugins: [fakeDef("host")] });
  await h.supervisor.start(HOST);
  await commandsFor(h)["plugin.disable"]({ id: HOST });
  await refusedAtOnce(h, HOST, "spawn", { name: "worker" });
});

test("behaviour:PL-03 a plugin that reaches disabled is listed for needs-you until plugin.enable brings it to ready", async (t) => {
  const h = await integration(t);
  const commands = commandsFor(h);
  await h.supervisor.start(INTEGRATION);
  await crash(h);
  await restartsAfter(h, 1000);
  await crash(h);
  await restartsAfter(h, 2000);
  await crash(h);
  const down = (await commands["plugin.list"]({})).plugins.filter(
    (/** @type {any} */ p) => p.state === "failed" || p.state === "disabled",
  );
  assert.deepEqual(
    down.map((/** @type {any} */ p) => p.id),
    [INTEGRATION],
  );
  assert.ok(h.supervisor.doctorFindings().length > 0);

  const out = await commands["plugin.enable"]({ id: INTEGRATION });
  assert.equal(out.state, "ready");
  assert.equal(out.crashes_10m, 0);
  const after = (await commands["plugin.list"]({})).plugins.filter(
    (/** @type {any} */ p) => p.state === "failed" || p.state === "disabled",
  );
  assert.deepEqual(after, []);
  assert.deepEqual(h.supervisor.doctorFindings(), []);
});

test("behaviour:PL-04 the poll of a disabled integration is not sent", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
    configs: { [INTEGRATION]: { pages: [{ items: [] }] } },
  });
  await h.supervisor.start(INTEGRATION);
  await commandsFor(h)["plugin.disable"]({ id: INTEGRATION });
  await refusedAtOnce(h, INTEGRATION, "poll", {
    config: {},
    cursor: null,
    jobs: [],
  });
});

test("plan:FU-4-1 unavailable from plugin.enable and plugin.restart carries details.state and details.state_reason (SCR-045)", async () => {
  /** @type {Record<string, {state: string, reason?: string}>} */
  const after = {
    [HOST]: { state: "disabled", reason: "protocol_mismatch" },
    [INTEGRATION]: { state: "failed", reason: "init:internal" },
    "runtime-fake": { state: "failed" },
  };
  /** @type {Record<string, {state: string, reason?: string}>} */
  const now = {
    [HOST]: { state: "disabled" },
    [INTEGRATION]: { state: "ready" },
    "runtime-fake": { state: "ready" },
  };
  const supervisor = /** @type {any} */ ({
    has: (/** @type {string} */ id) => Object.hasOwn(now, id),
    state: (/** @type {string} */ id) => now[id],
    info: (/** @type {string} */ id) => ({ id, ...now[id] }),
    configErrors: () => [],
    enable: async (/** @type {string} */ id) => {
      now[id] = after[id];
    },
    restart: async (/** @type {string} */ id) => {
      now[id] = after[id];
    },
  });
  const commands = createPluginCommands({ supervisor });
  /** @param {Promise<unknown>} p */
  const failure = async (p) => {
    try {
      await p;
    } catch (err) {
      return /** @type {any} */ (err);
    }
    throw new Error("expected the command to fail");
  };

  const enable = await failure(commands["plugin.enable"]({ id: HOST }));
  assert.equal(enable.code, "unavailable");
  assert.deepEqual(enable.details, {
    state: "disabled",
    state_reason: "protocol_mismatch",
  });

  const restart = await failure(
    commands["plugin.restart"]({ id: INTEGRATION }),
  );
  assert.equal(restart.code, "unavailable");
  assert.deepEqual(restart.details, {
    state: "failed",
    state_reason: "init:internal",
  });

  // A state without a reason gives state_reason null.
  const bare = await failure(
    commands["plugin.restart"]({ id: "runtime-fake" }),
  );
  assert.deepEqual(bare.details, { state: "failed", state_reason: null });
});
