import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadFixtures, loadTestInputs, runPackage } from "../src/index.js";
import { FAST, fixture, runFixture } from "./helpers.js";

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(KIT, "bin", "plexus-plugin-testkit.js");
const REPO = path.resolve(KIT, "..", "..");

/**
 * On Windows, libuv's `uv_spawn` (make_program_env in src/win/process.c) adds
 * these names to a child's environment from the parent's whenever the given
 * env lacks them, so README 3.2's allow-list cannot be met exactly there. The
 * coordinator has filed a spec change request against README 3.2 for this.
 */
const LIBUV_WINDOWS_REQUIRED_ENV = Object.freeze([
  "HOMEDRIVE",
  "HOMEPATH",
  "LOGONSERVER",
  "PATH",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "USERDOMAIN",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
]);

/**
 * Runs the kit's command and collects its output.
 * @param {string[]} args
 * @returns {Promise<{code: number | null, stdout: string, stderr: string}>}
 */
function runBin(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** @param {string} src */
function copyToTemp(src) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plexus-kit-pkg-"));
  fs.cpSync(src, dir, { recursive: true });
  return dir;
}

/** @param {string} dir */
function removeTemp(dir) {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}

test("plan:PS-3a-1 command on a passing package prints TAP and exits 0", async () => {
  const res = await runBin([fixture("good")]);
  assert.equal(res.code, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /^TAP version 13/m);
  assert.match(res.stdout, /# fail 0/);
  for (const id of ["M1", "M12", "P1", "P11", "A1", "A5"]) {
    assert.match(res.stdout, new RegExp(`ok \\d+ - ${id}\\b`));
  }
});

test("plan:PS-3a-2 command on a failing package exits non-zero", async () => {
  const res = await runBin([fixture("broken", "p1")]);
  assert.notEqual(res.code, 0);
  assert.match(res.stdout, /not ok \d+ - P1\b/);
  const bad = await runBin([fixture("manifests", "m4-fail")]);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stdout, /not ok \d+ - M4\b/);
});

test("plan:PS-3a-3 a test with no scenario input is skipped, never passed", async () => {
  const run = await runFixture("raw-ok");
  const { results } = run.plugins[0];
  assert.equal(results.P7.status, "skip");
  assert.ok(results.P7.detail);
  for (const [id, r] of Object.entries(results)) {
    if (id !== "P7") assert.equal(r.status, "pass", `${id}: ${r.detail}`);
  }
  const res = await runBin([fixture("raw-ok")]);
  assert.equal(res.code, 0, res.stdout);
  assert.match(res.stdout, /ok \d+ - P7\b.*# SKIP/);
  assert.match(res.stdout, /# skipped [1-9]/);
});

test("plan:PS-3a-4 --plugin limits the run to one plugin", async () => {
  const run = await runPackage(fixture("good"), {
    timeouts: FAST,
    plugin: "integration-good",
  });
  assert.deepEqual(
    run.plugins.map((/** @type {any} */ p) => p.id),
    ["integration-good"],
  );
  await assert.rejects(
    runPackage(fixture("good"), { timeouts: FAST, plugin: "integration-nope" }),
    /integration-nope/,
  );
  const res = await runBin([fixture("good"), "--plugin", "integration-nope"]);
  assert.notEqual(res.code, 0);
});

test("plan:PS-3a-5 test config is validated against the config schema", async () => {
  const dir = copyToTemp(fixture("good"));
  try {
    fs.writeFileSync(
      path.join(dir, "test", "config.yaml"),
      "integration-good:\n  greeting: 5\n",
    );
    const run = await runPackage(dir, { timeouts: FAST });
    const { P3 } = run.plugins[0].results;
    assert.equal(P3.status, "fail");
    assert.match(P3.detail, /config/);
  } finally {
    removeTemp(dir);
  }
});

test("plan:PS-3a-6 the plugin starts as the supervisor would start it", async () => {
  const pkg = fixture("inspect");
  const run = await runPackage(pkg, {
    timeouts: FAST,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: "/nowhere",
      KEEP_ME: "1",
      ORCA_AGENT_SESSION_ID: "s1",
      CLAUDE_SESSION: "c1",
      UNLISTED: "x",
      PLEXUS_TOKEN: "t",
    },
  });
  const plugin = run.plugins[0];
  const line = plugin.stderr
    .split("\n")
    .find((/** @type {string} */ l) => l.startsWith("{"));
  const report = JSON.parse(line);
  const allowed = [
    "HOME",
    "KEEP_ME",
    "PATH",
    "PLEXUS_PLUGIN_DIR",
    "PLEXUS_PLUGIN_ID",
    "PLEXUS_PROTOCOL",
  ];
  const expected =
    process.platform === "win32"
      ? [
          ...new Set([
            ...allowed,
            ...LIBUV_WINDOWS_REQUIRED_ENV.filter(
              (n) => process.env[n] !== undefined,
            ),
          ]),
        ].sort()
      : allowed;
  assert.deepEqual(
    report.env.filter(
      (/** @type {string} */ n) => n !== "__CF_USER_TEXT_ENCODING",
    ),
    expected,
  );
  assert.equal(report.pluginId, "integration-inspect");
  assert.equal(report.protocol, "1");
  assert.equal(report.pluginDirExists, true);
  assert.equal(fs.realpathSync(report.cwd), fs.realpathSync(pkg));
  assert.deepEqual(report.argv, ["--flag"]);
  assert.deepEqual(report.secretNames, ["a_token"]);

  const init = plugin.transcript.find(
    (/** @type {any} */ m) => m.dir === "out" && m.msg?.method === "init",
  ).msg.params;
  assert.deepEqual(init.config, { answer: 42 });
  assert.deepEqual(init.secrets, { a_token: "kit-fake-a-1001" });
  assert.equal(init.log_level, "info");
  assert.equal(init.plugin_dir, report.pluginDir);
  assert.ok(path.isAbsolute(init.data_dir));
  assert.equal(
    init.test.replay_dir,
    path.join(pkg, "test", "fixtures", "integration-inspect"),
  );
  assert.equal(init.test.record_dir, undefined);
  assert.equal(fs.existsSync(init.data_dir), false, "data copy removed");
  assert.equal(fs.existsSync(init.plugin_dir), false, "plugin dir removed");
});

test("plan:PS-3a-7 fixture and scenarios files are read in the documented formats", () => {
  const good = loadFixtures(
    fixture("good", "test", "fixtures", "integration-good"),
  );
  assert.equal(good.http.interactions.length, 1);
  assert.equal(good.http.interactions[0].delay_ms, 10000);
  assert.deepEqual(good.exec.calls, []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plexus-kit-fx-"));
  try {
    fs.writeFileSync(path.join(dir, "http.json"), '{"interactions": {}}');
    assert.throws(() => loadFixtures(dir), /http\.json/);
    fs.writeFileSync(path.join(dir, "http.json"), '{"interactions": []}');
    fs.writeFileSync(
      path.join(dir, "exec.json"),
      '{"calls": [{"argv": "orca", "exit": 0}]}',
    );
    assert.throws(() => loadFixtures(dir), /exec\.json/);
  } finally {
    removeTemp(dir);
  }

  const inputs = loadTestInputs(fixture("good"));
  assert.deepEqual(inputs.config, {
    "integration-good": { greeting: "hello" },
  });
  assert.deepEqual(inputs.secrets, { good_token: "kit-fake-good-token-9925" });
  assert.equal(inputs.scenarios["integration-good"]["refs.parse"].length, 1);
  assert.deepEqual(loadTestInputs(fixture("raw-ok")), {
    config: {},
    secrets: {},
    scenarios: {},
  });
});

test("plan:PS-3a-8 bundled schemas are exact copies of spec/", () => {
  const pairs = [
    ["spec/plugin/schemas", "src/schemas/plugin"],
    [
      "spec/data/schemas/job-type.schema.json",
      "src/schemas/data/job-type.schema.json",
    ],
    [
      "spec/data/schemas/common.schema.json",
      "src/schemas/data/common.schema.json",
    ],
    ["spec/api/registry.json", "src/schemas/api/registry.json"],
  ];
  for (const [from, to] of pairs) {
    const src = path.join(REPO, from);
    const dst = path.join(KIT, to);
    const files = fs.statSync(src).isDirectory()
      ? fs.readdirSync(src).map((f) => [path.join(src, f), path.join(dst, f)])
      : [[src, dst]];
    if (fs.statSync(src).isDirectory()) {
      assert.deepEqual(
        fs
          .readdirSync(dst)
          .filter((f) => f.endsWith(".json") && f !== "biome.json")
          .sort(),
        fs.readdirSync(src).sort(),
      );
    }
    for (const [a, b] of files) {
      assert.ok(
        fs.readFileSync(a).equals(fs.readFileSync(b)),
        `${b} differs from ${a}`,
      );
    }
  }
});

test("plan:PS-3a-9 --record sets record_dir instead of replay_dir", async () => {
  const pkg = copyToTemp(fixture("inspect"));
  try {
    const run = await runPackage(pkg, { timeouts: FAST, record: true });
    const plugin = run.plugins[0];
    const init = plugin.transcript.find(
      (/** @type {any} */ m) => m.dir === "out" && m.msg?.method === "init",
    ).msg.params;
    assert.equal(init.test.replay_dir, undefined);
    assert.equal(
      init.test.record_dir,
      path.join(pkg, "test", "fixtures", "integration-inspect"),
    );
    assert.equal(plugin.results.A4.status, "skip");
  } finally {
    removeTemp(pkg);
  }
});
