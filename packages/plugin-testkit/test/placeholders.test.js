import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runPackage } from "../src/index.js";
import { FAST, fixture } from "./helpers.js";

const SDK = pathToFileURL(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "plugin-sdk",
    "src",
    "index.js",
  ),
).href;

// An integration whose refs.get runs a command naming its plugin folder.
const PLUGIN = `import path from "node:path";
import { serve } from ${JSON.stringify(SDK)};
serve({
  describe: {
    id: "integration-good",
    interface: "integration",
    protocol: 1,
    version: "0.1.0",
    capabilities: { refs: true, poll: false, actions: false },
    max_concurrency: 2,
  },
  async init() { return { ok: true }; },
  refs: {
    async parse() { return { refs: [] }; },
    async get(params, ctx) {
      const dir = process.env.PLEXUS_PLUGIN_DIR;
      const r = await ctx.exec(["plexus-fu1-missing-tool", path.join(dir, "marketplace")]);
      return {
        items: params.refs.map((ref) => ({
          ref, ok: true, title: String(r.exit), state: "open",
          url: "https://good.invalid/items/1",
        })),
      };
    },
  },
});
`;

/** A copy of the good package with the plugin above and an exec fixture. */
/** @param {string} [execJson] */
function makePackage(execJson) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plexus-kit-fu1-"));
  fs.cpSync(fixture("good"), dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.js"), PLUGIN);
  const fixtures = path.join(dir, "test", "fixtures", "integration-good");
  fs.rmSync(path.join(fixtures, "http.json"));
  if (execJson) fs.writeFileSync(path.join(fixtures, "exec.json"), execJson);
  return { dir, fixtures };
}

/** @param {string} dir */
function remove(dir) {
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}

test("plan:FU-1-6 the kit replays an exec.json argv holding {plugin_dir}", async () => {
  // refs.get runs in several kit tests; each run consumes one call.
  const call = {
    argv: ["plexus-fu1-missing-tool", `{plugin_dir}${path.sep}marketplace`],
    exit: 0,
    stdout: "",
    stderr: "",
  };
  const exec = { calls: Array.from({ length: 20 }, () => call) };
  const { dir } = makePackage(`${JSON.stringify(exec)}\n`);
  try {
    const run = await runPackage(dir, { timeouts: FAST });
    const a4 = run.plugins[0].results.A4;
    assert.equal(a4.status, "pass", a4.detail);
  } finally {
    remove(dir);
  }
});

test("plan:FU-1-7 the kit with --record writes {plugin_dir} into exec.json", async () => {
  const { dir, fixtures } = makePackage();
  try {
    await runPackage(dir, { timeouts: FAST, record: true });
    const recorded = JSON.parse(
      fs.readFileSync(path.join(fixtures, "exec.json"), "utf8"),
    );
    assert.ok(recorded.calls.length > 0);
    for (const call of recorded.calls) {
      assert.deepEqual(call.argv, [
        "plexus-fu1-missing-tool",
        `{plugin_dir}${path.sep}marketplace`,
      ]);
    }
  } finally {
    remove(dir);
  }
});
