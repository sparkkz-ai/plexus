// OP-3b: the remaining doctor checks (behaviour `doctor.md`, data
// `operations.md` section 4): lock, port, version_mismatch,
// plugin_state, permissions, overrides, delivery, schedules, backup, and
// proposals under `schema`.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import nodeTest from "node:test";
import { fileURLToPath } from "node:url";
import {
  createDoctorCommands,
  runDoctor,
} from "../../../src/core/doctor/index.js";
import { corePolicy } from "../../../src/core/permissions/index.js";
import {
  openStateDb,
  stateDbPath,
} from "../../../src/core/store/state/index.js";
import { GITIGNORE_LINES } from "../../../src/core/write/index.js";
import { runGit } from "../../helpers/git.js";
import {
  createClock,
  createTempFolders,
  initGitRepo,
} from "../../helpers/index.js";
import { fakeDef, setup, sleep, waitFor } from "../supervisor/harness.js";

// A hang fails its own test instead of the whole file.
const TEST_TIMEOUT_MS = 60000;
/** @param {string} name @param {(t: import("node:test").TestContext) => void | Promise<void>} fn */
const test = (name, fn) => nodeTest(name, { timeout: TEST_TIMEOUT_MS }, fn);

const NOW = Date.parse("2027-03-10T09:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const JOB_ID = "node22";

const PLEXUS_YAML = `format_version: 5
migrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home]
host: fake
runtime: fake
plugins: [host-fake, runtime-fake]
`;

const JOB_MD = `---
type: task
status: waiting
title: Upgrade the build to Node 22
refs: []
labels: []
waiting_on: CI runner image
rank: a0V
created: 2027-03-02T09:14:00+00:00
ext: {}
---
## Card

Waiting for the CI runner image.
`;

const CORE_WORKER = fileURLToPath(
  new URL("../../../content/roles/worker.md", import.meta.url),
);

const CORE_SEND = fileURLToPath(
  new URL("../../../content/skills/send/SKILL.md", import.meta.url),
);

/** @param {number} n A 26-character id. */
const id26 = (n) => String(n).padStart(26, "0");

/**
 * A clean installation: both folders git repositories, plexus.yaml,
 * `state.db` with a backup made a day ago, the agent file token and one
 * job; everything committed.
 * @param {import("node:test").TestContext} t
 */
async function install(t) {
  const folders = await createTempFolders(t);
  const { dataDir, configDir } = folders;
  /** @param {string} file @param {string} text */
  const write = async (file, text) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  };
  await initGitRepo(dataDir);
  await initGitRepo(configDir);
  await write(path.join(configDir, "plexus.yaml"), PLEXUS_YAML);
  await write(
    path.join(configDir, ".gitignore"),
    `${GITIGNORE_LINES.config.join("\n")}\n`,
  );
  await write(
    path.join(dataDir, ".gitignore"),
    `${GITIGNORE_LINES.data.join("\n")}\n`,
  );
  await write(path.join(dataDir, "jobs", JOB_ID, "job.md"), JOB_MD);
  const clock = createClock(NOW);
  /** @param {(db: import("node:sqlite").DatabaseSync) => void} fn */
  const sql = async (fn) => {
    const s = openStateDb({ dbPath: stateDbPath(dataDir), clock });
    try {
      fn(s.db);
    } finally {
      await s.close();
    }
  };
  /** @param {number | null} at */
  const setBackup = (at) =>
    sql((db) => {
      db.prepare("DELETE FROM meta WHERE key = 'last_backup_at'").run();
      if (at !== null) {
        db.prepare(
          "INSERT INTO meta (key, value) VALUES ('last_backup_at', ?)",
        ).run(String(at));
      }
    });
  await setBackup(NOW - DAY_MS);
  const token = path.join(dataDir, ".plexus", "agent.token");
  await write(token, `pxa_${"A".repeat(43)}\n`);
  await fs.chmod(token, 0o600);
  for (const dir of [dataDir, configDir]) {
    await runGit(dir, ["add", "-A"]);
    await runGit(dir, ["commit", "-m", "init"]);
  }
  const secrets = {
    /** @param {string} account */
    async status(account) {
      return { present: account === "user-token", backend: "env" };
    },
  };
  /** @param {Record<string, any>} [over] */
  const run = (over = {}) =>
    runDoctor({
      dataDir,
      configDir,
      env: {},
      platform: process.platform,
      nodeVersion: "22.18.0",
      secrets,
      now: () => NOW,
      ...over,
    });
  return { ...folders, write, run, sql, setBackup, clock, secrets };
}

/**
 * @param {{ findings: { check: string }[] }} r
 * @param {string} check
 */
const of = (r, check) =>
  /** @type {any[]} */ (r.findings.filter((f) => f.check === check));

/** @param {string} text */
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

test("behaviour:DR-05 a plugin disabled after three crashes: plugin_state prints the fix", async (t) => {
  const f = await install(t);
  const INTEGRATION = "integration-fake";
  const h = await setup(t, {
    plugins: [fakeDef("integration")],
    secrets: { token: "fake-token-5c1d" },
    configs: { [INTEGRATION]: { crash_on: "refs.parse" } },
  });
  const crash = async () => {
    const r = await h.supervisor.call(INTEGRATION, "refs.parse", {
      text: "FAKE-1",
    });
    assert.equal(r.code, "crashed");
  };
  /** @param {number} ms */
  const restartAfter = async (ms) => {
    h.timers.advance(ms);
    await sleep(30);
    await waitFor(
      () => h.supervisor.state(INTEGRATION).state === "ready",
      "the plugin restarted",
    );
  };
  await h.supervisor.start(INTEGRATION);
  await crash();
  await restartAfter(1000);
  await crash();
  await restartAfter(2000);
  await crash();
  assert.equal(h.supervisor.state(INTEGRATION).state, "disabled");

  const { "doctor.run": handler } = createDoctorCommands({
    dataDir: f.dataDir,
    configDir: f.configDir,
    env: {},
    platform: process.platform,
    secrets: f.secrets,
    supervisor: h.supervisor,
  });
  const r = /** @type {any} */ (
    await handler({ only: ["plugin_state"] }, /** @type {any} */ ({}))
  );
  const found = of(r, "plugin_state");
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "error");
  assert.match(found[0].message, /integration-fake/);
  assert.equal(found[0].fix, `plexus plugin enable ${INTEGRATION}`);
  assert.equal(r.ok, false);
});

test("behaviour:DR-13 plugin_state reports skills the runtime could not install", async (t) => {
  const f = await install(t);
  const message = "runtime-claude-code: installing skills failed: ENOENT";
  const { "doctor.run": handler } = createDoctorCommands({
    dataDir: f.dataDir,
    configDir: f.configDir,
    env: {},
    platform: process.platform,
    secrets: f.secrets,
    agentFileFailures: () => [message],
  });
  const r = /** @type {any} */ (
    await handler({ only: ["plugin_state"] }, /** @type {any} */ ({}))
  );
  assert.deepEqual(r.findings, [
    {
      check: "plugin_state",
      severity: "error",
      message,
      fix: "plexus restart",
    },
  ]);
  assert.equal(r.ok, false);
});

test("behaviour:DR-14 plugin_state warns when no plexus command is on the server's PATH", async (t) => {
  const f = await install(t);
  const bin = path.join(f.dataDir, "..", "agent-bin");
  await fs.mkdir(bin);
  t.after(() => fs.rm(bin, { recursive: true, force: true }));
  const { "doctor.run": handler } = createDoctorCommands({
    dataDir: f.dataDir,
    configDir: f.configDir,
    env: { PATH: bin },
    platform: process.platform,
    secrets: f.secrets,
  });
  const run = async () =>
    /** @type {any} */ (
      await handler({ only: ["plugin_state"] }, /** @type {any} */ ({}))
    ).findings;
  const missing = await run();
  assert.equal(missing.length, 1);
  assert.equal(missing[0].severity, "warn");
  assert.match(missing[0].message, /PATH/);
  const name = process.platform === "win32" ? "plexus.cmd" : "plexus";
  await fs.writeFile(path.join(bin, name), "");
  assert.deepEqual(await run(), []);
});

test("iter:OVERRIDES-8 overrides: a file that is not used is an error that says why, leftover overlays are one warning", async (t) => {
  const f = await install(t);
  const custom = path.join(f.configDir, "custom");
  assert.deepEqual(of(await f.run({ live: {} }), "overrides"), []);
  const send = await fs.readFile(CORE_SEND, "utf8");
  await f.write(
    path.join(custom, "skills", "send", "SKILL.md"),
    send.replace("## Approval", "## Approvals"),
  );
  await f.write(path.join(custom, "roles", "nobody.md"), "# Nobody\n");
  await fs.mkdir(path.join(custom, "overlays", "fragments"), {
    recursive: true,
  });
  const found = of(await f.run({ live: {} }), "overrides");
  assert.deepEqual(
    found.map((x) => x.severity),
    ["error", "error"],
  );
  assert.match(found[0].message, /custom\/roles\/nobody\.md/);
  assert.match(found[1].message, /custom\/skills\/send\/SKILL\.md/);
  assert.match(found[1].message, /"Approval" must stay exactly/);

  await fs.rm(path.join(custom, "skills"), { recursive: true });
  await fs.rm(path.join(custom, "roles"), { recursive: true });
  await f.write(path.join(custom, "overlays", "skills", "send.md"), "x\n");
  await f.write(path.join(custom, "overlays", "roles", "worker.md"), "x\n");
  const old = of(await f.run(), "overrides");
  assert.equal(old.length, 1);
  assert.equal(old[0].severity, "warn");
  assert.match(old[0].message, /custom\/overlays are no longer read/);
  assert.match(old[0].fix ?? "", /whole-file version/);
});

test("iter:OVERRIDES-9 overrides: a warning for each file whose built-in version changed, also with the server stopped", async (t) => {
  const f = await install(t);
  const file = path.join(f.configDir, "custom", "roles", "worker.md");
  await f.write(file, "# Mine\n");
  const seen = (/** @type {string} */ base) =>
    f.sql((db) => {
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(
        "override_bases",
        JSON.stringify({
          "custom/roles/worker.md": { own: sha256("# Mine\n"), base },
        }),
      );
    });
  await seen(sha256(await fs.readFile(CORE_WORKER, "utf8")));
  assert.deepEqual(of(await f.run(), "overrides"), []);
  await seen(sha256("older"));
  const [found, ...more] = of(await f.run(), "overrides");
  assert.deepEqual(more, []);
  assert.equal(found.severity, "warn");
  assert.match(
    found.message,
    /custom\/roles\/worker\.md: the built-in version/,
  );
  assert.match(found.fix ?? "", /Settings > Config files/);
});

test("behaviour:DR-07 a backup 8 days old and no other finding: backup warns and doctor passes; with --check backup it fails", async (t) => {
  const f = await install(t);
  await f.setBackup(NOW - 8 * DAY_MS);
  const r = await f.run({ live: {} });
  assert.deepEqual(
    r.findings.filter((x) => x.severity !== "info").map((x) => x.check),
    ["backup"],
  );
  const [backup] = of(r, "backup");
  assert.equal(backup.severity, "warn");
  assert.equal(backup.fix, "Back up from the dashboard (Settings, Backup)");
  assert.equal(r.ok, true);
  const checked = await f.run({ live: {}, only: ["backup"], strict: true });
  assert.equal(checked.ok, false);
  assert.deepEqual(
    checked.findings.map((x) => x.check),
    ["backup"],
  );
});

test("plan:OP-3b-2 lock: a dead pid, another host, or a live pid /health does not confirm", async (t) => {
  const f = await install(t);
  const lockFile = path.join(f.dataDir, ".plexus", "server.lock");
  await f.write(
    path.join(f.dataDir, ".plexus", "server.json"),
    `${JSON.stringify({ pid: 4242, port: 7420, version: "0.1.0", api: 1, format_version: 1, started: "2027-03-10T08:00:00+00:00" })}\n`,
  );
  /** @param {object} lock @param {Record<string, any>} over */
  const lockRun = async (lock, over) => {
    await f.write(lockFile, `${JSON.stringify(lock)}\n`);
    return of(
      await f.run({ only: ["lock"], version: "0.1.0", ...over }),
      "lock",
    );
  };
  const here = { pid: 4242, host: "here", started: "2027-03-10T08:00:00Z" };
  const base = {
    hostname: "here",
    isAlive: () => true,
    probeHealth: async () => 4242,
  };

  assert.deepEqual(await lockRun(here, { lock: base }), []);
  for (const [name, lock, over] of /** @type {const} */ ([
    ["dead pid", here, { ...base, isAlive: () => false }],
    ["another host", { ...here, host: "elsewhere" }, base],
    ["unconfirmed", here, { ...base, probeHealth: async () => null }],
  ])) {
    const found = await lockRun(lock, { lock: over });
    assert.equal(found.length, 1, name);
    assert.equal(found[0].severity, "error", name);
    assert.equal(found[0].fix, "plexus start --break-lock", name);
  }
  await fs.rm(lockFile);
  assert.deepEqual(of(await f.run({ only: ["lock"] }), "lock"), []);
});

test("plan:OP-3b-3 port: the configured port held by another process", async (t) => {
  const f = await install(t);
  const holder = net.createServer();
  await new Promise((resolve) =>
    holder.listen({ host: "127.0.0.1", port: 0 }, () => resolve(null)),
  );
  t.after(() => new Promise((resolve) => holder.close(() => resolve(null))));
  const port = /** @type {net.AddressInfo} */ (holder.address()).port;
  await f.write(
    path.join(f.configDir, "config", "local.yaml"),
    `server:\n  port: ${port}\n`,
  );
  const found = of(await f.run({ only: ["port"] }), "port");
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "error");
  assert.match(found[0].message, new RegExp(String(port)));
  assert.equal(found[0].fix, "Set server.port in config/local.yaml");
  assert.deepEqual(
    of(await f.run({ only: ["port"], live: {} }), "port"),
    [],
    "the running server holds its own port",
  );
  await new Promise((resolve) => holder.close(() => resolve(null)));
  assert.deepEqual(of(await f.run({ only: ["port"] }), "port"), []);
});

test("plan:OP-3b-4 version_mismatch: the CLI version differs from server.json", async (t) => {
  const f = await install(t);
  assert.deepEqual(
    of(await f.run({ version: "0.2.0" }), "version_mismatch"),
    [],
    "no server.json",
  );
  await f.write(
    path.join(f.dataDir, ".plexus", "server.json"),
    `${JSON.stringify({ pid: 1, port: 7420, version: "0.1.0", api: 1, format_version: 1, started: "2027-03-10T08:00:00+00:00" })}\n`,
  );
  const found = of(await f.run({ version: "0.2.0" }), "version_mismatch");
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "warn");
  assert.match(found[0].message, /0\.1\.0/);
  assert.match(found[0].message, /0\.2\.0/);
  assert.equal(found[0].fix, "plexus restart");
  assert.deepEqual(
    of(await f.run({ version: "0.1.0" }), "version_mismatch"),
    [],
  );
});

test("plan:OP-3b-5 permissions: a launch file missing or out of date; unmapped rules", async (t) => {
  const f = await install(t);
  /** @type {{ role: string, policy: unknown[] }[]} */
  const calls = [];
  const live = {
    cacheDir: path.join(f.rootDir, "cache"),
    /** @param {string} plugin @param {string} method @param {any} params */
    call: async (plugin, method, params) => {
      assert.equal(plugin, "runtime-fake");
      assert.equal(method, "permissions");
      calls.push(params);
      return {
        ok: true,
        launch: {
          files: [
            { name: "settings.json", content: `{"role":"${params.role}"}` },
          ],
          argv: [],
        },
        folder: [],
        // The yolo worker's profile has no deny, so nothing unmapped.
        unmapped:
          params.role === "worker" &&
          params.policy.some((/** @type {any} */ r) => r.effect === "deny")
            ? [{ rule: "read_secret_store", note: "not enforced" }]
            : [],
      };
    },
  };
  const dir = (/** @type {string} */ role) =>
    path.join(f.dataDir, ".plexus", "permissions", "runtime-fake", role);
  for (const role of [
    "orchestrator",
    "job_orchestrator",
    "worker",
    "poll",
    "quick",
  ]) {
    await f.write(path.join(dir(role), "settings.json"), `{"role":"${role}"}`);
  }
  // The yolo worker's profile: role worker, its own folder.
  await f.write(
    path.join(dir("worker-yolo"), "settings.json"),
    '{"role":"worker"}',
  );
  const clean = of(await f.run({ live }), "permissions");
  assert.deepEqual(
    clean.map((x) => x.severity),
    ["info"],
    "only the unmapped rule",
  );
  assert.match(clean[0].message, /read_secret_store/);
  assert.equal(calls.length, 6, "five roles and the profile worker-yolo");
  assert.deepEqual(calls[5].policy, corePolicy("worker-yolo"));

  await f.write(path.join(dir("worker"), "settings.json"), "{}");
  await fs.rm(path.join(dir("poll"), "settings.json"));
  const stale = of(await f.run({ live }), "permissions").filter(
    (x) => x.severity === "warn",
  );
  assert.equal(stale.length, 2);
  assert.ok(stale.every((x) => x.fix === "plexus restart"));
  assert.ok(stale.some((x) => /worker/.test(x.message)));
  assert.ok(stale.some((x) => /poll/.test(x.message)));

  const offline = of(await f.run({ only: ["permissions"] }), "permissions");
  assert.deepEqual(
    offline.map((x) => x.severity),
    ["info"],
    "the runtime plugin is only reachable through the running server",
  );
});

test("plan:OP-3b-7 delivery: overdue messages with counts per mailbox, from doctor.run", async (t) => {
  const f = await install(t);
  const state = openStateDb({ dbPath: stateDbPath(f.dataDir), clock: f.clock });
  // Closed before the temporary folders are removed (Windows).
  try {
    const insert = state.db.prepare(
      "INSERT INTO messages (id, mailbox, kind, from_actor, created_at) VALUES (?, ?, 'chat', 'user', ?)",
    );
    insert.run(id26(1), "role:orchestrator", NOW - 60 * 60 * 1000);
    insert.run(id26(2), "role:orchestrator", NOW - 30 * 60 * 1000);
    insert.run(id26(3), "session:abc", NOW - 20 * 60 * 1000);
    insert.run(id26(4), "session:abc", NOW - 60 * 1000);
    insert.run(id26(5), "user", NOW - 60 * 60 * 1000);
    const { "doctor.run": handler } = createDoctorCommands({
      dataDir: f.dataDir,
      configDir: f.configDir,
      env: {},
      platform: process.platform,
      secrets: f.secrets,
      state,
      clock: f.clock,
    });
    const r = /** @type {any} */ (
      await handler({ only: ["delivery"] }, /** @type {any} */ ({}))
    );
    const found = of(r, "delivery");
    assert.equal(found.length, 1);
    assert.equal(found[0].severity, "warn");
    assert.match(found[0].message, /role:orchestrator\D+2/);
    assert.match(found[0].message, /session:abc\D+1/);
    assert.doesNotMatch(found[0].message, /user/);
    assert.equal(found[0].fix, "Open the dashboard header");

    state.db.exec(
      "INSERT INTO acks (mailbox, acked_seq) VALUES ('role:orchestrator', 99), ('session:abc', 99)",
    );
    const none = /** @type {any} */ (
      await handler({ only: ["delivery"] }, /** @type {any} */ ({}))
    );
    assert.deepEqual(none.findings, []);
  } finally {
    await state.close();
  }
});

test("plan:OP-3b-8 schedules: an entry whose last 3 runs exited failed or timeout", async (t) => {
  const f = await install(t);
  const state = openStateDb({ dbPath: stateDbPath(f.dataDir), clock: f.clock });
  // Closed before the temporary folders are removed (Windows).
  try {
    const insert = state.db.prepare(
      "INSERT INTO events (id, ts, type, actor, data) VALUES (?, ?, 'schedule.run', ?, ?)",
    );
    let n = 0;
    /** @param {string} entry @param {string} exit */
    const ran = (entry, exit) => {
      n += 1;
      insert.run(
        id26(n),
        NOW - 1000 + n,
        `schedule:${entry}`,
        JSON.stringify({ entry, exit, duration_ms: 5 }),
      );
    };
    for (const exit of ["ok", "failed", "timeout", "skipped", "failed"]) {
      ran("poll:integration-github", exit);
    }
    for (const exit of ["failed", "failed", "ok"])
      ran("core:size-report", exit);
    const r = await f.run({ live: { db: state.db }, only: ["schedules"] });
    const found = of(r, "schedules");
    assert.equal(found.length, 1);
    assert.equal(found[0].severity, "warn");
    assert.match(found[0].message, /poll:integration-github/);
    assert.equal(found[0].fix, "plexus doctor --check schedules --json");
  } finally {
    await state.close();
  }
});

test("plan:OP-3b-9 backup: no backup yet, and a recent one", async (t) => {
  const f = await install(t);
  assert.deepEqual(of(await f.run(), "backup"), []);
  await f.setBackup(null);
  const found = of(await f.run(), "backup");
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "warn");
  assert.equal(found[0].fix, "Back up from the dashboard (Settings, Backup)");
  await f.write(
    path.join(f.configDir, "config", "settings.yaml"),
    "backup:\n  warn_after_days: 30\n",
  );
  await f.setBackup(NOW - 8 * DAY_MS);
  assert.deepEqual(of(await f.run(), "backup"), []);
});

test("plan:OP-3b-10 schema: a proposed proposal whose file changed since it was proposed", async (t) => {
  const f = await install(t);
  const folder = `jobs/${JOB_ID}/notes/proposals/tidy`;
  const content = "timezone: UTC\n";
  await f.write(
    path.join(f.dataDir, ...folder.split("/"), "config", "settings.yaml"),
    content,
  );
  await f.sql((db) => {
    db.prepare(
      `INSERT INTO proposals (id, job, run, name, path, session, reason, tier, files, state, created_at)
       VALUES (?, ?, NULL, 'tidy', ?, ?, 'Tidy settings', 'custom', ?, 'proposed', ?)`,
    ).run(
      id26(1),
      JOB_ID,
      folder,
      id26(2),
      JSON.stringify([
        {
          path: "config/settings.yaml",
          sha256: sha256(content),
          base_sha256: null,
        },
      ]),
      NOW,
    );
  });
  assert.deepEqual(
    of(await f.run(), "schema").filter((x) => /tidy/.test(x.message)),
    [],
  );
  await f.write(
    path.join(f.dataDir, ...folder.split("/"), "config", "settings.yaml"),
    "timezone: Europe/London\n",
  );
  const found = of(await f.run(), "schema").filter((x) =>
    /tidy/.test(x.message),
  );
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "warn");
  assert.equal(found[0].fix, "Reject proposal tidy in the dashboard");
});

test("plan:NO-REVIEWER-3 config: a warning names each leftover key of reviewer mode and says what it means now", async (t) => {
  const f = await install(t);
  const file = path.join(f.configDir, "plexus.yaml");
  await f.write(
    file,
    `${PLEXUS_YAML}send_policy:\n  github: {mode: review, reviewer: code}\n  slack: {mode: auto, actions: {post: review, react: auto}}\nreviewers:\n  code: {skill: review-outward, tier: deep}\nagent_mcp:\n  reviewer:\n    stash: {access: write}\n`,
  );
  await f.write(
    path.join(f.configDir, "config", "settings.yaml"),
    "review: {decision_timeout_minutes: 5}\n",
  );
  const found = of(await f.run({ live: {} }), "config");
  const ask = "reviewer mode was removed; the value review now means ask";
  const ignored = "reviewer mode was removed; this key is ignored";
  assert.deepEqual(
    found.map((x) => [x.severity, x.message]),
    [
      ["warn", `send_policy.github.mode: ${ask}`],
      ["warn", `send_policy.github.reviewer: ${ignored}`],
      ["warn", `send_policy.slack.actions.post: ${ask}`],
      ["warn", `reviewers: ${ignored}`],
      ["warn", `agent_mcp.reviewer: ${ignored}`],
      ["warn", `review: ${ignored}`],
    ],
  );
  assert.equal(found[0].fix, `Edit ${file}: send_policy.github.mode`);
});

test("iter:DIRECT-WORK-13 permissions: a repository agents push to whose default branch is not protected", async (t) => {
  const f = await install(t);
  const state = openStateDb({ dbPath: stateDbPath(f.dataDir), clock: f.clock });
  // Closed before the temporary folders are removed (Windows).
  try {
    const insert = state.db.prepare(
      "INSERT INTO ref_cache (key, system, kind, ref_id, fetched_at) VALUES (?, 'github', 'pr', ?, ?)",
    );
    for (const id of ["ex/open#1", "ex/open#2", "ex/safe#1", "ex/gone#1"]) {
      insert.run(`github:pr:${id}`, id, NOW);
    }
    /** @type {any[]} */
    const asked = [];
    const call = async (
      /** @type {string} */ id,
      /** @type {string} */ method,
      /** @type {any} */ params,
    ) => {
      if (id !== "integration-github") return { ok: false, code: "disabled" };
      asked.push({ method, refs: params.refs });
      return {
        ok: true,
        items: params.refs.map((/** @type {any} */ ref) =>
          ref.id === "ex/gone"
            ? { ref, ok: false, code: "not_found" }
            : {
                ref,
                ok: true,
                state: "open",
                detail: {
                  default_branch: "main",
                  protected: ref.id === "ex/safe",
                },
              },
        ),
      };
    };
    const run = () =>
      f.run({ live: { db: state.db, call }, only: ["permissions"] });
    const found = of(await run(), "permissions");
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.equal(found[0].severity, "warn");
    assert.match(found[0].message, /ex\/open.*default branch main/);
    assert.equal(asked[0].method, "refs.get");
    assert.equal(asked[0].refs.length, 3, "each repository once");

    // Nothing is asked when agents do not push themselves.
    await fs.writeFile(
      path.join(f.configDir, "plexus.yaml"),
      `${PLEXUS_YAML}send_policy:\n  github: {actions: {push: ask}}\n`,
    );
    assert.deepEqual(of(await run(), "permissions"), []);
    assert.equal(asked.length, 1);
  } finally {
    await state.close();
  }
});
