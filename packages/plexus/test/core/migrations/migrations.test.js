// OP-2: the start-up format check and migration runner (behaviour
// migrations.md, data operations.md section 1). The format-2 step is the
// worked example in test/fixtures/examples/migrations/.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";
import initialStep from "../../../migrations/0001-initial.mjs";
import {
  createStepContext,
  migrate,
} from "../../../src/core/migrations/index.js";
import {
  openStateDb,
  STATE_TABLES,
} from "../../../src/core/store/state/index.js";
import { GITIGNORE_LINES } from "../../../src/core/write/index.js";
import {
  commitFile,
  createClock,
  createIdGenerator,
  createTempFolders,
  initGitRepo,
  runGit,
} from "../../helpers/index.js";
import { openServerHarness } from "../server/harness.js";

const EXAMPLES = fileURLToPath(
  new URL("../../fixtures/examples/", import.meta.url),
);
const STEP_0002 = (
  await import(
    pathToFileURL(
      path.join(EXAMPLES, "migrations", "0002-report-context-pct.mjs"),
    ).href
  )
).default;

const REPORT_1 = "jobs/node22/runs/3/report.md";
const REPORT_2 = "jobs/api-docs/runs/1/report.md";
const REPORT_1_TEXT = await fs.readFile(path.join(EXAMPLES, REPORT_1), "utf8");
const REPORT_2_TEXT = [
  "---",
  "result: partial",
  "context: {used: ~120k tokens, fresh_recommended: true}",
  "---",
  "# Report: api-docs run 1",
  "",
  "## Result",
  "",
  "partial: the reference pages are drafted.",
  "",
  "## Context",
  "",
  "About 120k tokens used; fresh session recommended: yes.",
  "",
].join("\n");

/** Golden reports after `0002-report-context-pct`. */
const GOLDEN = {
  [REPORT_1]: REPORT_1_TEXT.replace(
    "context: {used: 40%, fresh_recommended: false}",
    "context: {used_pct: 40, fresh_recommended: false}",
  ),
  [REPORT_2]: REPORT_2_TEXT.replace(
    "context: {used: ~120k tokens, fresh_recommended: true}",
    "context: {used_note: ~120k tokens, fresh_recommended: true}",
  ),
};

const START = "2027-03-10T08:01:12.000Z";
const TS = "20270310T080112Z";
const MIGRATE_0002 = "plexus: migrate 0002-report-context-pct (format 1 → 2)";
const BEFORE_2 = "plexus: before migrate to format 2";

/**
 * Data and config folders at format 1, both committed git repositories,
 * with a format-1 `state.db`.
 * @param {import("node:test").TestContext} t
 * @param {{ format?: number, gitCommits?: boolean }} [opts]
 */
async function formatOneFolders(t, opts = {}) {
  const { rootDir, dataDir, configDir, cleanup } = await createTempFolders();
  t.after(cleanup);
  const clock = createClock(START);
  const ids = createIdGenerator({ clock });
  for (const dir of [dataDir, configDir]) await initGitRepo(dir);
  const yaml = YAML.stringify({
    format_version: opts.format ?? 1,
    migrations: ["0001-initial"],
    host: "claude-code",
    runtime: "claude-code",
    plugins: [],
    ...(opts.gitCommits === false ? { git_commits: false } : {}),
  });
  await commitFile(configDir, "plexus.yaml", yaml, "seed config");
  await commitFile(
    dataDir,
    ".gitignore",
    `${GITIGNORE_LINES.data.join("\n")}\n`,
    "seed ignore",
  );
  await commitFile(dataDir, REPORT_1, REPORT_1_TEXT, "seed report 1");
  await commitFile(dataDir, REPORT_2, REPORT_2_TEXT, "seed report 2");
  const dbPath = path.join(dataDir, ".plexus", "state.db");
  await openStateDb({ dbPath, clock, idGenerator: ids }).close();
  withDb(dbPath, (db) => db.exec("PRAGMA user_version = 1"));
  const gitConfig = path.join(rootDir, "empty-gitconfig");
  await fs.writeFile(gitConfig, "");
  const gitEnv = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitConfig };
  /** @param {Record<string, any>} [extra] */
  const run = (extra = {}) =>
    migrate({
      dataDir,
      configDir,
      clock,
      nextId: () => ids.next(),
      gitEnv,
      log: () => {},
      formatVersion: 2,
      steps: [STEP_0002],
      ...extra,
    });
  return { dataDir, configDir, dbPath, run };
}

/** @param {string} dir */
async function subjects(dir) {
  const { stdout } = await runGit(dir, ["log", "--format=%s"]);
  return stdout.split("\n").filter(Boolean);
}

/**
 * @template T
 * @param {string} dbPath
 * @param {(db: DatabaseSync) => T} fn
 */
function withDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** @param {DatabaseSync} db */
function userVersion(db) {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

/** @param {string} dbPath */
function dbState(dbPath) {
  return withDb(dbPath, (db) => ({
    user_version: userVersion(db),
    messageColumns: db
      .prepare("SELECT name FROM pragma_table_info('messages')")
      .all()
      .map((r) => String(r.name)),
    events: db
      .prepare("SELECT type, data FROM events ORDER BY seq")
      .all()
      .map((r) => ({ type: r.type, data: JSON.parse(String(r.data)) })),
  }));
}

/** @param {string} configDir */
async function plexusYaml(configDir) {
  return YAML.parse(
    await fs.readFile(path.join(configDir, "plexus.yaml"), "utf8"),
  );
}

/** @param {string} dataDir */
async function migrateLog(dataDir) {
  const text = await fs.readFile(
    path.join(dataDir, ".plexus", "logs", `migrate-${TS}.log`),
    "utf8",
  );
  return text
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
}

/**
 * Every file and folder under `dir` except `.git` and `.plexus`, with text.
 * @param {string} dir
 * @param {string} prefix
 */
async function tree(dir, prefix) {
  /** @type {Record<string, string>} */
  const out = {};
  /** @param {string} rel */
  async function walk(rel) {
    const entries = await fs.readdir(path.join(dir, rel), {
      withFileTypes: true,
    });
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (child === ".git" || child === ".plexus") continue;
      if (e.isDirectory()) {
        out[`${prefix}${child}/`] = "";
        await walk(child);
      } else {
        out[`${prefix}${child}`] = await fs.readFile(
          path.join(dir, child),
          "utf8",
        );
      }
    }
  }
  await walk("");
  return out;
}

/**
 * The golden folders of MG-01.
 * @param {{ dataDir: string, configDir: string, dbPath: string }} f
 */
async function assertGolden(f) {
  for (const [rel, text] of Object.entries(GOLDEN)) {
    assert.equal(
      await fs.readFile(path.join(f.dataDir, ...rel.split("/")), "utf8"),
      text,
      rel,
    );
  }
  const yaml = await plexusYaml(f.configDir);
  assert.equal(yaml.format_version, 2);
  assert.deepEqual(yaml.migrations, [
    "0001-initial",
    "0002-report-context-pct",
  ]);
  const db = dbState(f.dbPath);
  assert.equal(db.user_version, 2);
  assert.ok(db.messageColumns.includes("priority"));
}

/** A copy of 0002 whose real apply throws after writing its documents. */
function failingAfterWrite(message = "step exploded") {
  return {
    ...STEP_0002,
    /** @param {any} ctx */
    async apply(ctx) {
      const result = await STEP_0002.apply(ctx);
      if (!ctx.dryRun) throw new Error(message);
      return result;
    },
  };
}

test("behaviour:MG-01 a pending step runs after a snapshot and a revert point", async (t) => {
  const f = await formatOneFolders(t);
  await f.run();

  await assertGolden(f);
  const lines = await migrateLog(f.dataDir);
  assert.deepEqual(
    lines.map((l) => l.msg),
    [
      "format_version 1 → 2 (1 step)",
      "dry run 0002-report-context-pct: Report context use as a number; add message priority",
      `update file:${REPORT_2} context.used "~120k tokens" → {"used_note":"~120k tokens","fresh_recommended":true}`,
      `update file:${REPORT_1} context.used "40%" → {"used_pct":40,"fresh_recommended":false}`,
      "ddl table:messages ADD COLUMN priority INTEGER NOT NULL DEFAULT 0",
      "applied 0002-report-context-pct: 3 changes",
    ],
  );
  assert.equal(lines[0].ts, "2027-03-10T08:01:12Z");
  assert.ok(lines.every((l) => l.level === "info"));

  const snapshot = path.join(
    f.dataDir,
    ".plexus",
    "backups",
    `state-1-${TS}.db`,
  );
  assert.equal(withDb(snapshot, userVersion), 1);

  for (const dir of [f.dataDir, f.configDir]) {
    assert.deepEqual((await subjects(dir)).slice(0, 2), [
      MIGRATE_0002,
      BEFORE_2,
    ]);
    const { stdout } = await runGit(dir, ["status", "--porcelain"]);
    assert.equal(stdout, "");
  }
  const { stdout: body } = await runGit(f.dataDir, [
    "log",
    "-1",
    "--format=%b",
  ]);
  assert.ok(body.includes(`update file:${REPORT_1}`));

  assert.deepEqual(
    dbState(f.dbPath).events.filter((e) => e.type === "migration.applied"),
    [
      {
        type: "migration.applied",
        data: { step: "0002-report-context-pct", from: 1, to: 2 },
      },
    ],
  );

  // At format C a second start runs nothing.
  const before = await subjects(f.dataDir);
  await f.run();
  assert.deepEqual(await subjects(f.dataDir), before);
});

test("behaviour:MG-02 a step whose real apply throws leaves plexus.yaml and the database unchanged", async (t) => {
  const f = await formatOneFolders(t);
  const yamlPath = path.join(f.configDir, "plexus.yaml");
  const yamlBefore = await fs.readFile(yamlPath, "utf8");
  await assert.rejects(
    f.run({ steps: [failingAfterWrite()] }),
    /step exploded/,
  );

  assert.equal(await fs.readFile(yamlPath, "utf8"), yamlBefore);
  const db = dbState(f.dbPath);
  assert.equal(db.user_version, 1);
  assert.ok(!db.messageColumns.includes("priority"));
  assert.deepEqual(db.events, []);
  const errors = (await migrateLog(f.dataDir)).filter(
    (l) => l.level === "error",
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0].msg, /0002-report-context-pct.*step exploded/);
  assert.ok(!(await subjects(f.configDir)).includes(MIGRATE_0002));
});

test("behaviour:MG-03 a step interrupted before its transaction committed runs again", async (t) => {
  const f = await formatOneFolders(t);
  // The crash: the documents are written, the transaction never commits.
  await assert.rejects(f.run({ steps: [failingAfterWrite("crash")] }));
  assert.equal(
    await fs.readFile(path.join(f.dataDir, ...REPORT_1.split("/")), "utf8"),
    GOLDEN[REPORT_1],
  );

  await f.run();
  await assertGolden(f);
  assert.equal((await subjects(f.configDir))[0], MIGRATE_0002);
});

test("behaviour:MG-04 each step applied twice to its fixture equals the golden folders", async (t) => {
  // 0002-report-context-pct on the format-1 fixture.
  const f = await formatOneFolders(t);
  for (let i = 0; i < 2; i++) {
    const db = new DatabaseSync(f.dbPath);
    try {
      db.exec("BEGIN IMMEDIATE");
      const ctx = createStepContext({
        dataDir: f.dataDir,
        configDir: f.configDir,
        db,
        dryRun: false,
        log: () => {},
      });
      const { changes } = await STEP_0002.apply(ctx);
      db.exec("COMMIT");
      assert.equal(changes.length, i === 0 ? 3 : 0);
    } finally {
      db.close();
    }
    for (const [rel, text] of Object.entries(GOLDEN)) {
      assert.equal(
        await fs.readFile(path.join(f.dataDir, ...rel.split("/")), "utf8"),
        text,
      );
    }
    assert.ok(dbState(f.dbPath).messageColumns.includes("priority"));
  }

  // 0001-initial on empty folders (format 0).
  const { dataDir, configDir, cleanup } = await createTempFolders();
  t.after(cleanup);
  await fs.mkdir(path.join(dataDir, ".plexus"), { recursive: true });
  await fs.mkdir(configDir, { recursive: true });
  const dbPath = path.join(dataDir, ".plexus", "state.db");
  /** @type {Record<string, string>[]} */
  const trees = [];
  for (let i = 0; i < 2; i++) {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("BEGIN IMMEDIATE");
      const ctx = createStepContext({
        dataDir,
        configDir,
        db,
        dryRun: false,
        log: () => {},
      });
      await initialStep.apply(ctx);
      db.exec("COMMIT");
      const tables = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all()
        .map((r) => String(r.name));
      assert.deepEqual(tables, [...STATE_TABLES]);
    } finally {
      db.close();
    }
    trees.push({
      ...(await tree(dataDir, "data:")),
      ...(await tree(configDir, "config:")),
    });
  }
  assert.deepEqual(trees[1], trees[0]);
  const golden = trees[0];
  assert.deepEqual(YAML.parse(golden["config:plexus.yaml"]), {
    format_version: 1,
    migrations: ["0001-initial"],
  });
  assert.equal(
    golden["data:.gitignore"],
    `${GITIGNORE_LINES.data.join("\n")}\n`,
  );
  assert.equal(
    golden["config:.gitignore"],
    `${GITIGNORE_LINES.config.join("\n")}\n`,
  );
  for (const dir of ["jobs/", "archive/", "actions/", "journal/"]) {
    assert.equal(golden[`data:${dir}`], "", dir);
  }
  assert.equal(golden["config:config/"], "");
  assert.equal(golden["config:custom/"], "");
  assert.deepEqual(
    [initialStep.id, initialStep.from, initialStep.to],
    ["0001-initial", 0, 1],
  );
});

test("behaviour:MG-05 data newer than the server refuses and writes nothing", async (t) => {
  const f = await formatOneFolders(t, { format: 3 });
  const before = {
    data: await subjects(f.dataDir),
    config: await subjects(f.configDir),
  };
  await assert.rejects(f.run(), (err) => {
    const e = /** @type {any} */ (err);
    assert.equal(e.code, "invalid");
    assert.match(
      e.message,
      /data is format 3; this Plexus supports 2; upgrade Plexus/,
    );
    assert.deepEqual(e.details, {
      format_version: 3,
      server_format_version: 2,
      user_version: 1,
    });
    return true;
  });
  assert.deepEqual(await subjects(f.dataDir), before.data);
  assert.deepEqual(await subjects(f.configDir), before.config);
  const entries = await fs.readdir(path.join(f.dataDir, ".plexus"));
  assert.ok(!entries.includes("logs"));
  assert.ok(!entries.includes("backups"));
  assert.equal(dbState(f.dbPath).user_version, 1);
});

test("behaviour:MG-06 a database at another format than plexus.yaml refuses start", async (t) => {
  const h = await openServerHarness(t);
  await fs.writeFile(
    path.join(h.configDir, "plexus.yaml"),
    "format_version: 6\nmigrations: [0001-initial, 0002-ref-cache-detail, 0003-watch-cache, 0004-quick-sessions, 0005-one-home, 0006-later]\ngit_commits: true\n",
  );
  /** @param {any} ctx */
  const atSix = (ctx) => migrate({ ...ctx, formatVersion: 6, steps: [] });
  await assert.rejects(h.start({ migrate: atSix }), (err) => {
    const e = /** @type {any} */ (err);
    assert.equal(e.name, "StartupError");
    assert.equal(e.step, "migrating");
    assert.equal(e.check, "format_version");
    assert.equal(e.cause.code, "invalid");
    assert.deepEqual(e.cause.details, {
      format_version: 6,
      server_format_version: 6,
      user_version: 5,
    });
    return true;
  });
  assert.equal(await h.exists(".plexus/server.json"), false);
});

test("behaviour:MG-08 a later step failing leaves the folders at the earlier step's format", async (t) => {
  const f = await formatOneFolders(t);
  const step3 = {
    id: "0003-broken",
    from: 2,
    to: 3,
    describe: "A step that fails",
    /** @param {any} ctx */
    async apply(ctx) {
      if (!ctx.dryRun) throw new Error("0003 failed");
      return { changes: [] };
    },
  };
  await assert.rejects(
    f.run({ formatVersion: 3, steps: [step3, STEP_0002] }),
    /0003 failed/,
  );
  await assertGolden(f);
  assert.deepEqual((await subjects(f.dataDir)).slice(0, 2), [
    MIGRATE_0002,
    "plexus: before migrate to format 3",
  ]);
  assert.ok(
    !(await subjects(f.configDir)).some((s) => s.includes("0003-broken")),
  );
});

test("plan:OP-2-1 a gap in the step chain refuses before anything is written", async (t) => {
  const f = await formatOneFolders(t);
  await assert.rejects(f.run({ formatVersion: 3 }), (err) => {
    assert.equal(/** @type {any} */ (err).code, "invalid");
    return true;
  });
  assert.equal(dbState(f.dbPath).user_version, 1);
  assert.equal((await subjects(f.dataDir))[0], "seed report 2");
});

test("plan:OP-2-2 a fresh folder with no state.db starts and gets one", async (t) => {
  const h = await openServerHarness(t);
  await fs.rm(path.join(h.dataDir, ".plexus"), {
    recursive: true,
    force: true,
  });
  const server = await h.start();
  assert.ok(server.url);
  await server.close();
  assert.equal(
    withDb(path.join(h.dataDir, ".plexus", "state.db"), userVersion),
    5,
  );
});

test("plan:OP-2-3 a folder with no plexus.yaml refuses", async (t) => {
  const f = await formatOneFolders(t);
  await fs.rm(path.join(f.configDir, "plexus.yaml"));
  await assert.rejects(f.run(), (err) => {
    assert.equal(/** @type {any} */ (err).code, "invalid");
    return true;
  });
});

test("plan:OP-2-4 with git_commits false the step applies and nothing is committed", async (t) => {
  const f = await formatOneFolders(t, { gitCommits: false });
  const before = {
    data: await subjects(f.dataDir),
    config: await subjects(f.configDir),
  };
  await f.run();

  await assertGolden(f);
  assert.deepEqual(await subjects(f.dataDir), before.data);
  assert.deepEqual(await subjects(f.configDir), before.config);
  const { stdout: dataStatus } = await runGit(f.dataDir, [
    "status",
    "--porcelain",
  ]);
  assert.ok(dataStatus.includes(REPORT_1), dataStatus);
  assert.ok(dataStatus.includes(REPORT_2), dataStatus);
  const { stdout: configStatus } = await runGit(f.configDir, [
    "status",
    "--porcelain",
  ]);
  assert.ok(configStatus.includes("plexus.yaml"), configStatus);
});
