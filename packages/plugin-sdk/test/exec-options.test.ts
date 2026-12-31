import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import { test } from "node:test";
import { createContext } from "../src/context.js";

const SECRET = "fake-printed-secret-1";

test("plugin:sdk-exec-secret-output a secret a command prints is hidden in logs, recordings and the caller's secrets", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "px-sdk-secret-"));
  t.after(() =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
  );
  let log = "";
  const stderr = new Writable({
    write(chunk, _enc, done) {
      log += chunk;
      done();
    },
  });
  const init: any = { test: { record_dir: dir } };
  const ctx = createContext(init, { stderr });
  const r = await ctx.exec(
    [process.execPath, "-e", `console.log(${JSON.stringify(SECRET)})`],
    { secretOutput: "tool:me" },
  );
  assert.equal(r.stdout.trim(), SECRET);
  ctx.log.info(`got ${SECRET}`);
  assert.match(log, /got \[secret:tool:me\]/);
  assert.equal(init.secrets["tool:me"], SECRET);
  const recorded = fs.readFileSync(path.join(dir, "exec.json"), "utf8");
  assert.equal(recorded.includes(SECRET), false);
  assert.equal(JSON.parse(recorded).calls[0].stdout.trim(), "[secret:tool:me]");
});

test("plugin:sdk-exec-timeout ctx.exec stops a command after timeoutMs and says so", async () => {
  const r = await createContext({}).exec(
    [process.execPath, "-e", "setInterval(() => {}, 1000)"],
    { timeoutMs: 50 },
  );
  assert.equal(r.timedOut, true);
  assert.notEqual(r.exit, 0);
});
