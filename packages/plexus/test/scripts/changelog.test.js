import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { run } from "../../../../scripts/changelog.mjs";

const SCRIPT = path.resolve("scripts", "changelog.mjs");

function withRepo(changelog, fragments, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "px-changelog-"));
  try {
    fs.writeFileSync(path.join(dir, "CHANGELOG.md"), changelog, "utf8");
    fs.mkdirSync(path.join(dir, "changes"));
    for (const [name, text] of Object.entries(fragments)) {
      fs.writeFileSync(path.join(dir, "changes", name), text, "utf8");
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

const frag = (section, text) => `---\nsection: ${section}\n---\n\n${text}\n`;
const read = (dir) => fs.readFileSync(path.join(dir, "CHANGELOG.md"), "utf8");

const EXISTING = `# Changelog

## [Unreleased]

### Added

- Old added.

### Fixed

- Old fixed.

## [0.1.0]

### Added

- Released.
`;

test("plan:CHL-1 fragments fold into existing sections after the last bullet, in file-name order", () => {
  withRepo(
    EXISTING,
    {
      "b.md": frag("added", "B added."),
      "a.md": frag("added", "A added."),
      "c.md": frag("fixed", "C fixed."),
    },
    (dir) => {
      const r = run(dir);
      assert.equal(r.ok, true);
      assert.equal(
        read(dir),
        EXISTING.replace(
          "- Old added.\n",
          "- Old added.\n- A added.\n- B added.\n",
        ).replace("- Old fixed.\n", "- Old fixed.\n- C fixed.\n"),
      );
    },
  );
});

test("plan:CHL-2 a missing section is created in Added, Changed, Fixed order", () => {
  withRepo(EXISTING, { "a.md": frag("changed", "A changed.") }, (dir) => {
    run(dir);
    assert.match(
      read(dir),
      /- Old added\.\n\n### Changed\n\n- A changed\.\n\n### Fixed\n\n- Old fixed\./,
    );
  });
});

test("plan:CHL-3 an empty Unreleased section takes new sections in order", () => {
  const empty = "# Changelog\n\n## [Unreleased]\n\n## [0.1.0]\n\n- x\n";
  withRepo(
    empty,
    { "a.md": frag("fixed", "F."), "b.md": frag("added", "A.") },
    (dir) => {
      run(dir);
      assert.equal(
        read(dir),
        "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- A.\n\n### Fixed\n\n- F.\n\n## [0.1.0]\n\n- x\n",
      );
    },
  );
});

test("plan:CHL-4 folded fragments are deleted, README.md is kept, entries below Unreleased are untouched", () => {
  withRepo(
    EXISTING,
    { "a.md": frag("added", "A."), "README.md": "# Format\n" },
    (dir) => {
      const r = run(dir);
      assert.deepEqual(r.folded, ["a.md"]);
      assert.deepEqual(fs.readdirSync(path.join(dir, "changes")), [
        "README.md",
      ]);
      assert.ok(read(dir).endsWith("## [0.1.0]\n\n### Added\n\n- Released.\n"));
    },
  );
});

test("plan:CHL-5 an invalid section is rejected and nothing is changed or deleted", () => {
  withRepo(
    EXISTING,
    { "a.md": frag("added", "A."), "bad.md": frag("removed", "B.") },
    (dir) => {
      const r = run(dir);
      assert.equal(r.ok, false);
      assert.match(
        r.errors[0],
        /bad\.md: section must be one of added, changed, fixed/,
      );
      assert.equal(read(dir), EXISTING);
      assert.deepEqual(fs.readdirSync(path.join(dir, "changes")).sort(), [
        "a.md",
        "bad.md",
      ]);
    },
  );
});

test("plan:CHL-6 missing front matter and empty text are rejected", () => {
  withRepo(
    EXISTING,
    { "a.md": "just text\n", "b.md": "---\nsection: added\n---\n" },
    (dir) => {
      const r = run(dir);
      assert.equal(r.ok, false);
      assert.equal(r.errors.length, 2);
      assert.match(r.errors[0], /a\.md: missing front matter/);
      assert.match(r.errors[1], /b\.md: no text/);
    },
  );
});

test("plan:CHL-7 --check validates without folding", () => {
  withRepo(EXISTING, { "a.md": frag("added", "A.") }, (dir) => {
    const r = spawnSync(process.execPath, [SCRIPT, "--check", "--root", dir], {
      encoding: "utf8",
    });
    assert.equal(r.status, 0);
    assert.equal(read(dir), EXISTING);
    assert.deepEqual(fs.readdirSync(path.join(dir, "changes")), ["a.md"]);
  });
  withRepo(EXISTING, { "a.md": frag("nope", "A.") }, (dir) => {
    const r = spawnSync(process.execPath, [SCRIPT, "--check", "--root", dir], {
      encoding: "utf8",
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /a\.md: section must be/);
  });
});

test("plan:CHL-8 a multi-line fragment becomes an indented bullet; CRLF input is accepted", () => {
  withRepo(
    EXISTING,
    {
      "a.md": "---\r\nsection: added\r\n---\r\nFirst line.\r\nSecond line.\r\n",
    },
    (dir) => {
      run(dir);
      assert.match(
        read(dir),
        /- Old added\.\n- First line\.\n {2}Second line\.\n\n### Fixed/,
      );
    },
  );
});
