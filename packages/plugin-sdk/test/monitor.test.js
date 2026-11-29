import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createContext } from "../src/context.js";

const MONITOR = Symbol.for("plexus.testkit.monitor");

test("kit:A4 ctx.http and ctx.exec report replayed and unmatched calls to the contract kit's monitor", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "px-sdk-monitor-"));
  t.after(() =>
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  fs.writeFileSync(
    path.join(dir, "http.json"),
    JSON.stringify({
      interactions: [
        {
          request: { method: "POST", url: "https://x.invalid/a" },
          response: { status: 201, body: {} },
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(dir, "exec.json"),
    JSON.stringify({ calls: [{ argv: ["tool", "go"], exit: 0 }] }),
  );
  /** @type {any[]} */
  const events = [];
  /** @type {any} */ (globalThis)[MONITOR] = (/** @type {any} */ e) =>
    events.push(e);
  t.after(() => {
    delete (/** @type {any} */ (globalThis)[MONITOR]);
  });

  const ctx = createContext({ test: { replay_dir: dir } });
  await ctx.http("https://x.invalid/a", { method: "POST", body: '{"k":1}' });
  await assert.rejects(ctx.http("https://x.invalid/b"));
  await ctx.exec(["tool", "go"], { env: { KIT_VAR: "v" }, cwd: dir });
  await assert.rejects(ctx.exec(["tool", "stop"]));

  assert.equal(events.length, 4);
  assert.deepEqual(
    { ...events[0] },
    {
      type: "http",
      method: "POST",
      url: "https://x.invalid/a",
      body: '{"k":1}',
      status: 201,
      replayed: true,
    },
  );
  assert.equal(events[1].type, "http");
  assert.equal(events[1].replayed, false);
  assert.equal(events[2].type, "exec");
  assert.deepEqual(events[2].argv, ["tool", "go"]);
  assert.equal(events[2].env.KIT_VAR, "v");
  assert.equal(events[2].cwd, dir);
  assert.equal(events[2].replayed, true);
  assert.deepEqual(
    {
      type: events[3].type,
      argv: events[3].argv,
      replayed: events[3].replayed,
    },
    { type: "exec", argv: ["tool", "stop"], replayed: false },
  );

  delete (/** @type {any} */ (globalThis)[MONITOR]);
  const quiet = createContext({ test: { replay_dir: dir } });
  await quiet.exec(["tool", "go"]);
  assert.equal(events.length, 4);
});
