import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createTempFolders } from "../helpers/index.js";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const SCRIPT = path.join(REPO_ROOT, "scripts", "check-ux-coverage.js");

/**
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function run(args) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, ...args],
      { cwd: REPO_ROOT, timeout: 30000, windowsHide: true },
      (err, stdout, stderr) => {
        const code = err ? Number(/** @type {any} */ (err).code ?? 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

test("plan:DB-0-3 the coverage script lists every UX- id in spec/ux and exits 0", async () => {
  const uxDir = path.join(REPO_ROOT, "spec", "ux");
  /** @type {string[]} */
  const ids = [];
  for (const f of (await fs.readdir(uxDir)).sort()) {
    if (!f.endsWith(".md")) continue;
    const text = await fs.readFile(path.join(uxDir, f), "utf8");
    for (const m of text.matchAll(/^(UX-[A-Za-z0-9-]+)\. /gm)) ids.push(m[1]);
  }
  assert.ok(ids.length > 0);

  const { code, stdout } = await run([]);
  assert.equal(code, 0);
  const lines = stdout.split(/\r?\n/);
  for (const id of ids) {
    const line = lines.find((l) => new RegExp(`\\b${id}$`).test(l.trim()));
    assert.ok(line, `${id} is listed`);
    assert.match(line, /^\s*(covered|missing)\s+UX-/);
  }
  assert.match(stdout, new RegExp(`of ${ids.length} UX scenarios have a test`));
});

test("plan:DB-0-4 the coverage script reports which UX ids have a test", async (t) => {
  const { rootDir, cleanup } = await createTempFolders();
  t.after(cleanup);
  const spec = path.join(rootDir, "spec");
  const tests = path.join(rootDir, "tests");
  await fs.mkdir(path.join(spec, "ux"), { recursive: true });
  await fs.mkdir(tests, { recursive: true });
  await fs.writeFile(
    path.join(spec, "ux", "board.md"),
    "## 4. Acceptance scenarios\n\nUX-board-01. Given a board.\nUX-board-02. Given a card.\n",
  );
  await fs.writeFile(
    path.join(tests, "board.ux.js"),
    'import test from "node:test";\ntest("ux:UX-board-02 moves", () => {});\ntest.skip("ux:UX-board-01 skipped", () => {});\n',
  );

  const { code, stdout } = await run(["--spec", spec, "--tests", tests]);
  assert.equal(code, 0);
  assert.match(stdout, /^\s*missing\s+UX-board-01$/m);
  assert.match(stdout, /^\s*covered\s+UX-board-02$/m);
  assert.match(stdout, /1 of 2 UX scenarios have a test/);
});
