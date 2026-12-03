import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import nodeTest from "node:test";
import {
  buildPluginEnv,
  createPluginLog,
  DEFAULT_TIMEOUTS,
  EXIT_WAIT_MS,
  KILL_GRACE_MS,
  LIBUV_WINDOWS_ENV,
  PLUGIN_ENV_ALLOW,
  PluginInstance,
  redactSecrets,
  timeoutFor,
} from "../../../src/core/supervisor/index.js";
import { createClock, createTempFolders } from "../../helpers/index.js";
import { onlyOn } from "../../helpers/platform.js";
import {
  baseEnv,
  createFakeTimers,
  FIXTURES,
  fakeDef,
  PLEXUS_VERSION,
  readText,
  scriptedDef,
  setup,
  sleep,
  waitFor,
} from "./harness.js";

// A fault in a plugin process fails its test instead of hanging the run.
const TEST_TIMEOUT_MS = 60000;
/** @param {string} name @param {(t: any) => any} fn */
const test = (name, fn) => nodeTest(name, { timeout: TEST_TIMEOUT_MS }, fn);

const TOKEN = "fake-token-5c1d";
const CERT = "cert-line-one-7e2a\ncert-line-two-7e2a";
const INTEGRATION = "integration-fake";

/** @param {any[]} calls */
const methods = (calls) => calls.map((c) => c.method);

test("kit:S3 a call past its timeout returns timeout, sends ping, and discards the late response", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
    configs: { [INTEGRATION]: { delay_ms: { "refs.parse": 1500 } } },
  });
  await h.supervisor.start(INTEGRATION);
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");

  let settled = false;
  const pending = h.supervisor
    .call(INTEGRATION, "refs.parse", { text: "FAKE-1" })
    .finally(() => {
      settled = true;
    });
  await waitFor(
    () => methods(h.calls(INTEGRATION)).includes("refs.parse"),
    "refs.parse to arrive",
  );
  h.timers.advance(DEFAULT_TIMEOUTS.default - 1);
  await sleep(20);
  assert.equal(settled, false, "not timed out one millisecond early");
  h.timers.advance(1);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, "timeout");

  await waitFor(
    () => methods(h.calls(INTEGRATION)).includes("ping"),
    "ping to arrive",
  );
  await waitFor(() => h.late.length === 1, "the late response");
  assert.equal(h.late[0].plugin, INTEGRATION);
  assert.deepEqual(h.crashes, []);
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");

  const again = await h.supervisor.call(INTEGRATION, "refs.parse", {
    text: "FAKE-2",
  });
  assert.equal(again.ok, true);
});

test("kit:S5 the plugin environment holds only allow-listed names", async (t) => {
  const env = {
    ...baseEnv(),
    PLEXUS_TOKEN: "plexus-session-token",
    ORCA_SESSION_ID: "orca-1",
    CLAUDE_CODE_SESSION: "claude-1",
    TMUX: "/tmp/tmux-1",
    TERM_SESSION_ID: "term-1",
    VSCODE_PID: "123",
    SNEAKY_SECRET: TOKEN,
    FAKE_PASSTHROUGH: "pass",
  };
  const h = await setup(t, {
    plugins: [
      fakeDef("integration", {
        env_passthrough: [
          "FAKE_PASSTHROUGH",
          "ORCA_SESSION_ID",
          "PLEXUS_TOKEN",
        ],
      }),
    ],
    env,
    secrets: { token: TOKEN },
  });
  await h.supervisor.start(INTEGRATION);
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");

  const names = JSON.parse(
    readText(path.join(h.pluginDir(INTEGRATION), "env.json")),
  );
  const win = process.platform === "win32";
  const norm = (/** @type {string} */ n) => (win ? n.toUpperCase() : n);
  const allowed = new Set(
    [
      ...PLUGIN_ENV_ALLOW,
      "FAKE_PASSTHROUGH",
      "PLEXUS_PLUGIN_ID",
      "PLEXUS_PLUGIN_DIR",
      "PLEXUS_PROTOCOL",
      ...(win ? LIBUV_WINDOWS_ENV : []),
    ].map(norm),
  );
  // macOS adds __CF_USER_TEXT_ENCODING to every process (as in the kit's test).
  const osAdded =
    process.platform === "darwin" ? ["__CF_USER_TEXT_ENCODING"] : [];
  for (const name of names) {
    if (osAdded.includes(name)) continue;
    assert.ok(allowed.has(norm(name)), `unexpected variable ${name}`);
  }
  assert.ok(names.includes("FAKE_PASSTHROUGH"));
  assert.ok(names.includes("PLEXUS_PLUGIN_ID"));
  for (const bad of [
    "PLEXUS_TOKEN",
    "SNEAKY_SECRET",
    "ORCA_SESSION_ID",
    "CLAUDE_CODE_SESSION",
    "TMUX",
    "TERM_SESSION_ID",
    "VSCODE_PID",
  ]) {
    assert.ok(!names.map(norm).includes(norm(bad)), `${bad} was passed`);
  }
});

test("kit:S6 init.secrets holds only declared, resolved secrets; a secret change restarts the plugin", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN, other: "other-secret-value" },
  });
  await h.supervisor.start(INTEGRATION);
  const inits = () => h.calls(INTEGRATION).filter((c) => c.method === "init");
  assert.equal(inits().length, 1);
  assert.deepEqual(inits()[0].params.secrets, { token: "[secret:token]" });

  h.store.set("token", "fake-token-changed");
  await h.drive(h.supervisor.secretChanged("token"));
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");
  const seen = methods(h.calls(INTEGRATION));
  assert.deepEqual(seen.slice(seen.indexOf("shutdown")), [
    "shutdown",
    "describe",
    "init",
  ]);
  assert.deepEqual(inits()[1].params.secrets, { token: "[secret:token]" });

  const before = h.calls(INTEGRATION).length;
  await h.drive(h.supervisor.secretChanged("other"));
  assert.equal(h.calls(INTEGRATION).length, before, "undeclared: no restart");
});

test("kit:S7 a secret value on stderr is written as [secret:<name>] in the log", async (t) => {
  const h = await setup(t, {
    plugins: [
      {
        id: INTEGRATION,
        interface: "integration",
        dir: FIXTURES,
        entry: { node: "stderr-secret.js" },
        secrets: ["token", { name: "cert", required: false }],
      },
    ],
    secrets: { token: TOKEN, cert: CERT },
  });
  // Not driven: the log lines are stamped with the unadvanced clock. The
  // per-test timeout bounds a start that never settles.
  await h.supervisor.start(INTEGRATION);
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");
  const file = h.logFile(INTEGRATION);
  await waitFor(
    () =>
      readText(file).includes("using [secret:token]") &&
      readText(file).includes("split [secret:token] end") &&
      readText(file).includes("cert end"),
    "the redacted log lines",
  );
  const text = readText(file);
  assert.ok(!text.includes(TOKEN), "secret value in the log");
  for (const piece of CERT.split("\n")) {
    assert.ok(!text.includes(piece), "multi-line secret in the log");
  }

  // The stderr tail kept for doctor and crash events is redacted the same way.
  const tail = h.supervisor.stderrTail(INTEGRATION);
  const joined = tail.join("\n");
  assert.ok(!joined.includes(TOKEN), "secret value in the stderr tail");
  for (const piece of CERT.split("\n")) {
    assert.ok(!joined.includes(piece), "multi-line secret in the stderr tail");
  }
  assert.ok(tail.includes("token is [secret:token]"), joined);
  assert.ok(tail.includes("split [secret:token] end"), joined);
  assert.ok(tail.includes("cert [secret:cert]"), joined);
  assert.ok(tail.includes("[secret:cert] cert end"), joined);
  const lines = text.split("\n").filter(Boolean);
  assert.ok(
    lines.includes("2026-01-01T00:00:00.000Z token is [secret:token]"),
    text,
  );
  assert.ok(
    lines.includes(
      `2026-01-01T00:00:00.000Z ${JSON.stringify({ level: "info", msg: "using [secret:token]" })}`,
    ),
    text,
  );
});

test("kit:S8 a non-JSON line on stdout is a crash", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
    configs: { [INTEGRATION]: { garbage_on: "refs.parse" } },
  });
  await h.supervisor.start(INTEGRATION);
  const result = await h.supervisor.call(INTEGRATION, "refs.parse", {
    text: "FAKE-1",
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "crashed");
  assert.equal(h.crashes.length, 1);
  assert.equal(h.crashes[0].plugin, INTEGRATION);
  assert.equal(h.supervisor.state(INTEGRATION).state, "failed");
  const after = await h.supervisor.call(INTEGRATION, "refs.parse", {
    text: "FAKE-1",
  });
  assert.equal(after.code, "disabled");
});

test("plan:PS-5a-1 start sequence: describe, then init with its params, then ready", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("host")],
    configs: { "host-fake": { run: false } },
  });
  assert.equal(h.supervisor.state("host-fake").state, "stopped");
  await h.supervisor.start("host-fake");
  assert.deepEqual(
    h.states.filter((s) => s.plugin === "host-fake").map((s) => s.state),
    ["starting", "ready"],
  );
  const calls = h.calls("host-fake");
  assert.deepEqual(methods(calls), ["describe", "init"]);
  assert.deepEqual(calls[0].params, {
    protocol: 1,
    plexus_version: PLEXUS_VERSION,
  });
  const init = calls[1].params;
  assert.deepEqual(init.config, { run: false });
  assert.deepEqual(init.secrets, {});
  assert.equal(init.plugin_dir, h.pluginDir("host-fake"));
  assert.equal(init.data_dir, h.dataDir);
  assert.equal(init.plexus_version, PLEXUS_VERSION);
  assert.equal(init.log_level, "info");

  const listed = await h.supervisor.call("host-fake", "list", {});
  assert.equal(listed.ok, true);
});

test("plan:PS-5a-2 PLEXUS_PLUGIN_DIR is created in the OS cache folder and passed", async (t) => {
  const h = await setup(t, { plugins: [fakeDef("runtime")] });
  const dir = h.pluginDir("runtime-fake");
  assert.equal(fs.existsSync(dir), false);
  await h.supervisor.start("runtime-fake");
  assert.ok(fs.statSync(dir).isDirectory());
  assert.equal(dir, path.join(h.cacheDir, "plexus", "plugins", "runtime-fake"));
  const env = buildPluginEnv({
    env: { PATH: "/bin" },
    platform: "linux",
    plugin: { id: "runtime-fake" },
    pluginDir: dir,
  });
  assert.deepEqual(env, {
    PATH: "/bin",
    PLEXUS_PLUGIN_ID: "runtime-fake",
    PLEXUS_PLUGIN_DIR: dir,
    PLEXUS_PROTOCOL: "1",
  });
});

test("plan:PS-5a-3 a call to a plugin that is not ready returns disabled at once", async (t) => {
  const h = await setup(t, { plugins: [fakeDef("runtime")] });
  const result = await h.supervisor.call("runtime-fake", "model", {
    tier: "cheap",
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "disabled");
  assert.equal(typeof result.reason, "string");
  assert.equal(h.timers.pending(), 0);
});

test("plan:PS-5a-4 invalid config moves the plugin to failed config_invalid without init", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("runtime")],
    configs: { "runtime-fake": { script: 42 } },
    validateConfig: (_id, config) =>
      typeof config.script === "number" ? "/script must be string" : null,
  });
  await h.supervisor.start("runtime-fake");
  assert.deepEqual(h.supervisor.state("runtime-fake"), {
    state: "failed",
    reason: "config_invalid",
  });
  assert.deepEqual(methods(h.calls("runtime-fake")), ["describe", "shutdown"]);
  assert.deepEqual(h.crashes, []);
});

test("plan:PS-5a-5 a missing required secret fails missing_secret:<name>; a missing optional one is left out", async (t) => {
  const h = await setup(t, { plugins: [fakeDef("integration")] });
  await h.supervisor.start(INTEGRATION);
  assert.deepEqual(h.supervisor.state(INTEGRATION), {
    state: "failed",
    reason: "missing_secret:token",
  });
  assert.ok(!methods(h.calls(INTEGRATION)).includes("init"));

  const o = await setup(t, {
    plugins: [
      fakeDef("integration", { secrets: [{ name: "token", required: false }] }),
    ],
  });
  await o.supervisor.start(INTEGRATION);
  assert.equal(o.supervisor.state(INTEGRATION).state, "ready");
  const init = o.calls(INTEGRATION).find((c) => c.method === "init");
  assert.deepEqual(init.params.secrets, {});
});

test("plan:PS-5a-6 init returning ok:false moves the plugin to failed init:<code>", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("runtime")],
    configs: { "runtime-fake": { fail: { init: "unavailable" } } },
  });
  await h.supervisor.start("runtime-fake");
  assert.deepEqual(h.supervisor.state("runtime-fake"), {
    state: "failed",
    reason: "init:unavailable",
  });
  assert.deepEqual(h.crashes, []);
});

test("plan:PS-5a-7 describe with another id moves the plugin to disabled identity_mismatch", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("runtime", { id: "runtime-other" })],
  });
  await h.supervisor.start("runtime-other");
  assert.deepEqual(h.supervisor.state("runtime-other"), {
    state: "disabled",
    reason: "identity_mismatch",
  });
  assert.ok(!methods(h.calls("runtime-other")).includes("init"));
});

test("plan:PS-5a-8 describe unanswered within 10 s at start is a crash", async (t) => {
  const h = await setup(t, { plugins: [fakeDef("runtime")] });
  const dir = h.pluginDir("runtime-fake");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config.json"),
    `${JSON.stringify({ hang_on: "describe" })}\n`,
  );
  let settled = false;
  const started = h.supervisor.start("runtime-fake").finally(() => {
    settled = true;
  });
  await waitFor(
    () => methods(h.calls("runtime-fake")).includes("describe"),
    "describe to arrive",
  );
  h.timers.advance(DEFAULT_TIMEOUTS.describe - 1);
  await sleep(20);
  assert.equal(settled, false);
  assert.equal(h.supervisor.state("runtime-fake").state, "starting");
  h.timers.advance(1);
  await started;
  assert.equal(h.supervisor.state("runtime-fake").state, "failed");
  assert.equal(h.crashes.length, 1);
});

test("plan:PS-5a-9 timeouts per method from defaults, describe and the call", async (t) => {
  assert.equal(DEFAULT_TIMEOUTS.default, 30000);
  assert.equal(DEFAULT_TIMEOUTS.describe, 10000);
  assert.equal(DEFAULT_TIMEOUTS.ping, 5000);
  assert.equal(DEFAULT_TIMEOUTS.shutdown, 5000);
  assert.equal(timeoutFor("poll", undefined), 30000);
  assert.equal(timeoutFor("init", undefined), 30000);
  assert.equal(timeoutFor("describe", { describe: 60000 }), 10000);
  assert.equal(timeoutFor("ping", { ping: 60000 }), 5000);
  assert.equal(timeoutFor("poll", { poll: 120000 }), 120000);
  assert.equal(timeoutFor("init", { init: 45000 }), 45000);
  assert.equal(timeoutFor("poll", { poll: 999 }), 30000, "below 1 s ignored");
  assert.equal(timeoutFor("poll", { poll: 600001 }), 30000, "above 600 s");
  assert.equal(
    timeoutFor("actions.send", { "actions.send": 300000 }, 7000),
    7000,
  );

  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
    configs: { [INTEGRATION]: { delay_ms: { "refs.parse": 1000 } } },
  });
  await h.supervisor.start(INTEGRATION);
  const pending = h.supervisor.call(
    INTEGRATION,
    "refs.parse",
    { text: "FAKE-1" },
    { timeoutMs: 2000 },
  );
  h.timers.advance(2000);
  const result = await pending;
  assert.equal(result.code, "timeout");
});

test("plan:PS-5a-10 ping unanswered within 5 s after a timeout is a crash", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
    configs: { [INTEGRATION]: { hang_on: "refs.parse" } },
  });
  await h.supervisor.start(INTEGRATION);
  const pending = h.supervisor.call(INTEGRATION, "refs.parse", {
    text: "FAKE-1",
  });
  await waitFor(
    () => methods(h.calls(INTEGRATION)).includes("refs.parse"),
    "refs.parse to arrive",
  );
  h.timers.advance(DEFAULT_TIMEOUTS.default);
  assert.equal((await pending).code, "timeout");
  await waitFor(
    () => methods(h.calls(INTEGRATION)).includes("ping"),
    "ping to arrive",
  );
  h.timers.advance(DEFAULT_TIMEOUTS.ping - 1);
  assert.equal(h.crashes.length, 0);
  h.timers.advance(1);
  assert.equal(h.crashes.length, 1);
  assert.equal(h.supervisor.state(INTEGRATION).state, "failed");
});

test("plan:PS-5a-11 a process exit mid-call fails the call with crashed", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
    configs: { [INTEGRATION]: { crash_on: "refs.parse" } },
  });
  await h.supervisor.start(INTEGRATION);
  const result = await h.supervisor.call(INTEGRATION, "refs.parse", {
    text: "FAKE-1",
  });
  assert.equal(result.code, "crashed");
  assert.equal(h.crashes.length, 1);
  assert.equal(h.supervisor.state(INTEGRATION).state, "failed");
  const states = h.states.map((s) => s.state);
  assert.deepEqual(states, ["starting", "ready", "failed"]);
});

test("plan:PS-5a-12 shutdown sends shutdown, closes stdin, and the plugin exits", async (t) => {
  const h = await setup(t, { plugins: [fakeDef("runtime")] });
  await h.supervisor.start("runtime-fake");
  await h.drive(h.supervisor.stop("runtime-fake"));
  assert.equal(h.supervisor.state("runtime-fake").state, "stopped");
  assert.deepEqual(methods(h.calls("runtime-fake")), [
    "describe",
    "init",
    "shutdown",
  ]);
  assert.deepEqual(h.crashes, []);
  const result = await h.supervisor.call("runtime-fake", "model", {
    tier: "cheap",
  });
  assert.equal(result.code, "disabled");
});

test("plan:PS-5a-13 shutdown escalates: stdin closed after 5 s, then SIGTERM, then the process tree is killed", async (t) => {
  const h = await setup(t, { plugins: [scriptedDef()] });
  const id = "integration-scripted";
  await h.supervisor.start(id);
  assert.equal(h.supervisor.state(id).state, "ready");
  const log = () => readText(h.logFile(id));
  let stopped = false;
  const stopping = h.supervisor.stop(id).finally(() => {
    stopped = true;
  });
  await waitFor(() => log().includes("recv shutdown"), "shutdown request");
  await sleep(50);
  assert.ok(!log().includes("stdin closed"), "stdin closed too early");
  h.timers.advance(DEFAULT_TIMEOUTS.shutdown);
  await waitFor(() => log().includes("stdin closed"), "stdin to close");
  assert.equal(stopped, false);
  h.timers.advance(5000);
  if (process.platform !== "win32") {
    await waitFor(() => log().includes("sigterm"), "SIGTERM");
    await sleep(50);
    assert.equal(stopped, false, "SIGTERM was ignored, so still running");
  }
  h.timers.advance(2000);
  await waitFor(() => stopped, "the process to be killed");
  await stopping;
  assert.equal(h.supervisor.state(id).state, "stopped");
  assert.deepEqual(h.crashes, []);
});

test("plan:PS-5a-14 shutdown stops every plugin", async (t) => {
  const h = await setup(t, {
    plugins: [fakeDef("host"), fakeDef("runtime")],
  });
  await h.supervisor.startAll();
  assert.equal(h.supervisor.state("host-fake").state, "ready");
  assert.equal(h.supervisor.state("runtime-fake").state, "ready");
  await h.drive(h.supervisor.shutdown());
  assert.equal(h.supervisor.state("host-fake").state, "stopped");
  assert.equal(h.supervisor.state("runtime-fake").state, "stopped");
  assert.ok(methods(h.calls("host-fake")).includes("shutdown"));
  assert.ok(methods(h.calls("runtime-fake")).includes("shutdown"));
});

test("plan:PS-5a-15 a response with an id the server never sent is a crash", async (t) => {
  const h = await setup(t, { plugins: [scriptedDef()] });
  const id = "integration-scripted";
  await h.supervisor.start(id);
  const result = await h.supervisor.call(id, "refs.get", { refs: [] });
  assert.equal(result.code, "crashed");
  assert.equal(h.crashes.length, 1);
  assert.equal(h.supervisor.state(id).state, "failed");
});

test("plan:PS-5a-16 calls beyond max_concurrency queue in arrival order", async (t) => {
  const h = await setup(t, { plugins: [scriptedDef()] });
  const id = "integration-scripted";
  await h.supervisor.start(id);
  const [a, b] = await Promise.all([
    h.supervisor.call(id, "poll", { cursor: null, jobs: [] }),
    h.supervisor.call(id, "poll", { cursor: null, jobs: [] }),
  ]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  const lines = readText(h.logFile(id))
    .split("\n")
    .filter((l) => l.includes(" poll "))
    .map((l) => l.replace(/^\S+ /, "").replace(/ \d+$/, ""));
  assert.deepEqual(lines, [
    "recv poll",
    "reply poll",
    "recv poll",
    "reply poll",
  ]);
});

test("plan:PS-5a-17 environment allow-list: Windows names are case-insensitive; identity prefixes are refused", () => {
  const env = buildPluginEnv({
    env: {
      Path: "C:\\Windows",
      systemroot: "C:\\Windows",
      ORCA_X: "1",
      PLEXUS_TOKEN: "t",
      MY_TOOL_HOME: "C:\\tool",
    },
    platform: "win32",
    plugin: {
      id: "host-fake",
      env_passthrough: ["my_tool_home", "ORCA_X", "PLEXUS_TOKEN"],
    },
    pluginDir: "C:\\cache\\plexus\\plugins\\host-fake",
  });
  assert.deepEqual(Object.keys(env).sort(), [
    "MY_TOOL_HOME",
    "PLEXUS_PLUGIN_DIR",
    "PLEXUS_PLUGIN_ID",
    "PLEXUS_PROTOCOL",
    "Path",
    "systemroot",
  ]);
  const posix = buildPluginEnv({
    env: { Path: "/bin", PATH: "/usr/bin" },
    platform: "darwin",
    plugin: { id: "host-fake" },
    pluginDir: "/cache/host-fake",
  });
  assert.equal(posix.PATH, "/usr/bin");
  assert.equal(posix.Path, undefined);
});

test("plan:PS-5a-18 the plugin log redacts secrets, stamps the time and rotates keeping three files", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const clock = createClock("2026-01-01T00:00:00.000Z");
  const file = path.join(rootDir, "logs", "plugins", "integration-fake.log");
  const log = createPluginLog({ file, clock, maxBytes: 200, keep: 3 });
  log.setSecrets({ token: TOKEN });
  for (let i = 0; i < 40; i++) log.write(`line ${i} ${TOKEN}`);
  log.close();
  const names = fs.readdirSync(path.dirname(file)).sort();
  assert.deepEqual(names, [
    "integration-fake.log",
    "integration-fake.log.1",
    "integration-fake.log.2",
    "integration-fake.log.3",
  ]);
  for (const name of names) {
    const text = readText(path.join(path.dirname(file), name));
    assert.ok(!text.includes(TOKEN));
    assert.ok(fs.statSync(path.join(path.dirname(file), name)).size <= 200);
  }
  assert.ok(
    readText(file)
      .trimEnd()
      .endsWith("2026-01-01T00:00:00.000Z line 39 [secret:token]"),
  );
});

test("plan:PS-5a-19 a secret change restarts a plugin that failed init:<code>", async (t) => {
  /** @type {Record<string, any>} */
  const configs = { [INTEGRATION]: { fail: { init: "unauthorized" } } };
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: TOKEN },
    configs,
  });
  await h.drive(h.supervisor.start(INTEGRATION));
  assert.deepEqual(h.supervisor.state(INTEGRATION), {
    state: "failed",
    reason: "init:unauthorized",
  });

  // A secret the plugin does not declare changes nothing.
  const before = h.calls(INTEGRATION).length;
  await h.drive(h.supervisor.secretChanged("other"));
  assert.equal(h.calls(INTEGRATION).length, before);
  assert.equal(h.supervisor.state(INTEGRATION).state, "failed");

  configs[INTEGRATION] = {};
  h.store.set("token", "fake-token-fixed");
  // Not driven: this start needs no timer, and a driven describe timeout
  // could pass before a slow real process answers.
  await h.supervisor.secretChanged("token");
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");
  const seen = methods(h.calls(INTEGRATION));
  assert.deepEqual(seen.slice(before), ["describe", "init"]);
});

test("plan:PS-5a-20 a crash detail is redacted like the log", async (t) => {
  const h = await setup(t, {
    plugins: [
      {
        id: INTEGRATION,
        interface: "integration",
        dir: FIXTURES,
        entry: { node: "stderr-secret.js" },
        secrets: ["token"],
      },
    ],
    secrets: { token: TOKEN },
  });
  await h.drive(h.supervisor.start(INTEGRATION));
  assert.equal(h.supervisor.state(INTEGRATION).state, "ready");
  const result = await h.drive(
    h.supervisor.call(INTEGRATION, "refs.parse", { text: "LEAK" }),
  );
  assert.equal(result.code, "crashed");
  assert.equal(h.crashes.length, 1);
  const crash = h.crashes[0];
  assert.ok(!crash.detail.includes(TOKEN), crash.detail);
  assert.ok(crash.detail.includes("[secret:token]"), crash.detail);
  assert.ok(!crash.stderr.join("\n").includes(TOKEN), "stderr in the crash");
});

test("plan:PS-5a-21 redactSecrets replaces each line of a multi-line secret", () => {
  assert.equal(
    redactSecrets(`a ${CERT} b`, { cert: CERT }),
    "a [secret:cert] b",
  );
  assert.equal(
    redactSecrets("x cert-line-two-7e2a y", { cert: CERT }),
    "x [secret:cert] y",
  );
  assert.equal(redactSecrets("one\r\ntwo", { s: "one\r\ntwo" }), "[secret:s]");
});

test("plan:PS-5a-22 shutdown on Windows kills the tree without SIGTERM, and the final wait is bounded", async (t) => {
  const clock = createClock("2026-01-01T00:00:00.000Z");
  const timers = createFakeTimers(clock);
  /** @type {string[]} */
  const stderr = [];
  /** @type {any[]} */
  const killed = [];
  const inst = new PluginInstance({
    pluginId: "integration-scripted",
    command: process.execPath,
    args: [path.join(FIXTURES, "scripted-plugin.js")],
    cwd: FIXTURES,
    env: { ...baseEnv(), PLEXUS_PLUGIN_ID: "integration-scripted" },
    platform: "win32",
    timers,
    onStderr: (line) => stderr.push(line),
    onCrash: () => {},
    onLateResponse: () => {},
    // The kill never takes effect, so only the bound can end the wait.
    killTree: (child, platform) => killed.push({ pid: child.pid, platform }),
  }).spawn();
  t.after(() => {
    inst.child?.kill("SIGKILL");
  });
  const described = inst.request(
    "describe",
    { protocol: 1, plexus_version: PLEXUS_VERSION },
    { timeoutMs: DEFAULT_TIMEOUTS.describe, priority: true },
  );
  assert.equal((await described).ok, true);

  let stopped = false;
  const stopping = inst.stop().finally(() => {
    stopped = true;
  });
  await waitFor(() => stderr.includes("recv shutdown"), "shutdown request");
  let advanced = 0;
  const step = 250;
  while (!stopped && advanced < 60000) {
    await sleep(5);
    if (stopped) break;
    timers.advance(step);
    advanced += step;
    if (advanced === DEFAULT_TIMEOUTS.shutdown + step) {
      await waitFor(() => stderr.includes("stdin closed"), "stdin to close");
    }
  }
  await stopping;
  assert.ok(stopped, "stop did not resolve");
  const bound = DEFAULT_TIMEOUTS.shutdown + EXIT_WAIT_MS + KILL_GRACE_MS;
  assert.ok(advanced <= bound + step, `waited ${advanced} ms`);
  assert.deepEqual(killed, [{ pid: inst.child?.pid, platform: "win32" }]);
  assert.ok(!stderr.includes("sigterm"), "SIGTERM sent on Windows");
  assert.equal(inst.child?.exitCode, null, "the process is still running");
});

onlyOn(
  "win32",
  "plan:PS-5a-23 shutdown of a .cmd plugin kills the whole tree",
  { timeout: TEST_TIMEOUT_MS },
  async (/** @type {any} */ t) => {
    const h = await setup(t, {
      plugins: [scriptedDef({ entry: { command: "scripted-plugin.cmd" } })],
    });
    const id = "integration-scripted";
    await h.drive(h.supervisor.start(id));
    assert.equal(h.supervisor.state(id).state, "ready");
    const log = () => readText(h.logFile(id));
    const match = await waitFor(
      () => /pid (\d+)/.exec(log()),
      "the plugin's pid",
    );
    const pid = Number(match[1]);
    await h.drive(h.supervisor.stop(id));
    assert.equal(h.supervisor.state(id).state, "stopped");
    await waitFor(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    }, "the node process under cmd.exe to exit");
  },
);

test("fix:plugin-under-electron a server running as Electron-as-node starts plugins the same way, and no other server adds the name", () => {
  const base = {
    env: { PATH: "/bin" },
    platform: /** @type {NodeJS.Platform} */ ("darwin"),
    plugin: { id: "p" },
    pluginDir: "/c/p",
  };
  assert.equal(
    buildPluginEnv({ ...base, electron: true }).ELECTRON_RUN_AS_NODE,
    "1",
  );
  assert.equal(
    Object.hasOwn(buildPluginEnv(base), "ELECTRON_RUN_AS_NODE"),
    false,
  );
});
