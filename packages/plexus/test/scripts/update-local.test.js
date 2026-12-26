import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_TRAY_APP,
  lockfileChanged,
  parseArgs,
  parsePlistApp,
  trayRebuildReason,
  updateLocal,
} from "../../../../scripts/update-local.mjs";

const OLD = "2490d3d000000000000000000000000000000000";
const NEW = "442febc000000000000000000000000000000000";
const HOME = "/home/u";
const PLIST = `${HOME}/Library/LaunchAgents/plexus.tray.plist`;
const STAMP = `${HOME}/Library/Caches/plexus/tray-installed.json`;

const plist = (exe) => `<?xml version="1.0"?>
<plist version="1.0"><dict>
  <key>Label</key><string>plexus.tray</string>
  <key>ProgramArguments</key>
  <array>
    <string>${exe}</string>
  </array>
</dict></plist>`;

test("plan:UL-1 the tray app path is read from the plist's ProgramArguments", () => {
  assert.equal(
    parsePlistApp(plist("/Applications/Plexus.app/Contents/MacOS/Plexus")),
    "/Applications/Plexus.app",
  );
  assert.equal(
    parsePlistApp(plist("/Users/a &amp; b/PlexusV1.app/Contents/MacOS/Plexus")),
    "/Users/a & b/PlexusV1.app",
  );
  assert.equal(parsePlistApp(plist("/usr/bin/other")), null);
  assert.equal(parsePlistApp(null), null);
  assert.equal(parsePlistApp("<plist></plist>"), null);
});

test("plan:UL-2 lockfileChanged looks for package-lock.json at the top level only", () => {
  assert.equal(lockfileChanged(["a.js", "package-lock.json"]), true);
  assert.equal(lockfileChanged(["packages/x/package-lock.json"]), false);
  assert.equal(lockfileChanged([]), false);
});

test("plan:UL-3 the tray is rebuilt when the app, the record or the bundled files are missing or changed", () => {
  const base = {
    stamp: { commit: OLD, app: "/Applications/Plexus.app" },
    app: "/Applications/Plexus.app",
    appExists: true,
    target: NEW,
    changedSinceStamp: [],
  };
  assert.equal(trayRebuildReason(base), null);
  assert.equal(
    trayRebuildReason({ ...base, stamp: { ...base.stamp, commit: NEW } }),
    null,
  );
  assert.match(
    trayRebuildReason({ ...base, appExists: false }) ?? "",
    /no app/,
  );
  assert.match(trayRebuildReason({ ...base, stamp: null }) ?? "", /no record/);
  assert.match(
    trayRebuildReason({ ...base, stamp: { ...base.stamp, app: "/x.app" } }) ??
      "",
    /another app/,
  );
  assert.match(
    trayRebuildReason({ ...base, changedSinceStamp: null }) ?? "",
    /unknown/,
  );
  assert.match(
    trayRebuildReason({
      ...base,
      changedSinceStamp: ["packages/tray/src/app.js"],
    }) ?? "",
    /changed/,
  );
});

test("plan:UL-4 arguments: defaults and flags", () => {
  const d = parseArgs([]);
  assert.equal(d.dryRun, false);
  assert.equal(d.noTray, false);
  assert.equal(d.noRestart, false);
  const o = parseArgs([
    "--dry-run",
    "--no-tray",
    "--no-restart",
    "--app-dir",
    "/x/app",
  ]);
  assert.deepEqual(
    [o.dryRun, o.noTray, o.noRestart, o.appDir.endsWith("app")],
    [true, true, true, true],
  );
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  assert.throws(() => parseArgs(["--app-dir"]), /needs a path/);
});

/**
 * Fake deps: `git` answers from `gitReplies` by joined args prefix; every
 * `exec` and write is recorded. Nothing runs for real.
 */
function setup(over = {}) {
  const calls = [];
  const writes = [];
  const files = { ...(over.files ?? {}) };
  const existing = new Set(over.existing ?? []);
  const replies = {
    "status --porcelain": { code: 0, stdout: "" },
    "symbolic-ref -q HEAD": { code: 1, stdout: "" },
    "rev-parse HEAD": { code: 0, stdout: `${over.head ?? OLD}\n` },
    "rev-parse origin/main": { code: 0, stdout: `${NEW}\n` },
    "merge-base --is-ancestor": { code: 0, stdout: "" },
    "diff --name-only": { code: 0, stdout: over.changed ?? "" },
    "checkout --detach": { code: 0, stdout: "" },
    ...(over.replies ?? {}),
  };
  const out = [];
  const deps = {
    git: async (args) => {
      calls.push(["git", ...args]);
      const key = Object.keys(replies)
        .filter((k) => args.join(" ").startsWith(k))
        .sort((a, b) => b.length - a.length)[0];
      if (!key) throw new Error(`unexpected git ${args.join(" ")}`);
      return replies[key];
    },
    exec: async (file, args, cwd) => {
      calls.push([file, ...args, ...(cwd ? [`cwd=${cwd}`] : [])].map(norm));
      if (over.failExec?.(file, args)) throw new Error("exec failed");
      return args.includes("restart") ? (over.restartOut ?? "") : "";
    },
    readFile: (f) => files[norm(f)] ?? null,
    writeFile: (f, t) => writes.push([norm(f), t]),
    exists: (f) => existing.has(norm(f)),
    removeDir: (d) => calls.push(["rm", norm(d)]),
    makeTempDir: () => "/tmp/px-update-x",
    platform: over.platform ?? "darwin",
    arch: "arm64",
    home: HOME,
    uid: 501,
    nodePath: "/usr/bin/node",
    npmCli: "/npm/npm-cli.js",
    log: (l) => out.push(norm(l)),
  };
  const opts = {
    appDir: "/app",
    dryRun: false,
    noTray: false,
    noRestart: false,
    ...(over.opts ?? {}),
  };
  files["/app/packages/tray/package.json"] = '{"version":"0.1.0"}';
  return { deps, opts, calls, writes, out, files, existing };
}

// The script joins paths with node:path, so Windows gives backslashes.
const norm = (s) => s.replaceAll("\\", "/");

const names = (calls) => calls.map((c) => c.join(" "));

test("plan:UL-5 up to date: nothing runs and the summary says so", async () => {
  const s = setup({
    head: NEW,
    files: {
      [PLIST]: plist(`${DEFAULT_TRAY_APP}/Contents/MacOS/Plexus`),
      [STAMP]: JSON.stringify({ commit: NEW, app: DEFAULT_TRAY_APP }),
    },
    existing: [DEFAULT_TRAY_APP],
  });
  assert.equal(await updateLocal(s.opts, s.deps), "already up to date");
  assert.deepEqual(
    s.calls.filter((c) => c[0] !== "git"),
    [],
  );
});

test("plan:UL-6 a lockfile change runs npm ci; an unchanged lockfile does not", async () => {
  const withLock = setup({
    changed: "package-lock.json\nREADME.md\n",
    opts: { noTray: true, noRestart: true },
  });
  await updateLocal(withLock.opts, withLock.deps);
  assert.ok(
    names(withLock.calls).includes("/usr/bin/node /npm/npm-cli.js ci cwd=/app"),
  );
  assert.ok(names(withLock.calls).includes(`git checkout --detach ${NEW}`));

  const noLock = setup({
    changed: "README.md\n",
    opts: { noTray: true, noRestart: true },
  });
  await updateLocal(noLock.opts, noLock.deps);
  assert.ok(!names(noLock.calls).some((c) => c.includes("npm-cli.js ci")));
});

test("plan:UL-7 a changed tray is built, installed over the plist's app, recorded and restarted, then the server restarts", async () => {
  const app = "/Users/u/Plexus.app";
  const s = setup({
    files: {
      [PLIST]: plist(`${app}/Contents/MacOS/Plexus`),
      [STAMP]: JSON.stringify({ commit: OLD, app }),
    },
    existing: [
      app,
      "/app/packages/tray/dist/Plexus-0.1.0-arm64.zip",
      "/tmp/px-update-x/Plexus.app",
    ],
    replies: {
      "diff --name-only 2490d3d": {
        code: 0,
        stdout: "packages/tray/src/app.js\n",
      },
    },
  });
  const line = await updateLocal(s.opts, s.deps);
  assert.equal(
    line,
    "app 2490d3d -> 442febc; tray rebuilt and restarted; server restarted",
  );
  const n = names(s.calls);
  const at = (needle) => n.findIndex((c) => c.includes(needle));
  assert.ok(
    at("npm-cli.js run build -w packages/tray cwd=/app") > at("checkout"),
  );
  assert.ok(
    at(`ditto -x -k /app/packages/tray/dist/Plexus-0.1.0-arm64.zip`) > 0,
  );
  assert.ok(n.includes(`ditto /tmp/px-update-x/Plexus.app ${app}`));
  assert.ok(n.includes(`rm ${app}`));
  assert.ok(
    at("launchctl kickstart -k gui/501/plexus.tray") > at("ditto /tmp"),
  );
  assert.ok(
    at("/app/packages/plexus/bin/plexus.js restart") >
      at("launchctl kickstart"),
  );
  assert.deepEqual(s.writes, [
    [STAMP, `${JSON.stringify({ commit: NEW, app })}\n`],
  ]);
});

test("plan:UL-8 a tray whose bundled files did not change is left alone; the server still restarts", async () => {
  const s = setup({
    files: {
      [PLIST]: plist(`${DEFAULT_TRAY_APP}/Contents/MacOS/Plexus`),
      [STAMP]: JSON.stringify({ commit: OLD, app: DEFAULT_TRAY_APP }),
    },
    existing: [DEFAULT_TRAY_APP],
    replies: { "diff --name-only 2490d3d": { code: 0, stdout: "" } },
  });
  assert.equal(
    await updateLocal(s.opts, s.deps),
    "app 2490d3d -> 442febc; server restarted",
  );
  assert.ok(!names(s.calls).some((c) => c.startsWith("launchctl")));
  assert.deepEqual(s.writes, []);
});

test("plan:UL-9 the default app path is used when the plist is missing", async () => {
  const s = setup({ opts: { dryRun: true, noRestart: true } });
  await updateLocal(s.opts, s.deps);
  assert.ok(s.out.some((l) => l.includes(`install it at ${DEFAULT_TRAY_APP}`)));
});

test("plan:UL-10 --dry-run lists the steps, runs nothing and writes nothing", async () => {
  const s = setup({ opts: { dryRun: true } });
  const line = await updateLocal(s.opts, s.deps);
  assert.equal(
    line,
    "dry run: app 2490d3d -> 442febc; tray would be rebuilt and restarted; server would be restarted",
  );
  assert.deepEqual(
    s.calls.filter((c) => c[0] !== "git"),
    [],
  );
  assert.ok(!s.calls.some((c) => c[0] === "git" && c[1] === "checkout"));
  assert.deepEqual(s.writes, []);
  assert.ok(
    s.out.every((l) => l.startsWith("would: ") || l.startsWith("dry run:")),
  );
  assert.ok(
    s.out.some((l) => l.includes("launchctl kickstart -k gui/501/plexus.tray")),
  );
  assert.ok(s.out.some((l) => l.includes("plexus.js restart")));
});

test("plan:UL-11 --no-tray and --no-restart skip those steps", async () => {
  const s = setup({ opts: { noTray: true, noRestart: true } });
  assert.equal(
    await updateLocal(s.opts, s.deps),
    "app 2490d3d -> 442febc; tray step skipped (--no-tray); server not restarted (--no-restart)",
  );
  assert.deepEqual(
    s.calls.filter((c) => c[0] !== "git"),
    [],
  );
});

test("plan:UL-12 other platforms skip the tray and still restart the server", async () => {
  const s = setup({ platform: "linux" });
  assert.equal(
    await updateLocal(s.opts, s.deps),
    "app 2490d3d -> 442febc; tray step skipped (not macOS); server restarted",
  );
  assert.ok(!names(s.calls).some((c) => c.includes("launchctl")));
});

test("plan:UL-13 refuses local changes, a branch, or a commit not on origin/main", async () => {
  const dirty = setup({
    replies: { "status --porcelain": { code: 0, stdout: " M a.js\n" } },
  });
  await assert.rejects(updateLocal(dirty.opts, dirty.deps), /local changes/);

  const branch = setup({
    replies: { "symbolic-ref -q HEAD": { code: 0, stdout: "refs/heads/x\n" } },
  });
  await assert.rejects(updateLocal(branch.opts, branch.deps), /detached/);

  const stray = setup({
    replies: { "merge-base --is-ancestor": { code: 1, stdout: "" } },
  });
  await assert.rejects(
    updateLocal(stray.opts, stray.deps),
    /not reachable from origin\/main/,
  );
  assert.ok(!names(stray.calls).some((c) => c.includes("checkout")));
});

test("plan:UL-14 a failed build leaves the install, the record and the server alone", async () => {
  const s = setup({
    failExec: (_file, args) => args.includes("build"),
  });
  await assert.rejects(updateLocal(s.opts, s.deps), /exec failed/);
  assert.deepEqual(s.writes, []);
  assert.ok(
    !names(s.calls).some(
      (c) => c.includes("launchctl") || c.includes("restart"),
    ),
  );
});

test("update-local gives the dashboard link when the restart needs the user", async () => {
  const link = "http://127.0.0.1:7420/#/cmd/server.restart";
  const s = setup({
    platform: "win32",
    restartOut: `Run this in the dashboard: ${link}\n`,
  });
  assert.equal(
    await updateLocal(s.opts, s.deps),
    `app 2490d3d -> 442febc; tray step skipped (not macOS); server still runs the old code, restart it: ${link}`,
  );
});
