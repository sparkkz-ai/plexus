// `backup.create` remembering and reusing its folder and pruning older
// backups, and `backup.pickFolder` (behaviour `storage.md` "Backup",
// scenarios ST-16 to ST-21).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { OPTS, openStorageHarness } from "./backup-harness.js";

const NEW = "plexus-backup-20270303T100200Z";

/**
 * A backup target folder.
 * @param {import("./backup-harness.js").StorageHarness} h
 */
async function target(h) {
  const dir = path.join(h.rootDir, "backups");
  await fs.mkdir(dir);
  return dir;
}

/**
 * A finished backup folder as `backup.create` leaves one.
 * @param {string} dir
 * @param {string} name
 */
async function seed(dir, name) {
  await fs.mkdir(path.join(dir, name), { recursive: true });
  await fs.writeFile(path.join(dir, name, "manifest.json"), "{}\n");
}

/** @param {string} dir */
const names = async (dir) => (await fs.readdir(dir)).sort();

test(
  "ST-16 backup.create remembers dir, board.show returns it and backup.create without dir reuses it",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await target(h);
    assert.equal((await h.ok("board.show", {})).backup.dir, null);
    const none = await h.call("backup.create", {});
    assert.equal(none.error.code, "invalid");
    assert.match(none.error.message, /dir is required/);

    const first = await h.ok("backup.create", { dir });

    assert.equal(h.meta("last_backup_dir"), dir);
    assert.equal((await h.ok("board.show", {})).backup.dir, dir);
    h.w.clock.advance(60_000);
    const again = await h.ok("backup.create", {});
    assert.equal(path.dirname(again.path), dir);
    assert.notEqual(again.path, first.path);
  },
);

test(
  "ST-17 backup.create deletes older backups and keeps the new one and the one before",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await target(h);
    for (const stamp of [
      "20270227T090000Z",
      "20270228T090000Z",
      "20270301T090000Z",
      "20270302T090000Z",
    ]) {
      await seed(dir, `plexus-backup-${stamp}`);
    }

    const result = await h.ok("backup.create", { dir });

    assert.deepEqual(result.pruned, [
      path.join(dir, "plexus-backup-20270301T090000Z"),
      path.join(dir, "plexus-backup-20270228T090000Z"),
      path.join(dir, "plexus-backup-20270227T090000Z"),
    ]);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(await names(dir), ["plexus-backup-20270302T090000Z", NEW]);
  },
);

test(
  "ST-18 pruning leaves other names, files, .partial folders and folders without a manifest",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await target(h);
    await seed(dir, "plexus-backup-20270101T090000Z");
    await seed(dir, "plexus-backup-20270102T090000Z");
    await seed(dir, "plexus-backup-20270103T090000Z.partial");
    await seed(dir, "plexus-backup-notes");
    await seed(dir, "photos");
    await fs.mkdir(path.join(dir, "plexus-backup-20270104T090000Z"));
    await fs.writeFile(path.join(dir, "plexus-backup-20270105T090000Z"), "x");
    await fs.writeFile(path.join(dir, "notes.txt"), "keep\n");

    const result = await h.ok("backup.create", { dir });

    assert.deepEqual(result.pruned, [
      path.join(dir, "plexus-backup-20270101T090000Z"),
    ]);
    assert.deepEqual(await names(dir), [
      "notes.txt",
      "photos",
      "plexus-backup-20270102T090000Z",
      "plexus-backup-20270103T090000Z.partial",
      "plexus-backup-20270104T090000Z",
      "plexus-backup-20270105T090000Z",
      NEW,
      "plexus-backup-notes",
    ]);
  },
);

test(
  "ST-19 backup.keep sets how many are kept; 0, null and no_prune keep every backup; the new one is never deleted",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await target(h);
    const stamps = ["20270301T090000Z", "20270302T090000Z"];
    for (const s of stamps) await seed(dir, `plexus-backup-${s}`);

    h.settings.backup.keep = 3;
    assert.deepEqual((await h.ok("backup.create", { dir })).pruned, []);
    assert.equal((await names(dir)).length, 3);

    for (const keep of [0, null]) {
      h.settings.backup.keep = keep;
      h.w.clock.advance(60_000);
      assert.deepEqual((await h.ok("backup.create", { dir })).pruned, []);
    }
    assert.equal((await names(dir)).length, 5);

    h.settings.backup.keep = 2;
    h.w.clock.advance(60_000);
    const skipped = await h.ok("backup.create", { dir, no_prune: true });
    assert.deepEqual(skipped.pruned, []);
    assert.equal((await names(dir)).length, 6);

    h.settings.backup.keep = 1;
    h.w.clock.advance(60_000);
    const last = await h.ok("backup.create", { dir });
    assert.equal(last.pruned.length, 6);
    assert.deepEqual(await names(dir), [path.basename(last.path)]);
  },
);

test(
  "ST-19 a missing backup.keep setting prunes to the default of 2",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await target(h);
    await seed(dir, "plexus-backup-20270301T090000Z");
    await seed(dir, "plexus-backup-20270302T090000Z");
    h.settings.backup = {};

    const result = await h.ok("backup.create", { dir });

    assert.deepEqual(result.pruned, [
      path.join(dir, "plexus-backup-20270301T090000Z"),
    ]);
  },
);

test(
  "ST-20 a prune that fails leaves the backup written and reports a warning",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await target(h);
    await seed(dir, "plexus-backup-20270301T090000Z");
    await seed(dir, "plexus-backup-20270302T090000Z");
    await seed(dir, "plexus-backup-20270303T090000Z");
    h.inject.removeFolder = async (folder) => {
      if (folder.endsWith("20270301T090000Z")) throw new Error("in use");
      await fs.rm(folder, { recursive: true });
    };
    h.setMeta("last_backup_at", "1000");

    const res = await h.call("backup.create", { dir });

    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.result.pruned, [
      path.join(dir, "plexus-backup-20270302T090000Z"),
    ]);
    assert.deepEqual(res.result.warnings, [
      `Could not delete ${path.join(dir, "plexus-backup-20270301T090000Z")}: in use`,
    ]);
    assert.ok(
      (await names(dir)).includes("plexus-backup-20270301T090000Z"),
      "the folder that could not be deleted remains",
    );
    assert.ok((await names(dir)).includes(NEW));
    assert.equal(h.meta("last_backup_at"), String(h.w.clock.nowMs()));
  },
);

/**
 * Runs `backup.pickFolder` with the platform and runner injected; returns the
 * result and the runs.
 * @param {import("./backup-harness.js").StorageHarness} h
 * @param {string} platform
 * @param {(file: string, args: string[]) => Promise<{ stdout: string }>} run
 * @param {Record<string, unknown>} [args]
 */
async function pick(h, platform, run, args = {}) {
  /** @type {{ file: string, args: string[] }[]} */
  const runs = [];
  h.inject.platform = platform;
  h.inject.execFile = async (file, argv) => {
    runs.push({ file, args: argv });
    return run(file, argv);
  };
  return { res: await h.call("backup.pickFolder", args), runs };
}

/**
 * @param {string} message
 * @param {Record<string, unknown>} props
 */
const failure = (message, props) => Object.assign(new Error(message), props);

test(
  "ST-21 backup.pickFolder on macOS runs osascript with the start folder as an argument and strips the trailing slash",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const start = await target(h);

    const { res, runs } = await pick(
      h,
      "darwin",
      async () => ({ stdout: "/Volumes/Backup/\n" }),
      { start },
    );

    assert.deepEqual(res.result, { dir: "/Volumes/Backup" });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].file, "osascript");
    assert.equal(runs[0].args.at(-1), start);
    assert.ok(runs[0].args.some((a) => a.includes("choose folder")));
  },
);

test(
  "ST-21 backup.pickFolder starts at the remembered folder, and without one or when it is gone passes no start",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const dir = await target(h);
    h.setMeta("last_backup_dir", dir);
    const ok = async () => ({ stdout: "/x\n" });

    const remembered = await pick(h, "darwin", ok);
    assert.equal(remembered.runs[0].args.at(-1), dir);

    h.setMeta("last_backup_dir", path.join(dir, "gone"));
    const gone = await pick(h, "darwin", ok);
    assert.ok(!gone.runs[0].args.includes(path.join(dir, "gone")));

    const relative = await pick(h, "darwin", ok, { start: "relative/dir" });
    assert.ok(!relative.runs[0].args.includes("relative/dir"));
  },
);

test(
  "ST-21 backup.pickFolder on Windows runs powershell with an STA FolderBrowserDialog and quotes the start folder",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const start = path.join(h.rootDir, "it's");
    await fs.mkdir(start);

    const { res, runs } = await pick(
      h,
      "win32",
      async () => ({ stdout: "C:\\Backups" }),
      { start },
    );

    assert.deepEqual(res.result, { dir: "C:\\Backups" });
    assert.equal(runs[0].file, "powershell.exe");
    assert.ok(runs[0].args.includes("-STA"));
    const script = runs[0].args.at(-1) ?? "";
    assert.match(script, /System\.Windows\.Forms\.FolderBrowserDialog/);
    // In front of the browser: owned by a window kept on top.
    assert.match(script, /\$o\.TopMost = \$true/);
    assert.match(script, /\$d\.ShowDialog\(\$o\)/);
    assert.ok(
      script.includes(`'${start.replace(/'/g, "''")}'`),
      `start quoted in ${script}`,
    );

    const cancelled = await pick(h, "win32", async () => ({ stdout: "" }));
    assert.deepEqual(cancelled.res.result, { dir: null });
    const root = await pick(h, "win32", async () => ({ stdout: "D:\\\n" }));
    assert.deepEqual(root.res.result, { dir: "D:\\" });
  },
);

test(
  "ST-21 backup.pickFolder on Linux runs zenity with the start folder",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);
    const start = await target(h);

    const { res, runs } = await pick(
      h,
      "linux",
      async () => ({ stdout: "/home/me/backups\n" }),
      { start },
    );

    assert.deepEqual(res.result, { dir: "/home/me/backups" });
    assert.equal(runs[0].file, "zenity");
    assert.ok(runs[0].args.includes("--directory"));
    assert.ok(runs[0].args.includes(`--filename=${start}/`));
  },
);

test(
  "ST-21 backup.pickFolder returns null when the dialog is cancelled",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);

    const mac = await pick(h, "darwin", async () => {
      throw failure("failed", {
        code: 1,
        stderr: "execution error: User canceled. (-128)",
      });
    });
    assert.deepEqual(mac.res.result, { dir: null });

    const linux = await pick(h, "linux", async () => {
      throw failure("failed", { code: 1, stderr: "" });
    });
    assert.deepEqual(linux.res.result, { dir: null });
  },
);

test(
  "ST-21 backup.pickFolder fails unavailable when the program is missing or the dialog cannot open",
  OPTS,
  async (t) => {
    const h = await openStorageHarness(t);

    const missing = await pick(h, "linux", async () => {
      throw failure("spawn zenity ENOENT", { code: "ENOENT" });
    });
    assert.equal(missing.res.ok, false);
    assert.equal(missing.res.error.code, "unavailable");
    assert.match(missing.res.error.message, /zenity was not found/);

    const headless = await pick(h, "linux", async () => {
      throw failure("failed", {
        code: 1,
        stderr: "Gtk-WARNING: cannot open display:",
      });
    });
    assert.equal(headless.res.error.code, "unavailable");
    assert.match(headless.res.error.message, /cannot open display/);

    const mac = await pick(h, "darwin", async () => {
      throw failure("failed", { code: 1, stderr: "no window server" });
    });
    assert.equal(mac.res.error.code, "unavailable");
  },
);
