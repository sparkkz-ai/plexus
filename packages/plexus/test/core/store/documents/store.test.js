import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  createDocumentStore,
  documentRev,
  StoreError,
} from "../../../../src/core/store/documents/index.js";
import { createClock, createTempFolders } from "../../../helpers/index.js";
import { skipOn } from "../../../helpers/platform.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(__dirname, "../../../fixtures/examples");

const HOUR = 60 * 60 * 1000;

/** @param {string} rel */
function readExample(rel) {
  return fs.readFile(path.join(EXAMPLES, ...rel.split("/")), "utf8");
}

/** Deterministic 8-hex source. */
function hexSource() {
  let n = 0;
  return () => (++n).toString(16).padStart(8, "0");
}

/**
 * @param {import("node:test").TestContext} t
 * @param {Record<string, unknown>} [extra]
 */
async function setup(t, extra = {}) {
  const folders = await createTempFolders(t);
  await fs.mkdir(folders.dataDir, { recursive: true });
  await fs.mkdir(folders.configDir, { recursive: true });
  const clock = createClock("2027-03-02T10:00:00.000Z");
  const store = createDocumentStore({
    dataDir: folders.dataDir,
    configDir: folders.configDir,
    clock,
    randomHex: hexSource(),
    ...extra,
  });
  return { ...folders, clock, store };
}

/** @param {string} dataDir */
async function seedCard(dataDir) {
  const dir = path.join(dataDir, "jobs", "node22");
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, "job.md");
  await fs.writeFile(file, await readExample("jobs/node22/job.md"));
  return file;
}

/** @param {unknown} err */
function isConflict(err) {
  return err instanceof StoreError && err.code === "conflict";
}

test("data:rev-format", async (t) => {
  const bytes = Buffer.from("---\ntitle: x\n---\n", "utf8");
  const full = createHash("sha256").update(bytes).digest("hex");
  assert.equal(documentRev(bytes), full.slice(0, 16));
  assert.match(documentRev(bytes), /^[0-9a-f]{16}$/);

  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const onDisk = await fs.readFile(file);
  const read = await store.read(file);
  assert.equal(read?.rev, documentRev(onDisk));
  assert.equal(read?.text, onDisk.toString("utf8"));
});

test("data:rev-missing", async (t) => {
  const { dataDir, store } = await setup(t);
  assert.equal(await store.read(path.join(dataDir, "STATE.md")), null);
});

test("data:read-outside-edit a read sees an edit of the same length with the same modification time", async (t) => {
  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const at = new Date("2027-03-02T10:00:00.000Z");
  await fs.utimes(file, at, at);
  const before = String((await store.read(file))?.text);
  const after = before.replace("node22", "node23");
  assert.equal(after.length, before.length);
  assert.notEqual(after, before);
  await fs.writeFile(file, after);
  await fs.utimes(file, at, at);
  assert.equal((await store.read(file))?.text, after);
});

test("data:rev-write", async (t) => {
  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const result = await store.setSection(
    file,
    "Job card",
    "Next steps",
    "Pin the image digest.",
  );
  const onDisk = await fs.readFile(file);
  assert.equal(result.rev, documentRev(onDisk));
  assert.equal((await store.read(file))?.rev, result.rev);
});

test("data:conflict-stale", async (t) => {
  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const before = await fs.readFile(file, "utf8");
  const current = await store.read(file);
  await assert.rejects(
    store.setSection(file, "Job card", "Next steps", "Stale write.", {
      expectRev: "0000000000000000",
    }),
    (/** @type {any} */ err) => {
      assert.ok(isConflict(err));
      assert.deepEqual(err.details, { current_rev: current?.rev });
      assert.equal(err.currentContent, before);
      return true;
    },
  );
  assert.equal(await fs.readFile(file, "utf8"), before);
});

test("data:conflict-stale-write", async (t) => {
  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const before = await fs.readFile(file, "utf8");
  await assert.rejects(
    store.write(file, before.replace("waiting", "active"), "Job card", {
      expectRev: "ffffffffffffffff",
    }),
    isConflict,
  );
  assert.equal(await fs.readFile(file, "utf8"), before);
});

test("data:conflict-matching", async (t) => {
  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const current = await store.read(file);
  const result = await store.setSection(
    file,
    "Job card",
    "Next steps",
    "Pin the image digest.",
    { expectRev: current?.rev },
  );
  assert.notEqual(result.rev, current?.rev);
  const text = await fs.readFile(file, "utf8");
  assert.match(text, /## Next steps\n\nPin the image digest\.\n/);
});

test("data:conflict-update-front-matter", async (t) => {
  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const current = await store.read(file);
  await store.update(
    file,
    "Job card",
    (doc) => {
      doc.frontMatter = { ...doc.frontMatter, status: "active" };
      delete doc.frontMatter.waiting_on;
      return doc;
    },
    { expectRev: current?.rev },
  );
  const loaded = await store.load(file, "Job card");
  assert.equal(loaded.doc.frontMatter?.status, "active");
  assert.match(loaded.text, /^---\ntype: task\nstatus: active\n/);
  await assert.rejects(
    store.update(file, "Job card", (doc) => doc, { expectRev: current?.rev }),
    isConflict,
  );
});

test("data:atomic-temp-name", async (t) => {
  /** @type {string[]} */
  const renamed = [];
  const fsx = {
    ...fs,
    /** @param {string} from @param {string} to */
    rename: async (from, to) => {
      renamed.push(path.basename(from));
      return fs.rename(from, to);
    },
  };
  const { dataDir, store } = await setup(t, { fs: fsx });
  await store.write(
    path.join(dataDir, "STATE.md"),
    "Handover prose.\n",
    "Handover",
  );
  assert.deepEqual(renamed, [".STATE.md.plexus-tmp-00000001"]);
  assert.deepEqual(await fs.readdir(dataDir), ["STATE.md"]);
});

test("data:atomic-crash-before-rename", async (t) => {
  const crash = new Error("simulated crash");
  const fsx = {
    ...fs,
    rename: async () => {
      throw crash;
    },
    // The process is gone: nothing tidies the temporary file.
    unlink: async () => {},
  };
  const { dataDir, configDir, store } = await setup(t, { fs: fsx });
  const file = await seedCard(dataDir);
  const before = await fs.readFile(file, "utf8");
  await assert.rejects(
    store.setSection(file, "Job card", "Next steps", "Never lands."),
    (err) => err === crash,
  );
  assert.equal(await fs.readFile(file, "utf8"), before);
  const dir = path.dirname(file);
  const temp = (await fs.readdir(dir)).filter((n) =>
    n.startsWith(".job.md.plexus-tmp-"),
  );
  assert.deepEqual(temp, [".job.md.plexus-tmp-00000001"]);

  // Start-up clean-up with the temporary file's age set by the clock.
  const tempPath = path.join(dir, temp[0]);
  const written = new Date("2027-03-02T10:00:00.000Z");
  await fs.utimes(tempPath, written, written);
  const clock = createClock("2027-03-02T10:59:00.000Z");
  const restarted = createDocumentStore({ dataDir, configDir, clock });
  assert.deepEqual(await restarted.cleanTemp(), []);
  assert.ok((await fs.readdir(dir)).includes(temp[0]));
  clock.set(written.getTime() + HOUR + 1000);
  assert.deepEqual(await restarted.cleanTemp(), [tempPath]);
  assert.ok(!(await fs.readdir(dir)).includes(temp[0]));
  assert.equal(await fs.readFile(file, "utf8"), before);
});

test("data:atomic-rename-failure-removes-temp", async (t) => {
  const fsx = {
    ...fs,
    rename: async () => {
      throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
    },
  };
  const { dataDir, store } = await setup(t, { fs: fsx });
  await assert.rejects(
    store.write(path.join(dataDir, "STATE.md"), "Prose.\n", "Handover"),
    (/** @type {any} */ err) => err.code === "ENOSPC",
  );
  assert.deepEqual(await fs.readdir(dataDir), []);
});

test("data:atomic-windows-retry", async (t) => {
  let calls = 0;
  /** @type {number[]} */
  const delays = [];
  const fsx = {
    ...fs,
    /** @param {string} from @param {string} to */
    rename: async (from, to) => {
      calls++;
      if (calls < 4) {
        throw Object.assign(new Error("locked"), { code: "EPERM" });
      }
      return fs.rename(from, to);
    },
  };
  const { dataDir, store } = await setup(t, {
    fs: fsx,
    sleep: async (/** @type {number} */ ms) => {
      delays.push(ms);
    },
  });
  await store.write(path.join(dataDir, "STATE.md"), "Prose.\n", "Handover");
  assert.equal(calls, 4);
  assert.deepEqual(delays, [25, 50, 100]);
  assert.equal(
    await fs.readFile(path.join(dataDir, "STATE.md"), "utf8"),
    "Prose.\n",
  );
});

test("data:atomic-windows-retry-gives-up", async (t) => {
  let calls = 0;
  /** @type {number[]} */
  const delays = [];
  const fsx = {
    ...fs,
    rename: async () => {
      calls++;
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    },
  };
  const { dataDir, store } = await setup(t, {
    fs: fsx,
    sleep: async (/** @type {number} */ ms) => {
      delays.push(ms);
    },
  });
  await assert.rejects(
    store.write(path.join(dataDir, "STATE.md"), "Prose.\n", "Handover"),
    (/** @type {any} */ err) => err.code === "EBUSY",
  );
  assert.equal(calls, 6);
  assert.deepEqual(delays, [25, 50, 100, 200, 400]);
});

/** @param {"win32" | "linux"} platform */
async function folderSyncs(t, platform) {
  /** @type {string[]} */
  const opened = [];
  const fsx = {
    ...fs,
    /** @param {string} p @param {any} flags */
    open: async (p, flags) => {
      opened.push(p);
      return fs.open(p, flags);
    },
  };
  const { dataDir, store } = await setup(t, { fs: fsx, platform });
  await store.write(path.join(dataDir, "STATE.md"), "Prose.\n", "Handover");
  return opened.filter((p) => p === dataDir).length;
}

// Opens and fsyncs a real folder handle, which Windows refuses (EPERM);
// data:atomic-folder-fsync-skipped-win32 covers the Windows behaviour.
skipOn(["win32"], "data:atomic-folder-fsync", async (t) => {
  assert.equal(await folderSyncs(t, "linux"), 1);
});

test("data:atomic-folder-fsync-skipped-win32", async (t) => {
  assert.equal(await folderSyncs(t, "win32"), 0);
});

test("data:atomic-cleanup-only-temp-files", async (t) => {
  const { dataDir, configDir, clock, store } = await setup(t);
  const old = new Date(clock.nowMs() - 2 * HOUR);
  const files = [
    path.join(dataDir, "jobs", "a", ".job.md.plexus-tmp-0badf00d"),
    path.join(configDir, "config", ".settings.yaml.plexus-tmp-deadbeef"),
    path.join(dataDir, "jobs", "a", "job.md"),
    path.join(dataDir, "jobs", "a", ".job.md.plexus-tmp-xyz"),
  ];
  for (const f of files) {
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, "x");
    await fs.utimes(f, old, old);
  }
  const removed = await store.cleanTemp();
  assert.deepEqual(removed.sort(), [files[0], files[1]].sort());
  for (const f of files.slice(2)) await fs.access(f);
});

test("behaviour:ZN-02", async (t) => {
  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const first = await store.read(file);
  assert.equal((await store.read(file))?.rev, first?.rev);

  // Same size, different bytes, different mtime: picked up.
  const text = await fs.readFile(file, "utf8");
  const edited = text.replace("waiting", "WAITING");
  assert.equal(edited.length, text.length);
  await fs.writeFile(file, edited);
  const later = new Date("2030-01-01T00:00:00.000Z");
  await fs.utimes(file, later, later);
  const second = await store.read(file);
  assert.notEqual(second?.rev, first?.rev);
  assert.equal(second?.rev, documentRev(Buffer.from(edited, "utf8")));
  assert.equal(second?.text, edited);

  // Different size: picked up.
  await fs.appendFile(file, "\nMore.\n");
  const third = await store.read(file);
  assert.notEqual(third?.rev, second?.rev);
  assert.equal(third?.rev, documentRev(await fs.readFile(file)));
});

test("behaviour:ZN-04", async (t) => {
  const { dataDir, store } = await setup(t);
  const file = await seedCard(dataDir);
  const broken = (await fs.readFile(file, "utf8")).replace(
    "status: waiting",
    "status: [not, a, status",
  );
  await fs.writeFile(file, broken);
  await assert.rejects(
    store.setSection(file, "Job card", "Next steps", "Anything."),
    (/** @type {any} */ err) => {
      assert.equal(err.code, "invalid");
      assert.match(err.message, /jobs\/node22\/job\.md/);
      return true;
    },
  );
  assert.equal(await fs.readFile(file, "utf8"), broken);
  const raw = await store.read(file);
  assert.equal(raw?.text, broken);
});

test("behaviour:ZN-05", async (t) => {
  const { dataDir, store } = await setup(t);
  const card = await seedCard(dataDir);
  const cardBefore = await fs.readFile(card);
  const state = path.join(dataDir, "STATE.md");
  const brief = path.join(dataDir, "jobs", "node22", "runs", "4", "brief.md");

  const set = store.writeSet();
  await set.setSection(card, "Job card", "Next steps", "Step 2 text.");
  await set.setSection(card, "Job card", "Card", "Second write, same file.");
  await set.write(state, "Handover.\n", "Handover");
  await set.write(
    brief,
    await readExample("jobs/node22/runs/3/brief.md"),
    "Brief",
  );
  assert.deepEqual(set.paths, [card, state, brief]);
  assert.notDeepEqual(await fs.readFile(card), cardBefore);

  // Step 3 failed: put every file back.
  await set.restore();
  assert.deepEqual(await fs.readFile(card), cardBefore);
  await assert.rejects(fs.access(state), { code: "ENOENT" });
  await assert.rejects(fs.access(brief), { code: "ENOENT" });
  assert.equal((await store.read(card))?.rev, documentRev(cardBefore));
});

// data/README.md section 2: one test per zone for server document writes.

test("data:zone-config-allowed", async (t) => {
  const { configDir, store } = await setup(t);
  const allowed = [
    path.join(configDir, "plexus.yaml"),
    path.join(configDir, "config", "profile.md"),
    path.join(configDir, "custom", "fragments", "tone.md"),
  ];
  for (const p of allowed) assert.doesNotThrow(() => store.checkZone(p), p);
  await store.write(allowed[1], "Profile prose.\n", "Profile");
  assert.equal(await fs.readFile(allowed[1], "utf8"), "Profile prose.\n");
});

test("data:zone-config-refused", async (t) => {
  const { configDir, store } = await setup(t);
  for (const p of [
    path.join(configDir, ".git", "config"),
    path.join(configDir, "stray.md"),
  ]) {
    assert.throws(
      () => store.checkZone(p),
      (/** @type {any} */ err) => err.code === "internal",
      p,
    );
  }
});

test("data:zone-server-allowed", async (t) => {
  const { dataDir, store } = await setup(t);
  const allowed = [
    ".gitignore",
    "STATE.md",
    "jobs/node22/job.md",
    "jobs/node22/charter.md",
    "jobs/node22/history.md",
    "jobs/node22/runs/3/brief.md",
    "jobs/node22/runs/3/report.md",
    "jobs/node22/runs/3/run.json",
    "archive/2027/node22/job.md",
    "archive/2027/node22/runs/3/report.md",
    "actions/2027-03/01JQ9E0000000000000000000A.md",
    "journal/2027-03-02.md",
    ".plexus/server.json",
    ".plexus/cache/x.json",
  ];
  for (const rel of allowed) {
    assert.doesNotThrow(
      () => store.checkZone(path.join(dataDir, ...rel.split("/"))),
      rel,
    );
  }
  const file = path.join(dataDir, "journal", "2027-03-02.md");
  await store.write(
    file,
    "# 2027-03-02\n\n- 10:00 node22: run 4 created\n",
    "Journal day",
  );
  await fs.access(file);
});

test("data:zone-server-refused", async (t) => {
  const { dataDir, store } = await setup(t);
  for (const rel of [
    ".git/HEAD",
    "stray.md",
    "jobs/node22/other.md",
    "jobs/node22/runs/3/other.md",
  ]) {
    assert.throws(
      () => store.checkZone(path.join(dataDir, ...rel.split("/"))),
      (/** @type {any} */ err) => err.code === "internal",
      rel,
    );
  }
});

test("data:zone-workspace-refused", async (t) => {
  const { dataDir, store } = await setup(t);
  const refused = [
    "jobs/node22/notes/runner-image.md",
    "jobs/node22/notes/proposals/tone/custom/fragments/tone.md",
    "jobs/node22/runs/3/work/plan.md",
    "jobs/node22/runs/3/attachments/log.txt",
    "archive/2027/node22/notes/runner-image.md",
    "archive/2027/node22/runs/3/work/plan.md",
    "archive/2027/node22/runs/3/attachments/log.txt",
  ];
  for (const rel of refused) {
    assert.throws(
      () => store.checkZone(path.join(dataDir, ...rel.split("/"))),
      (/** @type {any} */ err) =>
        err instanceof StoreError && err.code === "internal",
      rel,
    );
  }
  const file = path.join(dataDir, ...refused[2].split("/"));
  await assert.rejects(
    store.write(file, "## Plan\n\nText.\n", "Work file"),
    (/** @type {any} */ err) => err.code === "internal",
  );
  await assert.rejects(fs.access(file), { code: "ENOENT" });
});

test("data:zone-outside-refused", async (t) => {
  const { rootDir, dataDir, store } = await setup(t);
  for (const p of [
    path.join(rootDir, "elsewhere.md"),
    path.join(dataDir, "..", "elsewhere.md"),
    path.join(dataDir, "jobs", "..", "..", "x", "job.md"),
  ]) {
    assert.throws(
      () => store.checkZone(p),
      (/** @type {any} */ err) => err.code === "internal",
      p,
    );
  }
});

// Added in run 2 for review:DS-3b#1 finding 1: the zone check must not follow
// symbolic links (behaviour/zones.md rule 3, data/operations.md section 4).
// Folder links use junctions, which Windows creates without privileges.

/**
 * @param {string} target
 * @param {string} link
 */
async function linkFolder(target, link) {
  await fs.mkdir(path.dirname(link), { recursive: true });
  await fs.symlink(target, link, "junction");
}

/** @param {unknown} err */
function isRefused(err) {
  return err instanceof StoreError && err.code === "internal";
}

test("data:zone-symlink-refused run folder outside the data folder", async (t) => {
  const { rootDir, dataDir, store } = await setup(t);
  const outside = path.join(rootDir, "outside");
  await fs.mkdir(outside);
  await linkFolder(outside, path.join(dataDir, "jobs", "a", "runs", "9"));
  const brief = path.join(dataDir, "jobs", "a", "runs", "9", "brief.md");
  await assert.rejects(
    store.write(brief, "Brief prose.\n", "Brief"),
    isRefused,
  );
  const set = store.writeSet();
  await assert.rejects(set.write(brief, "Brief prose.\n", "Brief"), isRefused);
  assert.deepEqual(await fs.readdir(outside), []);
});

test("data:zone-symlink-refused job folder into notes", async (t) => {
  const { dataDir, store } = await setup(t);
  const notes = path.join(dataDir, "jobs", "b", "notes");
  await fs.mkdir(notes, { recursive: true });
  await linkFolder(notes, path.join(dataDir, "jobs", "c"));
  const charter = path.join(dataDir, "jobs", "c", "charter.md");
  await assert.rejects(
    store.setSection(charter, "Charter", "Goal", "Text.\n"),
    isRefused,
  );
  await assert.rejects(
    store.update(charter, "Charter", (doc) => doc),
    isRefused,
  );
  assert.deepEqual(await fs.readdir(notes), []);
});

test("data:zone-symlink-refused lexical .. through a link stays in place", async (t) => {
  const { rootDir, dataDir, store } = await setup(t);
  const outside = path.join(rootDir, "outside", "deep");
  await fs.mkdir(outside, { recursive: true });
  await linkFolder(outside, path.join(dataDir, "jobs", "x", "notes"));
  const file = path.join(dataDir, "jobs", "x", "notes", "..", "history.md");
  await store.write(file, "# History\n", "History");
  await fs.access(path.join(dataDir, "jobs", "x", "history.md"));
  assert.deepEqual(await fs.readdir(path.join(rootDir, "outside")), ["deep"]);
});

// File symbolic links need a privilege on Windows, and junctions are folders only.
skipOn(
  "win32",
  "data:zone-symlink-refused target file is a link",
  async (t) => {
    const { rootDir, dataDir, store } = await setup(t);
    const outside = path.join(rootDir, "outside.md");
    await fs.writeFile(outside, "Outside.\n");
    await fs.mkdir(path.join(dataDir, "jobs", "a"), { recursive: true });
    const card = path.join(dataDir, "jobs", "a", "job.md");
    await fs.symlink(outside, card);
    await assert.rejects(
      store.setSection(card, "Job card", "Card", "Text."),
      isRefused,
    );
    await assert.rejects(
      store.write(card, await readExample("jobs/node22/job.md"), "Job card"),
      isRefused,
    );
    assert.equal(await fs.readFile(outside, "utf8"), "Outside.\n");
    assert.ok((await fs.lstat(card)).isSymbolicLink());
  },
);

// Review:DS-3b#1 note 3: the server never writes zone 3, so clean-up skips it.
test("data:atomic-cleanup-skips-workspace", async (t) => {
  const { dataDir, clock, store } = await setup(t);
  const old = new Date(clock.nowMs() - 2 * HOUR);
  const files = [
    path.join(dataDir, "jobs", "a", "notes", ".n.md.plexus-tmp-0badf00d"),
    path.join(
      dataDir,
      "jobs",
      "a",
      "runs",
      "1",
      "work",
      ".w.md.plexus-tmp-0badf00d",
    ),
    path.join(
      dataDir,
      "jobs",
      "a",
      "runs",
      "1",
      "attachments",
      ".x.plexus-tmp-0badf00d",
    ),
    path.join(
      dataDir,
      "jobs",
      "a",
      "runs",
      "1",
      ".brief.md.plexus-tmp-0badf00d",
    ),
  ];
  for (const f of files) {
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, "x");
    await fs.utimes(f, old, old);
  }
  assert.deepEqual(await store.cleanTemp(), [files[3]]);
  for (const f of files.slice(0, 3)) await fs.access(f);
});
