// OP-1b: `backup.create` and `storage.compactHistory` (behaviour
// `storage.md` "Backup" and "History compaction", data `operations.md`
// section 3).

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/errors.js";
import {
  createInvoke,
  createTestCredentialSource,
} from "../../../src/core/registry/index.js";
import { LOADED } from "../registry/harness.js";
import {
  DAY_MS,
  folderBytes,
  noise,
  OPTS,
  openStorageHarness,
  USER,
} from "./backup-harness.js";

const ATTACHMENT = "jobs/node22/runs/1/attachments/screen.txt";
const BIG = "jobs/node22/runs/1/big.log";

/** @param {string} file */
async function sha256(file) {
  return createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");
}

/** @param {string} file */
const exists = (file) =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

/**
 * Every file under `dir`, relative with `/`.
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {Promise<string[]>}
 */
async function listFiles(dir, prefix = "") {
  /** @type {string[]} */
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory())
      out.push(...(await listFiles(path.join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out.sort();
}

/**
 * A backup target folder with an attachment and `config/local.yaml` in place.
 * @param {import("./backup-harness.js").StorageHarness} h
 */
async function prepare(h) {
  await h.w.put(ATTACHMENT, "attached\n");
  await h.w.put("config/local.yaml", "server:\n  port: 7421\n", h.w.configDir);
  const dir = path.join(h.rootDir, "backups");
  await fs.mkdir(dir);
  return dir;
}

test(
  "ST-06 backup.create writes bundles, the database, attachments, local.yaml and a matching manifest",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await prepare(h);
    await fs.writeFile(
      path.join(h.w.dataDir, ".plexus", "agent.token"),
      "pxa_x\n",
    );
    await h.w.put("notes/outside.md", "written outside\n");

    const result = await h.ok("backup.create", { dir });

    const folder = path.join(dir, "plexus-backup-20270303T100200Z");
    assert.equal(result.path, folder);
    assert.equal(result.bundle, "data.bundle");
    assert.equal(result.config_bundle, "config.bundle");
    assert.equal(result.database, "state.db");
    assert.equal(result.attachments, true);
    assert.equal(result.at, "2027-03-03T10:02:00+00:00");
    assert.ok(result.bytes > 0);
    const files = await listFiles(folder);
    for (const want of [
      "data.bundle",
      "config.bundle",
      "state.db",
      `attachments/${ATTACHMENT}`,
      "config/local.yaml",
      "manifest.json",
    ]) {
      assert.ok(files.includes(want), `${want} in ${files.join(", ")}`);
    }
    assert.ok(!files.some((f) => f.endsWith("agent.token")), files.join(", "));
    const manifest = JSON.parse(
      await fs.readFile(path.join(folder, "manifest.json"), "utf8"),
    );
    assert.equal(manifest.format_version, 5);
    assert.equal(manifest.plexus_version, "1.0.0");
    assert.equal(manifest.attachments, true);
    assert.equal(
      manifest.git_head,
      (await h.git(h.w.dataDir, ["rev-parse", "HEAD"])).trim(),
    );
    assert.deepEqual(
      Object.keys(manifest.files).sort(),
      files.filter((f) => f !== "manifest.json"),
    );
    for (const [rel, hash] of Object.entries(manifest.files)) {
      assert.equal(
        await sha256(path.join(folder, ...rel.split("/"))),
        hash,
        rel,
      );
    }
    assert.equal(h.meta("last_backup_at"), String(h.w.clock.nowMs()));
    assert.equal(h.meta("last_backup_dir"), dir);
    const events = h.w.all(
      "SELECT type, data FROM events WHERE type = 'backup.created'",
    );
    assert.equal(events.length, 1);
    assert.deepEqual(JSON.parse(events[0].data), {
      dir: folder,
      attachments: true,
    });
    // Outside writes were committed before the bundle was made.
    // Only the backup's own journal line is left for the next commit.
    assert.equal(await h.w.status(), "?? journal/2027-03-03.md\n");
    assert.match(
      await h.git(folder, ["bundle", "list-heads", "data.bundle"]),
      new RegExp(manifest.git_head),
    );
  },
);

test(
  "ST-07 backup.create with no_attachments leaves attachments out and the manifest says so",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await prepare(h);

    const result = await h.ok("backup.create", { dir, no_attachments: true });

    assert.equal(result.attachments, false);
    assert.equal(await exists(path.join(result.path, "attachments")), false);
    const manifest = JSON.parse(
      await fs.readFile(path.join(result.path, "manifest.json"), "utf8"),
    );
    assert.equal(manifest.attachments, false);
    assert.ok(
      !Object.keys(manifest.files).some((f) => f.startsWith("attachments/")),
    );
  },
);

test(
  "ST-08 a failure while copying attachments leaves no .partial folder and last_backup_at unchanged",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await prepare(h);
    h.setMeta("last_backup_at", "1000");
    h.inject.copyFile = async (src, dst) => {
      if (src.includes("attachments")) throw new Error("disk full");
      await fs.copyFile(src, dst);
    };

    const res = await h.call("backup.create", { dir });

    assert.equal(res.ok, false);
    assert.equal(res.error.code, "invalid");
    assert.deepEqual(await fs.readdir(dir), []);
    assert.equal(h.meta("last_backup_at"), "1000");
    assert.equal(h.meta("last_backup_dir"), null);
  },
);

test(
  "plan:OP-1b-1 backup.create refuses a relative, missing or inside folder and writes nothing",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const relative = await h.call("backup.create", { dir: "backups" });
    assert.equal(relative.error.code, "invalid");
    const missing = await h.call("backup.create", {
      dir: path.join(h.rootDir, "nowhere"),
    });
    assert.equal(missing.error.code, "not_found");
    const inside = path.join(h.w.dataDir, "notes");
    await fs.mkdir(inside);
    const refused = await h.call("backup.create", { dir: inside });
    assert.equal(refused.error.code, "invalid");
    assert.deepEqual(await fs.readdir(inside), []);
    assert.equal(h.meta("last_backup_at"), null);
  },
);

/**
 * A data repository with a large committed file that is deleted again, and
 * a backup made an hour ago.
 * @param {import("./backup-harness.js").StorageHarness} h
 */
async function withDroppedFile(h) {
  await h.commit(BIG, noise(2_000_000, "big"), "add big log");
  await h.commit("jobs/node22/notes.md", "keep\n", "add notes");
  await h.remove(BIG, "drop big log");
  h.setMeta("last_backup_at", String(h.w.clock.nowMs() - 3_600_000));
}

test(
  "ST-12 storage.compactHistory is refused when the last backup is 2 days old",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    await withDroppedFile(h);
    h.setMeta("last_backup_at", String(h.w.clock.nowMs() - 2 * DAY_MS));

    const res = await h.call("storage.compactHistory", { paths: [BIG] });

    assert.equal(res.ok, false);
    assert.equal(res.error.code, "conflict");
  },
);

test(
  "ST-13 storage.compactHistory refuses a path that exists in the working tree",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    await withDroppedFile(h);

    const res = await h.call("storage.compactHistory", {
      paths: ["jobs/node22/notes.md"],
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.code, "invalid");
  },
);

test(
  "plan:OP-1b-2 storage.compactHistory refuses a glob that matches a card, report or action",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    await h.commit("jobs/old/job.md", "card\n", "add old card");
    await h.remove("jobs/old/job.md", "drop old card");
    h.setMeta("last_backup_at", String(h.w.clock.nowMs() - 3_600_000));

    const res = await h.call("storage.compactHistory", {
      paths: ["jobs/old/**"],
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.code, "invalid");
  },
);

test(
  "ST-14 a plan used after 11 minutes is refused as expired",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    await withDroppedFile(h);
    const preview = await h.ok("storage.compactHistory", { paths: [BIG] });
    assert.equal(preview.applied, false);
    assert.match(preview.plan_sha256, /^[0-9a-f]{64}$/);
    const head = (await h.git(h.w.dataDir, ["rev-parse", "HEAD"])).trim();

    h.w.clock.advance(11 * 60_000);
    const res = await h.call("storage.compactHistory", {
      paths: [BIG],
      plan: preview.plan_sha256,
    });

    assert.equal(res.ok, false);
    assert.equal(res.error.code, "conflict");
    assert.match(res.error.message, /expired/);
    assert.equal(
      (await h.git(h.w.dataDir, ["rev-parse", "HEAD"])).trim(),
      head,
    );
  },
);

test("plan:OP-1b-3 a plan is refused once HEAD has moved", OPTS, async (t) => {
  const h = await openStorageHarness(t);
  await withDroppedFile(h);
  const preview = await h.ok("storage.compactHistory", { paths: [BIG] });
  await h.commit("jobs/node22/more.md", "more\n", "add more");

  const res = await h.call("storage.compactHistory", {
    paths: [BIG],
    plan: preview.plan_sha256,
  });

  assert.equal(res.ok, false);
  assert.equal(res.error.code, "conflict");
});

test(
  "ST-15 a confirmed compaction drops the paths from every commit, refuses writes meanwhile and shrinks .git",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    await withDroppedFile(h);
    const gitDir = path.join(h.w.dataDir, ".git");
    await h.git(h.w.dataDir, ["gc", "-q"]);
    const before = await folderBytes(gitDir);
    const subjects = await h.w.subjects();

    const preview = await h.ok("storage.compactHistory", { paths: [BIG] });
    assert.deepEqual(preview.paths, [BIG]);
    assert.equal(preview.commits_rewritten, 2);
    assert.ok(
      preview.bytes_reclaimable >= 1_900_000,
      String(preview.bytes_reclaimable),
    );

    /** @type {any[]} */
    const during = [];
    h.hooks.beforeGit = async (args) => {
      if (during.length > 0 || !args.includes("update-ref")) return;
      during.push(await h.call("job.log", { id: "node22", text: "during" }));
      during.push(
        await h.w.wp.run({ command: "job.log", actor: "user" }).then(
          () => ({ ok: true }),
          (err) => ({ ok: false, code: err.code }),
        ),
      );
    };
    const result = await h.ok("storage.compactHistory", {
      paths: [BIG],
      plan: preview.plan_sha256,
    });
    h.hooks.beforeGit = undefined;

    assert.equal(result.applied, true);
    assert.equal(result.plan_sha256, preview.plan_sha256);
    assert.deepEqual(result.paths, [BIG]);
    assert.ok(result.commits_rewritten >= 2);
    assert.equal(during.length, 2);
    assert.equal(during[0].ok, false);
    assert.equal(during[0].error.code, "conflict");
    assert.equal(during[1].ok, false);
    assert.equal(during[1].code, "conflict");

    const touched = await h.git(h.w.dataDir, [
      "log",
      "--all",
      "--format=%H",
      "--name-only",
      "--",
      BIG,
    ]);
    assert.equal(touched.trim(), "");
    const objects = await h.git(h.w.dataDir, [
      "rev-list",
      "--all",
      "--objects",
    ]);
    assert.ok(!objects.includes("big.log"), objects);
    assert.deepEqual(await h.w.subjects(), subjects);
    assert.equal(
      (
        await h.git(h.w.dataDir, [
          "for-each-ref",
          "refs/plexus",
          "refs/original",
        ])
      ).trim(),
      "",
    );
    // Only the compaction's own journal line is left for the next commit.
    assert.equal(await h.w.status(), "?? journal/2027-03-03.md\n");
    const after = await folderBytes(gitDir);
    assert.ok(after < before - 1_000_000, `${before} -> ${after}`);
    const events = h.w.all(
      "SELECT data FROM events WHERE type = 'history.compacted'",
    );
    assert.equal(events.length, 1);
    assert.deepEqual(JSON.parse(events[0].data), {
      paths: [BIG],
      commits_rewritten: result.commits_rewritten,
    });
    assert.equal(h.maintenance.active, false);
    assert.equal(
      (await h.call("job.log", { id: "node22", text: "after" })).ok,
      true,
    );
  },
);

test(
  "plan:OP-1b-7 maintenance refuses a write command with conflict; other unlisted codes stay internal",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    h.maintenance.active = true;
    const refused = await h.call("job.log", { id: "node22", text: "x" });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "conflict");
    assert.equal(refused.error.message, "maintenance in progress");
    assert.equal((await h.call("job.list", {})).ok, true);
    h.maintenance.active = false;

    const invoke = createInvoke({
      registry: LOADED,
      credentials: createTestCredentialSource({
        tokens: new Map([[USER, { credential: "user" }]]),
      }),
      handlers: {
        "job.log": () => {
          throw new CommandError("conflict", "not listed for job.log");
        },
      },
      state: h.w.state,
      writePath: h.w.wp,
      ids: () => "01JQ9C4RXT2M8B5K7Q3W1Z6Y99",
      log: () => {},
    });
    const plain = await invoke(
      "job.log",
      { id: "node22", text: "x" },
      { transport: "http", token: USER },
    );
    assert.equal(plain.ok, false);
    assert.equal(plain.error.code, "internal");
  },
);
