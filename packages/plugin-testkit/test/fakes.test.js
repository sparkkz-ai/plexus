// The fake plugins (contract-tests.md section 6; names of SCR-024).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildEnv, runPackage } from "../src/index.js";
import { harnessState } from "../src/interfaces.js";
import { PluginProcess } from "../src/plugin-process.js";
import { FAST } from "./helpers.js";
import { allFailures } from "./interfaces.js";

const FAKES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "fakes",
);
const NAMES = ["host-fake", "runtime-fake", "integration-fake"];
/** How long a test waits for something that must not happen. */
const QUIET_MS = 400;
const WAIT_MS = 5000;

/** @param {string} name */
const iface = (name) => name.replace(/-fake$/, "");

/** @param {string} prefix */
function tempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** @param {string} dir */
function removeDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}

/**
 * Starts a fake as the supervisor would, with its own plugin folder.
 * @param {string} name @param {string} [pluginDir]
 */
function startFake(name, pluginDir = tempDir("plexus-fake-")) {
  const plugin = { id: name, interface: iface(name) };
  const proc = new PluginProcess({
    command: process.execPath,
    args: [path.join(FAKES, name, "plugin.js")],
    cwd: path.join(FAKES, name),
    env: buildEnv(process.env, plugin, pluginDir),
    monitored: false,
  }).start();
  return { proc, pluginDir };
}

/**
 * describe, then init with `config` and `secrets`.
 * @param {PluginProcess} proc @param {string} pluginDir @param {any} config @param {any} [secrets]
 */
async function boot(proc, pluginDir, config, secrets = {}) {
  const d = await proc.request(
    "describe",
    { protocol: 1, plexus_version: "0.1.0" },
    WAIT_MS,
  );
  const i = await proc.request(
    "init",
    {
      config,
      secrets,
      plugin_dir: pluginDir,
      data_dir: pluginDir,
      plexus_version: "0.1.0",
      log_level: "info",
    },
    WAIT_MS,
  );
  return { describe: d.response?.result, init: i.response?.result };
}

/** @param {PluginProcess} proc */
async function finish(proc) {
  proc.closeStdin();
  await proc.waitExit(WAIT_MS);
  await proc.stop(500);
}

/** @param {string} pluginDir */
function calls(pluginDir) {
  const file = path.join(pluginDir, "calls.jsonl");
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** @param {any} t @param {string} name @param {any} config */
async function withFake(t, name, config, secrets = {}) {
  const { proc, pluginDir } = startFake(name);
  t.after(async () => {
    await finish(proc);
    removeDir(pluginDir);
  });
  const booted = await boot(proc, pluginDir, config, secrets);
  return { proc, pluginDir, ...booted };
}

for (const name of NAMES) {
  test(`kit:fake-${name}-passes`, async () => {
    const run = await runPackage(path.join(FAKES, name), {
      timeouts: { ...FAST, call: 5000 },
    });
    assert.ok(run.manifest.ok, JSON.stringify(run.manifest.problems));
    assert.equal(run.plugins.length, 1);
    const plugin = run.plugins[0];
    assert.deepEqual(plugin.inputErrors, []);
    assert.deepEqual(allFailures(plugin), []);
  });
}

test("plan:PS-4-1 fail makes that method return {ok:false, code}", async (t) => {
  const { proc } = await withFake(t, "runtime-fake", {
    fail: { model: "unavailable", ping: "internal" },
  });
  const model = await proc.request("model", { tier: "cheap" }, WAIT_MS);
  assert.equal(model.response?.result?.ok, false);
  assert.equal(model.response.result.code, "unavailable");
  const ping = await proc.request("ping", {}, WAIT_MS);
  assert.equal(ping.response?.result?.code, "internal");
  const launch = await proc.request("installSkills", {}, WAIT_MS);
  assert.equal(launch.response?.result?.code, "invalid");
});

test("plan:PS-4-2 delay_ms delays the response to that method only", async (t) => {
  const { proc } = await withFake(t, "integration-fake", {
    delay_ms: { "refs.parse": 600 },
  });
  const slow = proc.send("refs.parse", { text: "FAKE-1" });
  const fast = proc.send("ping", {});
  await proc.wait(fast, WAIT_MS);
  const answered = (/** @type {number} */ id) =>
    proc.transcript.some((e) => e.dir === "in" && e.msg?.id === id);
  assert.equal(answered(slow), false, "refs.parse answered before ping");
  const done = await proc.wait(slow, WAIT_MS);
  assert.deepEqual(done.response?.result?.refs, [
    { system: "fake", kind: "item", id: "FAKE-1" },
  ]);
});

test("plan:PS-4-3 crash_on exits with code 1 when the method arrives", async (t) => {
  const { proc } = await withFake(t, "host-fake", { crash_on: "list" });
  const ping = await proc.request("ping", {}, WAIT_MS);
  assert.equal(ping.response?.result?.ok, true);
  const list = await proc.request("list", {}, WAIT_MS);
  assert.equal(list.exited, true);
  await proc.waitExit(WAIT_MS);
  assert.equal(proc.exitCode, 1);
});

test("plan:PS-4-4 hang_on never answers the method and stops answering ping", async (t) => {
  const { proc } = await withFake(t, "runtime-fake", { hang_on: "model" });
  const before = await proc.request("ping", {}, WAIT_MS);
  assert.equal(before.response?.result?.ok, true);
  const model = await proc.request("model", { tier: "deep" }, QUIET_MS);
  assert.equal(model.timeout, true);
  const after = await proc.request("ping", {}, QUIET_MS);
  assert.equal(after.timeout, true);
  assert.equal(proc.exited, false);
});

test("plan:PS-4-5 garbage_on writes a non-JSON line to stdout", async (t) => {
  const { proc } = await withFake(t, "integration-fake", {
    garbage_on: "actions.list",
  });
  const clean = proc.transcript.filter((e) => e.dir === "in");
  assert.ok(clean.every((e) => e.msg !== undefined));
  await proc.request("actions.list", {}, WAIT_MS);
  const garbage = proc.transcript.filter(
    (e) => e.dir === "in" && e.msg === undefined,
  );
  assert.equal(garbage.length, 1);
  assert.throws(() => JSON.parse(garbage[0].raw));
});

test("plan:PS-4-6 protocol is reported by describe, also on the first describe after a restart", async (t) => {
  const { proc, pluginDir } = startFake("host-fake");
  /** @type {PluginProcess | null} */
  let restarted = null;
  t.after(async () => {
    if (restarted) await finish(restarted);
    removeDir(pluginDir);
  });
  const first = await boot(proc, pluginDir, { protocol: 2 });
  assert.equal(first.describe?.protocol, 1);
  const again = await proc.request("describe", { protocol: 1 }, WAIT_MS);
  assert.equal(again.response?.result?.protocol, 2);
  await finish(proc);
  restarted = startFake("host-fake", pluginDir).proc;
  const d = await restarted.request("describe", { protocol: 1 }, WAIT_MS);
  assert.equal(d.response?.result?.protocol, 2);
  assert.equal(d.response.result.id, "host-fake");
});

test("plan:PS-4-7 capabilities override the declared capabilities", async (t) => {
  const { proc } = await withFake(t, "integration-fake", {
    capabilities: { poll: false },
  });
  const d = await proc.request("describe", { protocol: 1 }, WAIT_MS);
  assert.deepEqual(d.response?.result?.capabilities, {
    refs: true,
    poll: false,
    actions: true,
    watch: true,
    ref_kinds: ["item"],
  });
  const poll = await proc.request(
    "poll",
    { config: {}, cursor: null, jobs: [] },
    WAIT_MS,
  );
  assert.equal(poll.response?.result?.code, "unsupported");
  const noWatch = await withFake(t, "integration-fake", {
    capabilities: { watch: false },
  });
  const watch = await noWatch.proc.request(
    "refs.watch",
    { watch: { query: "x" } },
    WAIT_MS,
  );
  assert.equal(watch.response?.result?.code, "unsupported");
  const watching = await withFake(t, "integration-fake", {});
  const some = await watching.proc.request(
    "refs.watch",
    { watch: { query: "x" }, max: 2 },
    WAIT_MS,
  );
  assert.equal(some.response?.result?.ok, true);
  assert.equal(some.response.result.items.length, 2);
  assert.equal(some.response.result.complete, false);
  const host = await withFake(t, "host-fake", {
    capabilities: { wake: "none" },
  });
  const send = await host.proc.request(
    "send",
    { ref: { host: "fake", id: "x", name: "x" }, text: "hi" },
    WAIT_MS,
  );
  assert.equal(send.response?.result?.code, "unsupported");
});

test("plan:PS-4-8 calls.jsonl records every call as {ts, method, params} with secrets redacted", async (t) => {
  const secret = "fake-secret-value-9931";
  const { proc, pluginDir } = await withFake(
    t,
    "integration-fake",
    {},
    { token: secret },
  );
  await proc.request("refs.parse", { text: `FAKE-3 ${secret}` }, WAIT_MS);
  await proc.request("ping", {}, WAIT_MS);
  await proc.request("kitUnknownMethod", {}, WAIT_MS);
  const lines = calls(pluginDir);
  assert.deepEqual(
    lines.map((l) => l.method),
    ["describe", "init", "refs.parse", "ping", "kitUnknownMethod"],
  );
  for (const l of lines) {
    assert.deepEqual(Object.keys(l), ["ts", "method", "params"]);
    assert.equal(typeof l.ts, "string");
  }
  assert.deepEqual(lines[1].params.secrets, { token: "[secret:token]" });
  assert.equal(lines[2].params.text, "FAKE-3 [secret:token]");
  const raw = fs.readFileSync(path.join(pluginDir, "calls.jsonl"), "utf8");
  assert.equal(raw.includes(secret), false);
});

test("plan:PS-4-9 each fake writes the names of its environment to env.json and its config to config.json", async (t) => {
  const { pluginDir } = await withFake(t, "runtime-fake", { script: "w.js" });
  const names = JSON.parse(
    fs.readFileSync(path.join(pluginDir, "env.json"), "utf8"),
  );
  assert.ok(names.includes("PLEXUS_PLUGIN_ID"));
  assert.ok(names.includes("PLEXUS_PLUGIN_DIR"));
  assert.ok(names.every((/** @type {unknown} */ n) => typeof n === "string"));
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(pluginDir, "config.json"), "utf8")),
    { script: "w.js" },
  );
});

test("plan:PS-4-10 host-fake spawn with run: true runs runtime.argv with env; list reports running, then exited", async (t) => {
  const work = tempDir("plexus-fake-work-");
  t.after(() => removeDir(work));
  fs.writeFileSync(
    path.join(work, "worker.cjs"),
    [
      'const fs = require("node:fs");',
      'const go = () => fs.existsSync("go");',
      "const wait = setInterval(() => {",
      "  if (!go()) return;",
      "  clearInterval(wait);",
      '  fs.writeFileSync("seen.json", JSON.stringify({token: process.env.PLEXUS_TOKEN, extra: process.env.FAKE_EXTRA, cwd: process.cwd()}));',
      "}, 20);",
      "",
    ].join("\n"),
  );
  const { proc } = await withFake(t, "host-fake", { run: true });
  const spawn = await proc.request(
    "spawn",
    {
      session: "01FAKERUN0000000000000000S1",
      role: "worker",
      name: "fake-run-1",
      prompt: "Work.",
      placement: { kind: "folder", path: work },
      runtime: {
        name: "fake",
        model: "fake-default",
        argv: [process.execPath, path.join(work, "worker.cjs")],
        env: { FAKE_EXTRA: "1" },
      },
      env: { PLEXUS_TOKEN: "pxa_fake_run_token" },
      keep_open: false,
    },
    WAIT_MS,
  );
  assert.deepEqual(spawn.response?.result, {
    ok: true,
    ref: {
      host: "fake",
      id: "01FAKERUN0000000000000000S1",
      name: "fake-run-1",
    },
  });
  const liveness = async () =>
    (await proc.request("list", {}, WAIT_MS)).response?.result?.sessions?.[0]
      ?.liveness;
  assert.equal(await liveness(), "running");
  fs.writeFileSync(path.join(work, "go"), "");
  let state = "running";
  for (let n = 0; n < 250 && state === "running"; n++) {
    await new Promise((r) => setTimeout(r, 20));
    state = await liveness();
  }
  assert.equal(state, "exited");
  const seen = JSON.parse(
    fs.readFileSync(path.join(work, "seen.json"), "utf8"),
  );
  assert.deepEqual(seen, {
    token: "pxa_fake_run_token",
    extra: "1",
    cwd: work,
  });
});

test("plan:PS-4-11 host-fake send appends to sessions/<id>.inbox; children makes release with keep refused", async (t) => {
  const { proc, pluginDir } = await withFake(t, "host-fake", {
    children: { S1: ["C1"] },
  });
  /** @param {string} session */
  const spawn = (session) =>
    proc.request(
      "spawn",
      {
        session,
        role: "worker",
        name: `n-${session}`,
        prompt: "Work.",
        placement: { kind: "folder", path: pluginDir },
        runtime: { name: "fake", model: "m" },
        env: { PLEXUS_TOKEN: `pxa_${session}` },
        keep_open: false,
      },
      WAIT_MS,
    );
  await spawn("S1");
  const ref = { host: "fake", id: "S1", name: "n-S1" };
  for (const text of ["first", "second"]) {
    const sent = await proc.request("send", { ref, text }, WAIT_MS);
    assert.equal(sent.response?.result?.ok, true);
  }
  assert.equal(
    fs.readFileSync(path.join(pluginDir, "sessions", "S1.inbox"), "utf8"),
    "first\nsecond\n",
  );
  const keep = await proc.request(
    "release",
    { ref, children: "keep", worktree: "keep" },
    WAIT_MS,
  );
  assert.equal(keep.response?.result?.code, "refused");
  const stop = await proc.request(
    "release",
    { ref, children: "stop", worktree: "keep" },
    WAIT_MS,
  );
  assert.equal(stop.response?.result?.ok, true);
  const unknown = await proc.request(
    "send",
    { ref: { host: "fake", id: "nope", name: "nope" }, text: "x" },
    WAIT_MS,
  );
  assert.equal(unknown.response?.result?.code, "not_found");
});

test("plan:PS-4-12 runtime-fake model, launch, permissions and installSkills", async (t) => {
  const { proc, pluginDir } = await withFake(t, "runtime-fake", {
    script: "/fake/worker.js",
  });
  const model = await proc.request("model", { tier: "cheap" }, WAIT_MS);
  assert.equal(model.response?.result?.id, "fake-cheap");
  const launch = await proc.request(
    "launch",
    {
      role: "worker",
      prompt: "Do it.",
      model: "fake-cheap",
      cwd: pluginDir,
      interactive: true,
      permission_argv: ["--policy", "/p/policy.json"],
    },
    WAIT_MS,
  );
  assert.deepEqual(launch.response?.result, {
    ok: true,
    argv: [process.execPath, "/fake/worker.js", "--policy", "/p/policy.json"],
    env: {},
    stdin: "Do it.",
  });
  const policy = [{ action: { shell: ["git", "push"] }, effect: "deny" }];
  const perms = await proc.request(
    "permissions",
    {
      role: "worker",
      policy,
      plexus_command: ["plexus"],
      data_dir: "/d",
      config_dir: "/c",
      cache_dir: "/k",
    },
    WAIT_MS,
  );
  assert.deepEqual(perms.response?.result, {
    ok: true,
    launch: {
      files: [
        {
          name: "policy.json",
          content: `${JSON.stringify(policy, null, 2)}\n`,
        },
      ],
      argv: ["--policy", "{file:policy.json}"],
    },
    folder: [],
    unmapped: [],
  });
  const skills = [{ name: "one", path: "/s/one" }];
  const installed = await proc.request(
    "installSkills",
    { skills, mcp_command: ["plexus", "mcp"] },
    WAIT_MS,
  );
  assert.deepEqual(installed.response?.result, {
    ok: true,
    installed: ["one"],
  });
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(pluginDir, "skills.json"), "utf8")),
    skills,
  );
});

test("plan:PS-4-13 runtime-fake launch without config script is unavailable", async (t) => {
  const { proc } = await withFake(t, "runtime-fake", {});
  const launch = await proc.request(
    "launch",
    { role: "poll", prompt: "p", model: "m", cwd: "/", interactive: false },
    WAIT_MS,
  );
  assert.equal(launch.response?.result?.code, "unavailable");
});

test("plan:PS-4-14 integration-fake poll pages, forbidden channel and sent.jsonl", async (t) => {
  const item = {
    key: "FAKE-1",
    kind: "item",
    title: "One",
    updated: "2026-11-01T00:00:00Z",
  };
  const { proc, pluginDir } = await withFake(t, "integration-fake", {
    pages: [{ items: [item], sets: { mine: ["FAKE-1"] } }, [item]],
  });
  /** @param {string | null} cursor */
  const poll = async (cursor) =>
    (await proc.request("poll", { config: {}, cursor, jobs: [] }, WAIT_MS))
      .response?.result;
  assert.deepEqual(await poll(null), {
    ok: true,
    items: [item],
    cursor: "0",
    sets: { mine: ["FAKE-1"] },
  });
  assert.deepEqual(await poll("0"), { ok: true, items: [item], cursor: "1" });
  assert.deepEqual(await poll("1"), { ok: true, items: [], cursor: "1" });
  const forbidden = await proc.request(
    "actions.validate",
    { action: "note.post", target: { channel: "forbidden" }, content: "x" },
    WAIT_MS,
  );
  assert.equal(forbidden.response?.result?.code, "invalid");
  assert.equal(forbidden.response.result.field, "/target/channel");
  const action = {
    id: "01FAKEACTION00000000000001",
    action: "item.create",
    target: { project: "P" },
    content: "Body",
  };
  const sent = await proc.request("actions.send", action, WAIT_MS);
  assert.deepEqual(sent.response?.result, {
    ok: true,
    url: "https://fake.invalid/01FAKEACTION00000000000001",
    external_id: "01FAKEACTION00000000000001",
  });
  assert.deepEqual(
    fs
      .readFileSync(path.join(pluginDir, "sent.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l)),
    [action],
  );
});

test("plan:PS-4-15 R7 and R8 leave out only the fakes' recording files", () => {
  assert.deepEqual(
    harnessState({
      "calls.jsonl": "a",
      "config.json": "b",
      "env.json": "c",
      "skills.json": "d",
      "install.log": "e",
      [path.join("sub", "calls.jsonl")]: "f",
    }),
    {
      "skills.json": "d",
      "install.log": "e",
      [path.join("sub", "calls.jsonl")]: "f",
    },
  );
});
