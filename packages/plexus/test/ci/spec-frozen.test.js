import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkSpecFrozen } from "../../../../scripts/ci/spec-frozen.js";
import { withWindowsRetry } from "../helpers/folders.js";
import { commitFile, initGitRepo, runGit } from "../helpers/git.js";

async function createTempRepo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "px-sf-test-"));
  await initGitRepo(dir, { initialBranch: "main" });
  await commitFile(dir, "README.md", "# Test Repo\n", "Initial commit");
  await commitFile(dir, "spec/README.md", "# Spec\n", "Add spec");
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

test("plan:SK-3-08 spec-frozen fails when item branch modifies file under spec", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/DS-01-new-feature"]);
  await commitFile(
    dir,
    "spec/README.md",
    "# Modified Spec\n",
    "DS-01 modify spec",
  );

  const result = await checkSpecFrozen({
    cwd: dir,
    branch: "item/DS-01-new-feature",
    base: "main",
    env: {},
  });

  assert.equal(result.ok, false);
  assert.ok(Array.isArray(result.files));
  assert.ok(
    result.files.some((f) => f.replace(/\\/g, "/") === "spec/README.md"),
    `Expected spec/README.md in failed files: ${JSON.stringify(result.files)}`,
  );
});

test("plan:SK-3-09 spec-frozen passes when item branch modifies only packages or scripts", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/DS-02-core-store"]);
  await commitFile(
    dir,
    "packages/plexus/src/core/store.js",
    "export const store = {};\n",
    "DS-02 add store",
  );

  const result = await checkSpecFrozen({
    cwd: dir,
    branch: "item/DS-02-core-store",
    base: "main",
    env: {},
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.files, []);
});

test("plan:SK-3-10 spec-frozen skips non-item branches even if spec files are modified", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "spec/SCR-001-fix-typo"]);
  await commitFile(
    dir,
    "spec/README.md",
    "# Spec with typo fixed\n",
    "SCR-001 fix typo",
  );

  const result = await checkSpecFrozen({
    cwd: dir,
    branch: "spec/SCR-001-fix-typo",
    base: "main",
    env: {},
  });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
});

test("plan:SK-3-11 spec-frozen resolves branch and base from env when options are omitted", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/DS-03-test-env"]);
  await commitFile(
    dir,
    "packages/code.js",
    "console.log('hi');\n",
    "DS-03 code",
  );

  const result = await checkSpecFrozen({
    cwd: dir,
    base: "main",
    env: {
      GITHUB_HEAD_REF: "item/DS-03-test-env",
      GITHUB_BASE_REF: "main",
    },
  });

  assert.equal(result.ok, true);
});

test("plan:SK-3-12 spec-frozen skips when branch has 0 commits against base", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/empty-branch"]);

  const result = await checkSpecFrozen({
    cwd: dir,
    branch: "item/empty-branch",
    base: "main",
    env: {},
  });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
});

test("plan:SK-3-24 spec-frozen fails when item branch deletes a file under spec", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/DS-04-delete-spec"]);
  await runGit(dir, ["rm", "spec/README.md"]);
  await runGit(dir, ["commit", "-m", "DS-04 delete spec"]);

  const result = await checkSpecFrozen({
    cwd: dir,
    branch: "item/DS-04-delete-spec",
    base: "main",
    env: {},
  });

  assert.equal(result.ok, false);
  assert.ok(
    result.files?.includes("spec/README.md"),
    `Expected spec/README.md in failed files: ${JSON.stringify(result)}`,
  );
});

test("plan:SK-3-25 spec-frozen fails when item branch renames a file under spec or moves it out of spec", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/DS-05-rename-spec"]);
  await runGit(dir, ["mv", "spec/README.md", "spec/INDEX.md"]);
  await runGit(dir, ["commit", "-m", "DS-05 rename spec"]);

  const renamed = await checkSpecFrozen({
    cwd: dir,
    branch: "item/DS-05-rename-spec",
    base: "main",
    env: {},
  });
  assert.equal(renamed.ok, false);
  assert.ok((renamed.files ?? []).length > 0);

  await runGit(dir, ["mv", "spec/INDEX.md", "docs-INDEX.md"]);
  await runGit(dir, ["commit", "-m", "DS-05 move spec out"]);

  const moved = await checkSpecFrozen({
    cwd: dir,
    branch: "item/DS-05-rename-spec",
    base: "main",
    env: {},
  });
  assert.equal(moved.ok, false);
  assert.ok(
    moved.files?.includes("spec/README.md"),
    `Expected spec/README.md in failed files: ${JSON.stringify(moved)}`,
  );
});

test("plan:SK-3-26 spec-frozen fails closed when the base ref cannot be resolved", async (t) => {
  const dir = await createTempRepo();
  t.after(() => removeTempRepo(dir));

  await runGit(dir, ["checkout", "-b", "item/DS-06-bad-base"]);
  await commitFile(dir, "spec/README.md", "# Changed\n", "DS-06 modify spec");

  const result = await checkSpecFrozen({
    cwd: dir,
    branch: "item/DS-06-bad-base",
    base: "nonexistent-ref-xyz",
    env: {},
  });

  assert.equal(result.ok, false);
  assert.notEqual(result.skipped, true);
  assert.equal(result.reason, "git_error");
});
