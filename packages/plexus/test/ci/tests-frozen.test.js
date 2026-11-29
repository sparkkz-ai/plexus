import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkTestsFrozen } from "../../../../scripts/ci/tests-frozen.js";
import { withWindowsRetry } from "../helpers/folders.js";
import { commitFile, initGitRepo, runGit } from "../helpers/git.js";

async function createTempRepo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "px-tf-test-"));
  await initGitRepo(dir, { initialBranch: "main" });
  await commitFile(dir, "README.md", "# Test Repo\n", "Initial commit");
  return dir;
}

async function removeTempRepo(dir) {
  await withWindowsRetry(async () => {
    await fs.rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });
}

test("plan:SK-3-13 tests-frozen passes for tests-first commit followed by clean code commit", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-01-worker"]);
  // Commit 1: Tests first
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test("behaviour:JOB-01 worker runs jobs", () => {});
`,
    "JOB-01 Add tests for worker",
  );
  // Commit 2: Code implementation
  await commitFile(
    dir,
    "packages/plexus/src/job.js",
    "export function runJob() { return true; }\n",
    "JOB-01 implement worker",
  );

  const result = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-01-worker",
    base: "main",
  });

  assert.equal(result.ok, true);
});

test("plan:SK-3-14 tests-frozen fails when test file from first commit is deleted", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-02-worker"]);
  // Commit 1: Tests first
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test("behaviour:JOB-02 test case", () => {});
`,
    "JOB-02 Add tests",
  );
  // Commit 2: Delete test file
  await fs.unlink(path.join(dir, "packages/plexus/test/job.test.js"));
  await runGit(dir, ["add", "packages/plexus/test/job.test.js"]);
  await runGit(dir, ["commit", "-m", "JOB-02 delete test file"]);

  const result = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-02-worker",
    base: "main",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "deleted_test_file");
  assert.ok(result.file.includes("job.test.js"));
});

test("plan:SK-3-15 tests-frozen fails when a test name from first commit is removed or renamed", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-03-worker"]);
  // Commit 1: Tests first with two tests
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test("behaviour:JOB-01 test one", () => {});
test("behaviour:JOB-02 test two", () => {});
`,
    "JOB-03 Add tests",
  );
  // Commit 2: Remove test two
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test("behaviour:JOB-01 test one", () => {});
`,
    "JOB-03 weaken tests",
  );

  const result = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-03-worker",
    base: "main",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "removed_test_name");
  assert.ok(
    result.missing && result.missing.includes("behaviour:JOB-02 test two"),
    `Expected missing test name, got: ${JSON.stringify(result)}`,
  );
});

test("plan:SK-3-16 tests-frozen fails on forbidden test.skip or it.skip", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-04-skip"]);
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test.skip("behaviour:JOB-04 skipped test", () => {});
`,
    "JOB-04 add skipped test",
  );

  const result = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-04-skip",
    base: "main",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "forbidden_modifier");
});

test("plan:SK-3-17 tests-frozen fails on forbidden it.todo or describe.todo", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-05-todo"]);
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import { it } from "node:test";
it.todo("behaviour:JOB-05 todo test");
`,
    "JOB-05 add todo test",
  );

  const result = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-05-todo",
    base: "main",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "forbidden_modifier");
});

test("plan:SK-3-18 tests-frozen fails on forbidden test.only or it.only or describe.only", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-06-only"]);
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test.only("behaviour:JOB-06 only test", () => {});
`,
    "JOB-06 add only test",
  );

  const result = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-06-only",
    base: "main",
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, "forbidden_modifier");
});

test("plan:SK-3-19 tests-frozen fails on forbidden options skip, todo, or only unless literal false", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-07-opts"]);
  // Fails with { skip: true }
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test("behaviour:JOB-07 opt skip", { skip: true }, () => {});
`,
    "JOB-07 add skip option",
  );

  const failResult = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-07-opts",
    base: "main",
  });
  assert.equal(failResult.ok, false);
  assert.equal(failResult.reason, "forbidden_modifier");

  // Passes with { skip: false }
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test("behaviour:JOB-07 opt skip false", { skip: false }, () => {});
`,
    "JOB-07 fix skip option to false",
  );

  const passResult = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-07-opts",
    base: "main",
  });
  assert.equal(passResult.ok, true);
});

test("plan:SK-3-20 tests-frozen allows onlyOn and skipOn calls and exempts platform.js", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-08-platform"]);
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import { onlyOn, skipOn } from "./helpers/platform.js";
onlyOn(["win32"], "behaviour:JOB-08 win test", () => {});
skipOn(["darwin"], "behaviour:JOB-08 non-mac test", () => {});
`,
    "JOB-08 add platform tests",
  );
  // Modify platform.js which contains { skip: ... }
  await commitFile(
    dir,
    "packages/plexus/test/helpers/platform.js",
    `import test from "node:test";
export function onlyOn(platforms, name, fn) {
  return test(name, { skip: "skipped platform" }, fn);
}
`,
    "JOB-08 update platform helper",
  );

  const result = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-08-platform",
    base: "main",
  });

  assert.equal(result.ok, true);
});

test("plan:SK-3-21 tests-frozen label test-change-approved overrides failures", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-09-override"]);
  await commitFile(
    dir,
    "packages/plexus/test/job.test.js",
    `import test from "node:test";
test.skip("behaviour:JOB-09 skipped test", () => {});
`,
    "JOB-09 skipped test with label",
  );

  // Array format
  const res1 = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-09-override",
    base: "main",
    labels: ["test-change-approved", "documentation"],
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.overridden, true);

  // JSON string format
  const res2 = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-09-override",
    base: "main",
    labels: '["test-change-approved"]',
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.overridden, true);

  // Comma-separated format
  const res3 = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-09-override",
    base: "main",
    labels: "test-change-approved,bug",
  });
  assert.equal(res3.ok, true);
  assert.equal(res3.overridden, true);
});

test("plan:SK-3-22 tests-frozen skips on non-item branches and 0 commits", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "spec/SCR-002-fix"]);
  const res1 = await checkTestsFrozen({
    cwd: dir,
    branch: "spec/SCR-002-fix",
    base: "main",
  });
  assert.equal(res1.ok, true);
  assert.equal(res1.skipped, true);

  await runGit(dir, ["checkout", "-b", "item/empty-branch"]);
  const res2 = await checkTestsFrozen({
    cwd: dir,
    branch: "item/empty-branch",
    base: "main",
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.skipped, true);
});

test("plan:SK-3-23 tests-frozen ignores helper modules not named test.js in first commit", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/JOB-10-helper"]);
  // First commit adds a helper
  await commitFile(
    dir,
    "packages/plexus/test/helpers/my-util.js",
    "export function helper() { return 42; }\n",
    "JOB-10 add helper",
  );
  // Second commit deletes the helper
  await fs.unlink(path.join(dir, "packages/plexus/test/helpers/my-util.js"));
  await runGit(dir, ["add", "packages/plexus/test/helpers/my-util.js"]);
  await runGit(dir, ["commit", "-m", "JOB-10 delete helper"]);

  const result = await checkTestsFrozen({
    cwd: dir,
    branch: "item/JOB-10-helper",
    base: "main",
  });

  assert.equal(result.ok, true);
});
