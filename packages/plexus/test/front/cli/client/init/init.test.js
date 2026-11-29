// PK-1a: `plexus init`, the folder steps (api cli.md section 6.1, steps 1-3).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import {
  loadPlexusYaml,
  sendModeFor,
} from "../../../../../src/core/config/index.js";
import { runCli } from "../../../../../src/front/cli/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
  gitLog,
  runGit,
} from "../../../../helpers/index.js";

/**
 * Temporary home, data and config folders (both empty) and a runner that
 * captures output. Nothing touches the real home folder or a terminal.
 * @param {import("node:test").TestContext} t
 */
async function setup(t) {
  const folders = await createTempFolders(t);
  const home = path.join(folders.rootDir, "home");
  await fs.mkdir(home, { recursive: true });
  const clock = createClock("2027-03-03T10:00:00.000Z");
  const ids = createIdGenerator({ clock });
  /**
   * @param {string[]} argv
   * @param {Record<string, unknown>} [extra]
   */
  async function run(argv, extra = {}) {
    let stdout = "";
    let stderr = "";
    const code = await runCli(argv, {
      env: {},
      cwd: folders.rootDir,
      homedir: home,
      platform: process.platform,
      version: "1.0.0",
      ids: () => ids.next(),
      stdout: { write: (s) => (stdout += s) },
      stderr: { write: (s) => (stderr += s) },
      readStdin: async () => "",
      ...{
        clock,
        isTTY: false,
        prompt: async () => {
          throw new Error("no terminal in tests");
        },
      },
      ...extra,
    });
    return { code, stdout, stderr };
  }
  return { ...folders, home, clock, run };
}

/**
 * Every file under `dir`, with its bytes, keyed by relative path.
 * @param {string} dir
 * @returns {Promise<Map<string, string>>}
 */
async function snapshot(dir) {
  /** @type {Map<string, string>} */
  const out = new Map();
  /** @param {string} d */
  async function walk(d) {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        out.set(
          path.relative(dir, p).split(path.sep).join("/"),
          (await fs.readFile(p)).toString("base64"),
        );
      }
    }
  }
  await walk(dir);
  return out;
}

/** @param {string} dir */
async function head(dir) {
  return (await runGit(dir, ["rev-parse", "HEAD"])).stdout.trim();
}

/** @param {string} file */
async function exists(file) {
  return fs.stat(file).then(
    () => true,
    () => false,
  );
}

test("api:X15 plexus init --yes twice on empty folders", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];

  const first = await s.run(argv);
  assert.equal(first.code, 0, first.stderr);

  // Both folders are git repositories with one init commit and nothing left over.
  for (const dir of [s.dataDir, s.configDir]) {
    const inside = await runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
    assert.equal(inside.stdout.trim(), "true");
    assert.deepEqual(
      (await gitLog(dir)).map((c) => c.subject),
      ["plexus: init"],
    );
    const status = await runGit(dir, ["status", "--porcelain"]);
    assert.equal(status.stdout, "");
  }

  // config/local.yaml is ignored in the config folder.
  const ignored = await runGit(s.configDir, [
    "check-ignore",
    "config/local.yaml",
  ]);
  assert.equal(ignored.stdout.trim(), "config/local.yaml");

  // plexus.yaml: host, runtime, their plugins, send policy ask; it validates.
  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.format_version, 1);
  assert.deepEqual(plexus.migrations, ["0001-initial"]);
  assert.ok(plexus.plugins.includes(`host-${plexus.host}`));
  assert.ok(plexus.plugins.includes(`runtime-${plexus.runtime}`));
  assert.ok(plexus.plugins.includes("integration-github"));
  assert.ok(!plexus.plugins.includes("integration-jira"));
  assert.ok(!plexus.plugins.includes("integration-slack"));
  assert.equal(sendModeFor(plexus, "github", "comment"), "ask");
  assert.equal(
    await fs.readFile(
      path.join(s.configDir, "config", "settings.yaml"),
      "utf8",
    ),
    "",
  );
  assert.equal(
    await fs.readFile(path.join(s.dataDir, ".gitignore"), "utf8"),
    "/.plexus/\n/jobs/*/runs/*/attachments/\n/archive/*/*/runs/*/attachments/\n.*.plexus-tmp-*\n",
  );

  const before = {
    data: await snapshot(s.dataDir),
    config: await snapshot(s.configDir),
    heads: [await head(s.dataDir), await head(s.configDir)],
  };
  s.clock.advance(60_000);

  const second = await s.run(argv);
  assert.equal(second.code, 0, second.stderr);

  // The second run changes no file; it only adds its own log.
  const after = {
    data: await snapshot(s.dataDir),
    config: await snapshot(s.configDir),
    heads: [await head(s.dataDir), await head(s.configDir)],
  };
  assert.deepEqual(after.config, before.config);
  assert.deepEqual(after.heads, before.heads);
  for (const [p, bytes] of before.data) {
    assert.equal(after.data.get(p), bytes, p);
  }
  const added = [...after.data.keys()].filter((p) => !before.data.has(p));
  assert.deepEqual(added, [".plexus/logs/init-20270303T100100Z.log"]);
});

test("plan:PK-1a-1 an unattended run from an answers file", async (t) => {
  const s = await setup(t);
  const answers = path.join(s.rootDir, "answers.yaml");
  await fs.writeFile(
    answers,
    YAML.stringify({
      data: s.dataDir,
      config: s.configDir,
      host: "orca",
      runtime: "claude-code",
      login_item: false,
    }),
  );

  const r = await s.run(["init", "--answers", answers]);
  assert.equal(r.code, 0, r.stderr);

  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.host, "orca");
  assert.equal(plexus.runtime, "claude-code");
  assert.deepEqual(plexus.plugins, [
    "host-orca",
    "runtime-claude-code",
    "integration-github",
  ]);
  assert.ok(await exists(path.join(s.dataDir, ".git")));

  // The data folder is not ~/plexus-data, so location.json points at it.
  const location = JSON.parse(
    await fs.readFile(path.join(s.configDir, "location.json"), "utf8"),
  );
  assert.deepEqual(location, { data: s.dataDir });
  const status = await runGit(s.configDir, ["status", "--porcelain"]);
  assert.equal(status.stdout, "");
});

test("plan:PK-1a-2 a flag on the command line wins over the answers file", async (t) => {
  const s = await setup(t);
  const answers = path.join(s.rootDir, "answers.yaml");
  await fs.writeFile(
    answers,
    YAML.stringify({ data: s.dataDir, config: s.configDir, host: "orca" }),
  );

  const r = await s.run([
    "init",
    "--answers",
    answers,
    "--host",
    "claude-code",
    "--runtime",
    "claude-code",
  ]);
  assert.equal(r.code, 0, r.stderr);
  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.host, "claude-code");
});

test("plan:PK-1a-3 without a terminal a missing answer fails the step", async (t) => {
  const s = await setup(t);
  const r = await s.run([
    "init",
    "--data",
    s.dataDir,
    "--config",
    s.configDir,
    "--runtime",
    "claude-code",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /step 2/);
  assert.match(r.stderr, /host/);
  assert.equal(await exists(path.join(s.configDir, "plexus.yaml")), false);
});

test("plan:PK-1a-4 with a terminal init asks for the host and runtime only", async (t) => {
  const s = await setup(t);
  /** @type {string[]} */
  const asked = [];
  const r = await s.run(
    ["init", "--data", s.dataDir, "--config", s.configDir],
    {
      isTTY: true,
      /** @param {string} q */
      prompt: async (q) => {
        asked.push(q);
        return asked.length === 1 ? "orca" : "";
      },
    },
  );
  assert.equal(r.code, 0, r.stderr);
  assert.equal(asked.length, 2);
  assert.match(asked[0], /host/i);
  assert.match(asked[1], /runtime/i);
  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.host, "orca");
  // An empty answer takes the default.
  assert.equal(plexus.runtime, "claude-code");
});

test("plan:PK-1a-5 each step is logged to .plexus/logs/init-<ts>.log", async (t) => {
  const s = await setup(t);
  const data = path.join(s.home, "plexus-data");
  const r = await s.run([
    "init",
    "--yes",
    "--data",
    data,
    "--config",
    s.configDir,
  ]);
  assert.equal(r.code, 0, r.stderr);

  const text = await fs.readFile(
    path.join(data, ".plexus", "logs", "init-20270303T100000Z.log"),
    "utf8",
  );
  const lines = text
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  for (const l of lines) {
    assert.equal(l.ts, "2027-03-03T10:00:00.000Z");
    assert.ok(["debug", "info", "warn", "error"].includes(l.level));
    assert.equal(typeof l.msg, "string");
  }
  assert.deepEqual(
    lines.map((l) => l.step),
    [1, 2, 3],
  );
  // The data folder is ~/plexus-data: no location.json.
  assert.equal(await exists(path.join(s.configDir, "location.json")), false);
});

test("plan:PK-1a-6 a re-run repairs a partial install and keeps plexus.yaml", async (t) => {
  const s = await setup(t);
  const argv = ["init", "--yes", "--data", s.dataDir, "--config", s.configDir];
  assert.equal((await s.run(argv)).code, 0);
  // The user edits plexus.yaml; the data folder is lost.
  const file = path.join(s.configDir, "plexus.yaml");
  const edited = `${await fs.readFile(file, "utf8")}git_commits: true\n`;
  await fs.writeFile(file, edited);
  await fs.rm(s.dataDir, { recursive: true, force: true });

  s.clock.advance(1000);
  const r = await s.run(argv);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(await fs.readFile(file, "utf8"), edited);
  assert.ok(await exists(path.join(s.dataDir, ".git")));
  assert.ok(await exists(path.join(s.dataDir, ".gitignore")));
  assert.deepEqual(
    (await gitLog(s.dataDir)).map((c) => c.subject),
    ["plexus: init"],
  );
});

test("plan:PK-1a-7 step 1 stops init on a Node older than 22", async (t) => {
  const s = await setup(t);
  const r = await s.run(
    ["init", "--yes", "--data", s.dataDir, "--config", s.configDir],
    { nodeVersion: "20.11.0" },
  );
  assert.equal(r.code, 1);
  assert.match(r.stderr, /step 1/);
  assert.deepEqual(await fs.readdir(s.configDir), []);
  assert.deepEqual(await fs.readdir(s.dataDir), []);
});

test("plan:PK-1a-8 an unknown host fails the step and names the installed ones", async (t) => {
  const s = await setup(t);
  const r = await s.run([
    "init",
    "--yes",
    "--data",
    s.dataDir,
    "--config",
    s.configDir,
    "--host",
    "nope",
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /step 2/);
  assert.match(r.stderr, /orca/);
  assert.equal(await exists(path.join(s.configDir, "plexus.yaml")), false);
});

test("plan:PK-1a-9 --yes defaults to host orca and runtime claude-code", async (t) => {
  const s = await setup(t);
  const r = await s.run([
    "init",
    "--yes",
    "--data",
    s.dataDir,
    "--config",
    s.configDir,
  ]);
  assert.equal(r.code, 0, r.stderr);
  const plexus = await loadPlexusYaml(s.configDir);
  assert.equal(plexus.host, "orca");
  assert.equal(plexus.runtime, "claude-code");
  assert.deepEqual(plexus.plugins, [
    "host-orca",
    "runtime-claude-code",
    "integration-github",
  ]);
});
