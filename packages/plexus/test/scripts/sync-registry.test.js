import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkRegistry,
  syncRegistry,
} from "../../../../scripts/sync-registry.js";

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "px-sk2-sync-"));
}

function cleanTempDir(dir) {
  try {
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch {
    // best-effort cleanup on Windows
  }
}

test("plan:PD2 sync-registry copies spec registry to target", () => {
  const tmp = createTempDir();
  try {
    const src = path.join(tmp, "source-registry.json");
    const dest = path.join(tmp, "nested", "target-registry.json");
    const sampleData = JSON.stringify(
      { version: "1.0.0", commands: [] },
      null,
      2,
    );
    fs.writeFileSync(src, sampleData, "utf8");

    const result = syncRegistry({ sourcePath: src, targetPath: dest });
    assert.equal(result.ok, true);
    assert.equal(fs.existsSync(dest), true);
    assert.equal(fs.readFileSync(dest, "utf8"), sampleData);
  } finally {
    cleanTempDir(tmp);
  }
});

test("plan:PD2 sync-registry check passes when files match byte-for-byte", () => {
  const tmp = createTempDir();
  try {
    const src = path.join(tmp, "source.json");
    const dest = path.join(tmp, "target.json");
    const bytes = Buffer.from('{"test": true}\n', "utf8");
    fs.writeFileSync(src, bytes);
    fs.writeFileSync(dest, bytes);

    const check = checkRegistry({ sourcePath: src, targetPath: dest });
    assert.equal(check.ok, true);
  } finally {
    cleanTempDir(tmp);
  }
});

test("plan:PD2 sync-registry check fails when target file is missing", () => {
  const tmp = createTempDir();
  try {
    const src = path.join(tmp, "source.json");
    const dest = path.join(tmp, "nonexistent.json");
    fs.writeFileSync(src, '{"test": true}\n', "utf8");

    const check = checkRegistry({ sourcePath: src, targetPath: dest });
    assert.equal(check.ok, false);
    assert.match(check.message, /does not exist|missing/i);
  } finally {
    cleanTempDir(tmp);
  }
});

test("plan:PD2 sync-registry check fails when target file differs", () => {
  const tmp = createTempDir();
  try {
    const src = path.join(tmp, "source.json");
    const dest = path.join(tmp, "target.json");
    fs.writeFileSync(src, '{"version": 1}\n', "utf8");
    fs.writeFileSync(dest, '{"version": 2}\n', "utf8");

    const check = checkRegistry({ sourcePath: src, targetPath: dest });
    assert.equal(check.ok, false);
    assert.match(check.message, /differ|byte-for-byte/i);
  } finally {
    cleanTempDir(tmp);
  }
});

test("plan:PD2 sync-registry CLI runs check via spawnSync", () => {
  const scriptPath = path.resolve("scripts/sync-registry.js");
  const tmp = createTempDir();
  try {
    const src = path.join(tmp, "source.json");
    const dest = path.join(tmp, "target.json");
    fs.writeFileSync(src, '{"version": 1}\n', "utf8");
    fs.writeFileSync(dest, '{"version": 2}\n', "utf8");

    const res = spawnSync(
      process.execPath,
      [scriptPath, "--check", "--source", src, "--target", dest],
      {
        encoding: "utf8",
      },
    );
    assert.notEqual(res.status, 0);
  } finally {
    cleanTempDir(tmp);
  }
});
