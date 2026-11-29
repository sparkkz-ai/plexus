import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { satisfiesRange, validateManifest } from "../src/index.js";
import { fixture } from "./helpers.js";

/** @param {string} dir @param {object} [options] */
function check(dir, options) {
  return validateManifest(fixture("manifests", dir), options);
}

/** @param {{problems: any[]}} res @param {string} rule */
function ofRule(res, rule) {
  return res.problems.filter((p) => p.rule === rule);
}

/**
 * Writes a throwaway package and returns its folder.
 * @param {Record<string, string>} files
 */
function tempPackage(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plexus-kit-m-"));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

/** @param {string} dir */
function removeTemp(dir) {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}

const BASE = 'id: temp-pack\nversion: 1.0.0\nrequires:\n  plexus: ">=0.1.0"\n';

/**
 * Standard pass/fail pair for one rule.
 * @param {number} n
 * @param {string} code
 */
async function passAndFail(t, n, code) {
  await t.test("passing fixture", () => {
    const res = check(`m${n}-pass`);
    assert.deepEqual(res.problems, []);
    assert.equal(res.ok, true);
  });
  await t.test("failing fixture", () => {
    const res = check(`m${n}-fail`);
    const found = ofRule(res, `M${n}`);
    assert.ok(found.length > 0, JSON.stringify(res.problems));
    assert.equal(found[0].code, code);
    assert.equal(typeof found[0].reason, "string");
  });
}

test("kit:M1", async (t) => {
  await passAndFail(t, 1, "invalid");
  await t.test("failure carries a JSON Pointer", () => {
    const [problem] = ofRule(check("m1-fail"), "M1");
    assert.equal(problem.field, "/colour");
  });
  await t.test("YAML that does not parse", () => {
    const dir = tempPackage({ "plexus-extension.yaml": "id: [unclosed\n" });
    try {
      assert.ok(ofRule(validateManifest(dir), "M1").length > 0);
    } finally {
      removeTemp(dir);
    }
  });
  await t.test("env_passthrough with a session-identity prefix", () => {
    const dir = tempPackage({
      "plexus-extension.yaml": `${BASE}plugins:\n  - id: integration-x\n    interface: integration\n    entry:\n      node: p.js\n    env_passthrough: [ORCA_AGENT_SESSION_ID]\n`,
      "p.js": "",
    });
    try {
      const [problem] = ofRule(validateManifest(dir), "M1");
      assert.equal(problem?.field, "/plugins/0/env_passthrough/0");
    } finally {
      removeTemp(dir);
    }
  });
});

test("kit:M2", async (t) => {
  await passAndFail(t, 2, "invalid");
  await t.test("reason names the range", () => {
    const [problem] = ofRule(check("m2-fail"), "M2");
    assert.match(problem.reason, /needs Plexus >=99\.0\.0/);
  });
  await t.test("an invalid range", () => {
    const res = check("m2-pass", { plexusVersion: "1.0.0" });
    assert.deepEqual(res.problems, []);
    const dir = tempPackage({
      "plexus-extension.yaml": BASE.replace(">=0.1.0", "not a range"),
    });
    try {
      assert.ok(ofRule(validateManifest(dir), "M2").length > 0);
    } finally {
      removeTemp(dir);
    }
  });
  await t.test("npm range forms", () => {
    const yes = [
      ["1.2.3", "^1.0.0"],
      ["1.2.3", "~1.2.0"],
      ["1.2.3", ">=1.2.3 <2"],
      ["1.2.3", "1.x"],
      ["1.2.3", "*"],
      ["1.2.3", "1.0.0 - 1.5.0"],
      ["0.1.5", "^0.1.0"],
      ["2.0.0", "^1.0.0 || ^2.0.0"],
      ["1.0.0", ""],
    ];
    const no = [
      ["2.0.0", "^1.0.0"],
      ["0.2.0", "^0.1.0"],
      ["1.3.0", "~1.2.0"],
      ["1.0.0-beta.1", ">=0.9.0"],
      ["1.6.0", "1.0.0 - 1.5.0"],
    ];
    for (const [v, r] of yes)
      assert.equal(satisfiesRange(v, r), true, `${v} ${r}`);
    for (const [v, r] of no)
      assert.equal(satisfiesRange(v, r), false, `${v} ${r}`);
    assert.equal(satisfiesRange("1.0.0", "banana"), null);
  });
});

test("kit:M3", async (t) => {
  await passAndFail(t, 3, "invalid");
  await t.test("a symlink that leaves the package", (st) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "plexus-kit-out-"));
    fs.writeFileSync(path.join(outside, "note.md"), "x\n");
    const dir = tempPackage({
      "plexus-extension.yaml": `${BASE}fragments:\n  - file: fragments/note.md\n    roles: [worker]\n`,
    });
    try {
      fs.mkdirSync(path.join(dir, "fragments"));
      try {
        fs.symlinkSync(
          path.join(outside, "note.md"),
          path.join(dir, "fragments", "note.md"),
        );
      } catch {
        st.skip("symlinks not permitted here");
        return;
      }
      const [problem] = ofRule(validateManifest(dir), "M3");
      assert.equal(problem?.field, "/fragments/0/file");
    } finally {
      removeTemp(dir);
      removeTemp(outside);
    }
  });
});

test("kit:M4", async (t) => {
  await passAndFail(t, 4, "invalid");
});

test("kit:M5", async (t) => {
  await passAndFail(t, 5, "conflict");
  await t.test("a plugin id an installed package already provides", () => {
    const res = check("m5-pass", {
      installedPluginIds: ["integration-five-b"],
    });
    assert.equal(ofRule(res, "M5")[0]?.code, "conflict");
  });
});

test("kit:M6", async (t) => {
  await passAndFail(t, 6, "invalid");
});

test("kit:M7", async (t) => {
  await passAndFail(t, 7, "invalid");
  await t.test("a role that is not a role name", () => {
    const dir = tempPackage({
      "plexus-extension.yaml": `${BASE}fragments:\n  - file: note.md\n    roles: [chef]\n`,
      "note.md": "x\n",
    });
    try {
      assert.ok(ofRule(validateManifest(dir), "M7").length > 0);
    } finally {
      removeTemp(dir);
    }
  });
});

test("kit:M8", async (t) => {
  await passAndFail(t, 8, "invalid");
  await t.test("a file that is not valid JSON Schema", () => {
    const dir = tempPackage({
      "plexus-extension.yaml": `${BASE}config_schema: c.json\n`,
      "c.json": '{"type": 12}',
    });
    try {
      assert.ok(ofRule(validateManifest(dir), "M8").length > 0);
    } finally {
      removeTemp(dir);
    }
  });
});

test("kit:M9", async (t) => {
  await passAndFail(t, 9, "invalid");
});

test("kit:M10", async (t) => {
  await passAndFail(t, 10, "invalid");
  await t.test("only the contribution is disabled", () => {
    const res = check("m10-fail");
    assert.equal(res.ok, true);
    assert.equal(ofRule(res, "M10")[0].field, "/dashboard/0");
  });
  await t.test("an unknown command", () => {
    const dir = tempPackage({
      "plexus-extension.yaml": `${BASE}dashboard:\n  - type: action\n    kind: job\n    label: Nope\n    command: job.nope\n`,
    });
    try {
      assert.ok(ofRule(validateManifest(dir), "M10").length > 0);
    } finally {
      removeTemp(dir);
    }
  });
});

test("kit:M11", async (t) => {
  await passAndFail(t, 11, "invalid");
  await t.test("accepted in the core manifest", () => {
    assert.deepEqual(check("m11-fail", { core: true }).problems, []);
  });
});

test("kit:M12", async (t) => {
  await passAndFail(t, 12, "invalid");
  await t.test("an invalid job type", () => {
    const dir = tempPackage({
      "plexus-extension.yaml": `${BASE}job_types:\n  - job-types/bug.yaml\n`,
      "job-types/bug.yaml": "name: bug\n",
    });
    try {
      assert.ok(ofRule(validateManifest(dir), "M12").length > 0);
    } finally {
      removeTemp(dir);
    }
  });
});
