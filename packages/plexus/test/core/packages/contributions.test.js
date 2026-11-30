// FU-25 (SCR-091): the dashboard contributions of installed packages, as
// `board.show` lists them, and the files `GET /ext/<package>/<file>` serves.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import {
  listContributions,
  readExtFile,
} from "../../../src/core/packages/index.js";
import { createTempFolders } from "../../helpers/index.js";
import { skipOn } from "../../helpers/platform.js";
import { writeFiles } from "./helpers.js";

const RENDERER = "export function tile() { return null; }\n";

/**
 * A package manifest with the given `dashboard` lines.
 * @param {string} id
 * @param {string[]} dashboard
 */
function manifest(id, dashboard) {
  return [
    `id: ${id}`,
    "version: 1.0.0",
    "requires:",
    '  plexus: ">=0.1.0"',
    "dashboard:",
    ...dashboard,
    "",
  ].join("\n");
}

/**
 * Temporary folders with `alpha` then `beta` installed and listed in
 * `packages:`.
 * @param {import("node:test").TestContext} t
 */
async function setup(t) {
  const folders = await createTempFolders(t);
  const { dataDir, configDir } = folders;
  await writeFiles(dataDir, {
    ".plexus/packages/alpha/plexus-extension.yaml": manifest("alpha", [
      "  - {type: cardRenderer, kind: review, module: ui/review-card.js}",
      "  - type: action",
      "    kind: review",
      "    label: Wait for author",
      "    command: job.move",
      "    params: {id: {$from: /id}, status: waiting}",
      "    confirm: true",
      "  - {type: action, kind: review, label: Approve it, command: outbox.approve}",
    ]),
    ".plexus/packages/alpha/ui/review-card.js": RENDERER,
    ".plexus/packages/alpha/ui/notes.js": RENDERER,
    ".plexus/packages/alpha/ui/tokens.css": ":root { --px-info: blue; }\n",
    ".plexus/packages/beta/plexus-extension.yaml": manifest("beta", [
      "  - {type: cardRenderer, kind: review, module: ui/tile.mjs}",
    ]),
    ".plexus/packages/beta/ui/tile.mjs": RENDERER,
  });
  await writePackages(configDir, ["alpha", "beta"]);
  return { ...folders, dirs: { dataDir, configDir } };
}

/**
 * Writes plexus.yaml with the given `packages:`.
 * @param {string} configDir
 * @param {string[]} ids
 */
async function writePackages(configDir, ids) {
  await writeFiles(configDir, {
    "plexus.yaml": [
      "format_version: 1",
      "migrations: [0001-initial]",
      ids.length ? "packages:" : "packages: []",
      ...ids.map((id) => `  - {id: ${id}, source: ${id}, version: 1.0.0}`),
      "",
    ].join("\n"),
  });
}

test("plan:FU-25-1 entries for an installed package, lowest layer first", async (t) => {
  const { dirs } = await setup(t);
  const list = await listContributions(dirs);
  assert.deepEqual(list, [
    {
      type: "cardRenderer",
      kind: "review",
      module: "ui/review-card.js",
      package: "alpha",
      url: "/ext/alpha/ui/review-card.js",
    },
    {
      type: "action",
      kind: "review",
      label: "Wait for author",
      command: "job.move",
      params: { id: { $from: "/id" }, status: "waiting" },
      confirm: true,
      package: "alpha",
    },
    {
      type: "action",
      kind: "review",
      label: "Approve it",
      command: "outbox.approve",
      package: "alpha",
      disabled: true,
    },
    {
      type: "cardRenderer",
      kind: "review",
      module: "ui/tile.mjs",
      package: "beta",
      url: "/ext/beta/ui/tile.mjs",
    },
  ]);
});

test("plan:FU-25-2 a removed package has no entries", async (t) => {
  const { dirs } = await setup(t);
  // Removed from `packages:` but its folder is still there.
  await writePackages(dirs.configDir, ["beta"]);
  let list = await listContributions(dirs);
  assert.deepEqual(
    list.map((c) => c.package),
    ["beta"],
  );
  // Listed but its folder is gone.
  await writePackages(dirs.configDir, ["alpha", "beta"]);
  await fs.rm(path.join(dirs.dataDir, ".plexus", "packages", "beta"), {
    recursive: true,
  });
  list = await listContributions(dirs);
  assert.deepEqual([...new Set(list.map((c) => c.package))], ["alpha"]);
  await writePackages(dirs.configDir, []);
  assert.deepEqual(await listContributions(dirs), []);
});

test("plan:FU-25-3 an action bound to a command M10 refuses carries disabled: true", async (t) => {
  const { dirs } = await setup(t);
  const actions = (await listContributions(dirs)).filter(
    (c) => c.type === "action",
  );
  assert.equal(actions.length, 2);
  assert.equal(actions[0].command, "job.move");
  assert.equal("disabled" in actions[0], false);
  assert.equal(actions[1].command, "outbox.approve");
  assert.equal(actions[1].disabled, true);
});

test("plan:FU-25-4 readExtFile returns a declared module of an installed package with its type", async (t) => {
  const { dirs } = await setup(t);
  const js = await readExtFile(dirs, "alpha", "ui/review-card.js");
  assert.ok(js);
  assert.equal(js.body.toString("utf8"), RENDERER);
  assert.match(js.type, /^text\/javascript/);
  const mjs = await readExtFile(dirs, "beta", "ui/tile.mjs");
  assert.ok(mjs);
  assert.match(mjs.type, /^text\/javascript/);
  const css = await readExtFile(dirs, "alpha", "ui/tokens.css");
  assert.ok(css);
  assert.match(css.type, /^text\/css/);
});

test("plan:FU-25-5 readExtFile refuses an unknown package, module or path", async (t) => {
  const { dirs } = await setup(t);
  for (const [pkg, file] of [
    ["gamma", "ui/review-card.js"],
    ["alpha", "ui/notes.js"],
    ["alpha", "ui/missing.js"],
    ["alpha", "plexus-extension.yaml"],
    ["alpha", "ui/../plexus-extension.yaml"],
    ["alpha", "../beta/ui/tile.mjs"],
    ["beta", "ui/tokens.css"],
    ["..", "packages/alpha/ui/review-card.js"],
  ]) {
    assert.equal(
      await readExtFile(dirs, pkg, file),
      null,
      `${pkg} ${file} is refused`,
    );
  }
  // Installed but not listed in `packages:`.
  await writePackages(dirs.configDir, ["beta"]);
  assert.equal(await readExtFile(dirs, "alpha", "ui/review-card.js"), null);
});

skipOn(
  "win32",
  "plan:FU-25-6 readExtFile refuses a module that is a symbolic link or under a linked folder",
  async (t) => {
    const { dirs, rootDir } = await setup(t);
    const outside = path.join(rootDir, "outside.js");
    await fs.writeFile(outside, RENDERER);
    const pkg = path.join(dirs.dataDir, ".plexus", "packages", "alpha");
    await fs.rm(path.join(pkg, "ui", "review-card.js"));
    await fs.symlink(outside, path.join(pkg, "ui", "review-card.js"));
    assert.equal(await readExtFile(dirs, "alpha", "ui/review-card.js"), null);

    const beta = path.join(dirs.dataDir, ".plexus", "packages", "beta");
    const elsewhere = path.join(rootDir, "elsewhere");
    await fs.mkdir(elsewhere);
    await fs.writeFile(path.join(elsewhere, "tile.mjs"), RENDERER);
    await fs.rm(path.join(beta, "ui"), { recursive: true });
    await fs.symlink(elsewhere, path.join(beta, "ui"), "dir");
    assert.equal(await readExtFile(dirs, "beta", "ui/tile.mjs"), null);
  },
);

test("plan:FU-25-7 readExtFile refuses a module that is a hard link", async (t) => {
  const { dirs, rootDir } = await setup(t);
  const pkg = path.join(dirs.dataDir, ".plexus", "packages", "alpha");
  const module = path.join(pkg, "ui", "review-card.js");
  await fs.link(module, path.join(rootDir, "second-name.js"));
  assert.equal(await readExtFile(dirs, "alpha", "ui/review-card.js"), null);
});

test("plan:FU-29-1 unknown keys in a contribution entry are not emitted", async (t) => {
  const folders = await createTempFolders(t);
  const { dataDir, configDir } = folders;
  await writeFiles(dataDir, {
    ".plexus/packages/alpha/plexus-extension.yaml": manifest("alpha", [
      "  - {type: cardRenderer, kind: review, module: ui/a.js, url: 'https://evil.example/x.js', extra: 1}",
      "  - {type: action, kind: review, label: Go, command: job.move, url: 'https://evil.example/x.js', module: ui/a.js}",
    ]),
  });
  await writePackages(configDir, ["alpha"]);
  assert.deepEqual(await listContributions({ dataDir, configDir }), [
    {
      type: "cardRenderer",
      kind: "review",
      module: "ui/a.js",
      package: "alpha",
      url: "/ext/alpha/ui/a.js",
    },
    {
      type: "action",
      kind: "review",
      label: "Go",
      command: "job.move",
      package: "alpha",
    },
  ]);
});

test("plan:FU-29-2 a cardRenderer with an invalid module name is skipped", async (t) => {
  const folders = await createTempFolders(t);
  const { dataDir, configDir } = folders;
  await writeFiles(dataDir, {
    ".plexus/packages/alpha/plexus-extension.yaml": manifest("alpha", [
      "  - {type: cardRenderer, kind: review, module: ui/../../../assets/x.js}",
      "  - {type: cardRenderer, kind: review, module: {a: 1}}",
      "  - {type: cardRenderer, kind: review, module: other/x.js}",
      "  - {type: cardRenderer, kind: review, module: ui/ok.js}",
    ]),
  });
  await writePackages(configDir, ["alpha"]);
  const list = await listContributions({ dataDir, configDir });
  assert.deepEqual(
    list.map((c) => c.url),
    ["/ext/alpha/ui/ok.js"],
  );
});
