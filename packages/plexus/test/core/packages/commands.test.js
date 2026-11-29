// The `package.*` command handlers (API commands/plugins.md; plugin README
// 2.6): inspect, add, remove, list, plugin id conflicts and untrusted paths.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import YAML from "yaml";
import { jcsSha256 } from "../../../src/core/jcs/index.js";
import { npmInstallCommand } from "../../../src/core/packages/index.js";
import { compileCustomSchema } from "../../../src/core/schemas/index.js";
import {
  exists,
  PLEXUS_YAML,
  rejection,
  setup,
  writeFiles,
  writePackage,
} from "./helpers.js";

const REGISTRY = JSON.parse(
  await fs.readFile(
    new URL("../../../src/core/registry/registry.json", import.meta.url),
    "utf8",
  ),
);

/**
 * Checks a value against a registry schema fragment.
 * @param {any} schema @param {unknown} value
 */
function assertRegistryShape(schema, value) {
  const result = compileCustomSchema({ ...schema, $defs: REGISTRY.$defs })(
    value,
  );
  assert.equal(result.ok, true, JSON.stringify(result.errors));
}

/** @param {string} name */
function command(name) {
  return REGISTRY.commands.find((/** @type {any} */ c) => c.name === name);
}

/** @param {string} file */
async function readYaml(file) {
  return YAML.parse(await fs.readFile(file, "utf8"), { version: "1.2" });
}

/** @param {string} dir */
async function listDir(dir) {
  try {
    return (await fs.readdir(dir)).sort();
  } catch {
    return [];
  }
}

/** Adds a local package after inspecting it, as the dashboard does. */
async function inspectAndAdd(/** @type {any} */ commands, source) {
  const plan = await commands["package.inspect"]({ source });
  return commands["package.add"]({ source, confirm: plan.plan_sha256 });
}

test("plan:PS-6-1 a duplicate plugin id gives conflict", async (t) => {
  const s = await setup(t, { options: { bundledPluginIds: ["host-orca"] } });
  const first = path.join(s.rootDir, "first");
  const second = path.join(s.rootDir, "second");
  await writePackage(first, { id: "first-pack", plugin: "integration-shared" });
  await writePackage(second, {
    id: "second-pack",
    plugin: "integration-shared",
  });
  await inspectAndAdd(s.commands, first);
  const yamlBefore = await fs.readFile(s.plexusFile, "utf8");

  const err = await rejection(
    s.commands["package.inspect"]({ source: second }),
  );
  assert.equal(err.code, "conflict");
  assert.match(JSON.stringify(err.details.errors), /integration-shared/);

  const addErr = await rejection(
    s.commands["package.add"]({ source: second, confirm: "0".repeat(64) }),
  );
  assert.equal(addErr.code, "conflict");
  assert.equal(await exists(path.join(s.packagesDir, "second-pack")), false);
  assert.equal(await fs.readFile(s.plexusFile, "utf8"), yamlBefore);

  // A plugin id bundled with the core conflicts too.
  const bundled = path.join(s.rootDir, "bundled");
  await writePackage(bundled, { id: "my-orca", plugin: "host-orca" });
  const bundledErr = await rejection(
    s.commands["package.inspect"]({ source: bundled }),
  );
  assert.equal(bundledErr.code, "conflict");
});

test("plan:PS-6-2 package.add installs with npm --ignore-scripts into .plexus/packages/", async (t) => {
  const s = await setup(t);
  const src = path.join(s.rootDir, "registry", "team-pack");
  await writePackage(src, { id: "team-pack", version: "1.2.0" });
  s.npm.register("team-pack@1.2.0", "team-pack", src);

  const plan = await s.commands["package.inspect"]({
    source: "team-pack@1.2.0",
  });
  assert.equal(s.npm.calls.length, 1);
  const [call] = s.npm.calls;
  assert.equal(call.command, "npm");
  const prefix = call.args[4];
  assert.deepEqual(call.args, [
    "install",
    "--ignore-scripts",
    "--omit=dev",
    "--prefix",
    prefix,
    "team-pack@1.2.0",
  ]);
  const rel = path.relative(s.packagesDir, prefix);
  assert.ok(
    rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel),
    `prefix ${prefix} is under .plexus/packages/`,
  );
  assert.equal(call.options.cwd, prefix);
  assert.equal(call.options.shell, undefined);

  // A changed plan is refused with the new plan.
  const stale = await rejection(
    s.commands["package.add"]({
      source: "team-pack@1.2.0",
      confirm: "f".repeat(64),
    }),
  );
  assert.equal(stale.code, "conflict");
  assert.deepEqual(stale.details.plan, plan);
  assert.equal(stale.details.current, plan.plan_sha256);
  assert.equal(await exists(path.join(s.packagesDir, "team-pack")), false);

  s.clock.advance(60_000);
  const pkg = await s.commands["package.add"]({
    source: "team-pack@1.2.0",
    confirm: plan.plan_sha256,
  });
  assert.deepEqual(pkg, {
    id: "team-pack",
    version: "1.2.0",
    source: "team-pack@1.2.0",
    plugins: ["integration-team-pack"],
    secrets: ["token"],
    installed: "2026-03-04T05:07:07+00:00",
  });
  assertRegistryShape(command("package.add").result, pkg);
  for (const c of s.npm.calls) {
    assert.ok(c.args.includes("--ignore-scripts"));
    assert.ok(c.args.includes("--omit=dev"));
  }

  const installed = path.join(s.packagesDir, "team-pack");
  assert.equal(
    await exists(path.join(installed, "plexus-extension.yaml")),
    true,
  );
  assert.equal(
    await exists(path.join(installed, "node_modules", "left-pad", "index.js")),
    true,
  );
  assert.equal(await exists(path.join(installed, "RAN")), false);
  assert.deepEqual(await listDir(s.packagesDir), ["team-pack"]);

  const yaml = await readYaml(s.plexusFile);
  assert.deepEqual(yaml.packages, [
    { id: "team-pack", source: "team-pack@1.2.0", version: "1.2.0" },
  ]);
  assert.deepEqual(yaml.plugins, [
    "host-orca",
    "runtime-claude-code",
    "integration-team-pack",
  ]);
  const text = await fs.readFile(s.plexusFile, "utf8");
  assert.match(text, /^# plexus.yaml for the package tests/);
  assert.equal(text.includes("\r"), false);

  assert.deepEqual(s.events, [
    {
      type: "package.changed",
      data: { package: "team-pack", op: "added", version: "1.2.0" },
    },
  ]);
  assert.equal(s.started.length, 1);
  assert.deepEqual(
    s.started[0].map((/** @type {any} */ d) => ({
      id: d.id,
      interface: d.interface,
      dir: d.dir,
      entry: d.entry,
      secrets: d.secrets,
      env_passthrough: d.env_passthrough,
      package: d.package,
      version: d.version,
    })),
    [
      {
        id: "integration-team-pack",
        interface: "integration",
        dir: installed,
        entry: { node: "plugin.js" },
        secrets: ["token"],
        env_passthrough: ["HTTPS_PROXY"],
        package: "team-pack",
        version: "1.2.0",
      },
    ],
  );

  // The same id and version again returns it unchanged.
  s.clock.advance(60_000);
  const again = await s.commands["package.add"]({
    source: "team-pack@1.2.0",
    confirm: plan.plan_sha256,
  });
  assert.deepEqual(again, pkg);
  assert.equal(s.events.length, 1);
  assert.equal(s.started.length, 1);

  // A download failure is unavailable; a missing package is not_found.
  s.npm.fail({ code: 1, stderr: "npm error code ECONNRESET" });
  const down = await rejection(
    s.commands["package.inspect"]({ source: "other-pack@1.0.0" }),
  );
  assert.equal(down.code, "unavailable");
  s.npm.fail(null);
  const missing = await rejection(
    s.commands["package.inspect"]({ source: "nope-pack@1.0.0" }),
  );
  assert.equal(missing.code, "not_found");
  assert.deepEqual(await listDir(s.packagesDir), ["team-pack"]);
});

test("plan:PS-6-2 npm argv on each platform", () => {
  assert.deepEqual(
    npmInstallCommand({
      platform: "darwin",
      execPath: "/usr/local/bin/node",
      prefix: "/d/.plexus/packages/.staging/X/fetch",
      source: "team-pack@1.2.0",
    }),
    {
      command: "npm",
      args: [
        "install",
        "--ignore-scripts",
        "--omit=dev",
        "--prefix",
        "/d/.plexus/packages/.staging/X/fetch",
        "team-pack@1.2.0",
      ],
    },
  );
  assert.deepEqual(
    npmInstallCommand({
      platform: "win32",
      execPath: "C:\\Program Files\\nodejs\\node.exe",
      prefix: "C:\\d\\.plexus\\packages\\.staging\\X\\fetch",
      source: "team-pack@1.2.0",
    }),
    {
      command: "C:\\Program Files\\nodejs\\node.exe",
      args: [
        "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js",
        "install",
        "--ignore-scripts",
        "--omit=dev",
        "--prefix",
        "C:\\d\\.plexus\\packages\\.staging\\X\\fetch",
        "team-pack@1.2.0",
      ],
    },
  );
});

test("plan:PS-6-3 package.remove", async (t) => {
  const s = await setup(t);
  const src = path.join(s.rootDir, "rm-pack");
  await writePackage(src, { id: "rm-pack" });
  await inspectAndAdd(s.commands, src);
  const installed = path.join(s.packagesDir, "rm-pack");
  assert.equal(await exists(installed), true);
  s.events.length = 0;

  const res = await s.commands["package.remove"]({ id: "rm-pack" });
  assert.deepEqual(res, { removed: true });
  assert.deepEqual(s.stopped, [["integration-rm-pack"]]);
  assert.equal(await exists(installed), false);
  const yaml = await readYaml(s.plexusFile);
  assert.deepEqual(yaml.packages, []);
  assert.deepEqual(yaml.plugins, ["host-orca", "runtime-claude-code"]);
  assert.deepEqual(s.events, [
    { type: "package.changed", data: { package: "rm-pack", op: "removed" } },
  ]);

  const gone = await rejection(s.commands["package.remove"]({ id: "rm-pack" }));
  assert.equal(gone.code, "not_found");

  // A package supplying the selected host plugin is refused.
  const host = path.join(s.rootDir, "alt-host");
  await writePackage(host, { id: "alt-host", plugin: "host-alt" });
  await inspectAndAdd(s.commands, host);
  const yamlText = (await fs.readFile(s.plexusFile, "utf8")).replace(
    "host: orca",
    "host: alt",
  );
  await fs.writeFile(s.plexusFile, yamlText);
  const selected = await rejection(
    s.commands["package.remove"]({ id: "alt-host" }),
  );
  assert.equal(selected.code, "conflict");
  assert.equal(await exists(path.join(s.packagesDir, "alt-host")), true);

  // Plugins used by live sessions are refused.
  const busySetup = await setup(t, {
    options: { pluginsInUse: (/** @type {string[]} */ ids) => ids.length > 0 },
  });
  const busy = path.join(busySetup.rootDir, "busy-pack");
  await writePackage(busy, { id: "busy-pack" });
  await inspectAndAdd(busySetup.commands, busy);
  const busyErr = await rejection(
    busySetup.commands["package.remove"]({ id: "busy-pack" }),
  );
  assert.equal(busyErr.code, "conflict");
  assert.equal(
    await exists(path.join(busySetup.packagesDir, "busy-pack")),
    true,
  );
});

test("plan:PS-6-4 package.list", async (t) => {
  const s = await setup(t);
  assert.deepEqual(await s.commands["package.list"]({}), { packages: [] });
  const b = path.join(s.rootDir, "b-pack");
  const a = path.join(s.rootDir, "a-pack");
  await writePackage(b, { id: "b-pack", version: "2.0.0" });
  await writePackage(a, { id: "a-pack" });
  await inspectAndAdd(s.commands, b);
  s.clock.advance(1000);
  await inspectAndAdd(s.commands, a);
  const { packages } = await s.commands["package.list"]({});
  assert.deepEqual(
    packages.map((/** @type {any} */ p) => p.id),
    ["b-pack", "a-pack"],
  );
  assert.deepEqual(packages[0], {
    id: "b-pack",
    version: "2.0.0",
    source: b,
    plugins: ["integration-b-pack"],
    secrets: ["token"],
    installed: "2026-03-04T05:06:07+00:00",
  });
  assert.equal(packages[1].installed, "2026-03-04T05:06:08+00:00");
  assertRegistryShape(command("package.list").result, { packages });
});

test("plan:PS-6-5 package.inspect does not install", async (t) => {
  const s = await setup(t);
  const src = path.join(s.rootDir, "look-pack");
  await writePackage(src, {
    id: "look-pack",
    extra: [
      "agent_policy:",
      "  - action: {shell: [gh, pr, create]}",
      "    effect: deny",
      "schedules:",
      "  - id: digest",
      "    role: poll",
      "    skill: notes",
      "    prompt: Read the feed.",
      "    interval: 30m",
      "",
    ].join("\n"),
  });
  const plan = await s.commands["package.inspect"]({ source: src });
  const { plan_sha256, ...rest } = plan;
  assert.equal(plan_sha256, jcsSha256(rest));
  assert.deepEqual(rest, {
    id: "look-pack",
    version: "1.0.0",
    requires: ">=0.1.0",
    plugins: [{ id: "integration-look-pack", interface: "integration" }],
    secrets: ["token"],
    skills: ["skills/notes"],
    job_types: [],
    renderers: [],
    env_passthrough: [
      { plugin: "integration-look-pack", names: ["HTTPS_PROXY"] },
    ],
    agent_policy: [
      {
        action: { shell: ["gh", "pr", "create"] },
        effect: "deny",
        roles: [
          "orchestrator",
          "job_orchestrator",
          "worker",
          "poll",
          "reviewer",
        ],
      },
    ],
    schedules: [
      {
        id: "source:look-pack/digest",
        skill: "notes",
        interval: "30m",
        cron: null,
        mcp_read: [],
      },
    ],
    overlays: [],
  });
  assertRegistryShape(command("package.inspect").result, plan);

  // The same source gives the same plan.
  assert.deepEqual(await s.commands["package.inspect"]({ source: src }), plan);

  assert.deepEqual(await listDir(s.packagesDir), []);
  assert.equal(await exists(path.join(src, "RAN")), false);
  assert.equal(await fs.readFile(s.plexusFile, "utf8"), PLEXUS_YAML);
  assert.deepEqual(s.events, []);
  assert.deepEqual(s.started, []);
  assert.equal(s.npm.calls.length, 0);
});

test("plan:PS-6-6 traversal and untrusted paths are refused", async (t) => {
  const s = await setup(t);
  const keep = path.join(s.dataDir, "keep.txt");
  await fs.writeFile(keep, "keep\n");

  for (const id of ["../config", "..", "../../x", ".staging", "a/b", "A"]) {
    const err = await rejection(s.commands["package.remove"]({ id }));
    assert.equal(err.code, "not_found", id);
  }
  assert.equal(await exists(keep), true);
  assert.equal(await exists(s.plexusFile), true);

  // A package with a link that leaves it.
  const outside = path.join(s.rootDir, "outside");
  await writeFiles(outside, { "secret.md": "secret\n" });
  const linked = path.join(s.rootDir, "linked");
  await writePackage(linked, { id: "linked-pack" });
  await fs.symlink(outside, path.join(linked, "docs"), "junction");
  const linkErr = await rejection(
    s.commands["package.inspect"]({ source: linked }),
  );
  assert.equal(linkErr.code, "invalid");
  assert.deepEqual(await listDir(s.packagesDir), []);

  // A manifest path with "..".
  const dotdot = path.join(s.rootDir, "dotdot");
  await writeFiles(dotdot, {
    "plexus-extension.yaml": `id: dotdot\nversion: 1.0.0\nrequires:\n  plexus: ">=0.1.0"\nskills: [../outside]\n`,
  });
  const dotErr = await rejection(
    s.commands["package.inspect"]({ source: dotdot }),
  );
  assert.equal(dotErr.code, "invalid");

  // An npm package name that would leave the staging folder.
  s.npm.register("evil@1.0.0", "../../evil", linked);
  const evil = await rejection(
    s.commands["package.inspect"]({ source: "evil@1.0.0" }),
  );
  assert.equal(evil.code, "invalid");

  // An npm package whose name is not the manifest id.
  const named = path.join(s.rootDir, "named");
  await writePackage(named, { id: "real-pack" });
  s.npm.register("fake-name@1.0.0", "fake-name", named);
  const nameErr = await rejection(
    s.commands["package.inspect"]({ source: "fake-name@1.0.0" }),
  );
  assert.equal(nameErr.code, "invalid");

  // A source that npm would read as an option.
  const optErr = await rejection(
    s.commands["package.inspect"]({ source: "--global" }),
  );
  assert.equal(optErr.code, "invalid");
  assert.equal(
    s.npm.calls.some((c) => c.args.includes("--global")),
    false,
  );

  assert.deepEqual(await listDir(s.packagesDir), []);
  assert.equal(await fs.readFile(s.plexusFile, "utf8"), PLEXUS_YAML);
});

test("plan:FU-4-2 package errors pass through invoke as the registry lists them (SCR-047)", async (t) => {
  const { openInvokeHarness } = await import("../registry/harness.js");
  const s = await setup(t);
  const h = await openInvokeHarness(t, { packages: s.commands });
  const first = path.join(s.rootDir, "first");
  const second = path.join(s.rootDir, "second");
  await writePackage(first, { id: "first-pack", plugin: "integration-shared" });
  await writePackage(second, {
    id: "second-pack",
    plugin: "integration-shared",
  });
  await inspectAndAdd(s.commands, first);

  // M5: a duplicate plugin id is conflict from package.inspect, not internal.
  const dup = await h.call("package.inspect", { source: second });
  assert.equal(dup.ok, false);
  assert.equal(dup.error.code, "conflict");
  assert.equal(dup.status, 409);
  assert.match(JSON.stringify(dup.error.details.errors), /integration-shared/);

  // A missing source is not_found from package.add.
  const missing = await h.call("package.add", {
    source: path.join(s.rootDir, "nowhere"),
    confirm: "0".repeat(64),
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, "not_found");

  // A manifest error is invalid from package.add, with details.errors.
  const bad = path.join(s.rootDir, "bad");
  await writeFiles(bad, { "plexus-extension.yaml": "id: Bad Id\n" });
  const invalid = await h.call("package.add", {
    source: bad,
    confirm: "0".repeat(64),
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, "invalid");
  assert.ok(invalid.error.details.errors.length > 0);
  assert.equal(await exists(path.join(s.packagesDir, "second-pack")), false);
});

test("plan:FU-4-3 Package.installed is the installed folder's mtime (SCR-048)", async (t) => {
  const s = await setup(t);
  const src = path.join(s.rootDir, "pack");
  await writePackage(src, { id: "mtime-pack" });
  const added = await inspectAndAdd(s.commands, src);
  assert.equal(added.installed, "2026-03-04T05:06:07+00:00");

  const when = new Date("2026-05-06T07:08:09.000Z");
  await fs.utimes(path.join(s.packagesDir, "mtime-pack"), when, when);
  const { packages } = await s.commands["package.list"]({});
  assert.equal(packages.length, 1);
  assert.equal(packages[0].installed, "2026-05-06T07:08:09+00:00");
  const yaml = await readYaml(s.plexusFile);
  assert.ok(!("installed" in yaml.packages[0]));
});
