import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkDocs } from "../../../../scripts/check-docs-commands.mjs";

const SCRIPT = path.resolve("scripts", "check-docs-commands.mjs");

function withDocs(files, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "px-os6-docs-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), text, "utf8");
    }
    return fn(dir);
  } finally {
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

test("plan:OS-6-1 a command the registry lacks, in a fenced block or a code span, fails the check", () => {
  withDocs(
    {
      "a.md":
        "Run `plexus job explode` now.\n\n```sh\nplexus backup --dir /x\nplexus mail shout\n```\n",
    },
    (dir) => {
      const r = checkDocs({ docsDir: dir });
      assert.equal(r.ok, false);
      assert.equal(r.errors.length, 2);
      assert.match(r.errors[0], /a\.md/);
      assert.match(r.errors[0], /plexus job explode/);
      assert.match(r.errors[1], /plexus mail shout/);
    },
  );
});

test("plan:OS-6-2 registry commands, fixed flags, client commands and global flags pass; prose and other names are ignored", () => {
  const text = [
    "plexus mentioned in prose is not a command: plexus nonsense here.",
    "",
    "```sh",
    "plexus init --yes",
    "plexus --json job list",
    'plexus job move node22 waiting --waiting-on "CI"',
    "plexus compact --history --path a",
    "plexus role worker",
    "plexus doctor --check",
    "plexus --version",
    "plexus help",
    "npx plexus-plugin-testkit .",
    "npm install -g @sparkkz-ai/plexus",
    "```",
    "",
    "Edit `plexus.yaml`, then `plexus restart`.",
  ].join("\n");
  withDocs({ "ok.md": text }, (dir) => {
    const r = checkDocs({ docsDir: dir });
    assert.deepEqual(r.errors, []);
    assert.equal(r.ok, true);
    assert.equal(r.checked, 9);
  });
});

test("plan:OS-6-3 the CLI exits 1 on a bad command and 0 on a good one", () => {
  withDocs({ "bad.md": "`plexus job explode`\n" }, (dir) => {
    const bad = spawnSync(process.execPath, [SCRIPT, dir], {
      encoding: "utf8",
    });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /plexus job explode/);
  });
  withDocs({ "good.md": "`plexus job list`\n" }, (dir) => {
    const good = spawnSync(process.execPath, [SCRIPT, dir], {
      encoding: "utf8",
    });
    assert.equal(good.status, 0);
  });
});

test("plan:OS-6-4 the guides exist, hold only registry commands, and name the everyday commands", () => {
  const r = checkDocs({});
  assert.deepEqual(r.errors, []);
  const read = (n) => fs.readFileSync(path.resolve("docs", n), "utf8");
  const user = read("user-guide.md");
  const ops = read("operations-guide.md");
  const quickstart = read("quickstart.md");
  const extensions = read("extensions-guide.md");
  for (const c of [
    "plexus init",
    "plexus start",
    "plexus open",
    "plexus job create",
    "plexus outbox draft",
    "plexus doctor",
  ]) {
    assert.ok(user.includes(c), `user guide names ${c}`);
  }
  for (const c of ["plexus init", "plexus doctor", "plexus job create"]) {
    assert.ok(quickstart.includes(c), `quickstart names ${c}`);
  }
  for (const c of [
    "plexus backup",
    "plexus restore",
    "plexus restart",
    "plexus uninstall",
    "npm i -g",
  ]) {
    assert.ok(ops.includes(c), `operations guide names ${c}`);
  }
  for (const c of [
    "plexus-plugin-testkit",
    "plexus package add",
    "plexus-extension.yaml",
  ]) {
    assert.ok(extensions.includes(c), `extensions guide names ${c}`);
  }
});
