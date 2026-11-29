import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { serve } from "../src/index.js";
import { createLineReader, encodeMessage } from "../src/protocol/index.js";

/** @param {any} impl */
function harness(impl) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  /** @type {any[]} */
  const responses = [];
  const reader = createLineReader((/** @type {any} */ msg) => {
    responses.push(msg);
  });
  stdout.on("data", (chunk) => reader.feed(chunk));
  const server = serve(impl, {
    stdin,
    stdout,
    stderr,
    exitOnShutdown: false,
  });
  let next = 1;
  return {
    /** @param {string} method @param {any} params */
    async call(method, params) {
      const id = next++;
      stdin.write(encodeMessage({ jsonrpc: "2.0", id, method, params }));
      for (let i = 0; i < 300; i++) {
        const found = responses.find((r) => r.id === id);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`no response to ${method}`);
    },
    async close() {
      if (typeof server?.close === "function") await server.close();
      stdin.end();
    },
  };
}

/** @param {import("node:test").TestContext} t @param {string} prefix */
function tempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() =>
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );
  return dir;
}

/** The folders of a run, nested as in production: the plugin dir under the cache dir. */
/** @param {string} root */
function runPaths(root) {
  const cache = path.join(root, "cache", "plexus");
  return {
    plugin_dir: path.join(cache, "plugins", "host-x"),
    data_dir: path.join(root, "data"),
    config_dir: path.join(root, "config"),
    cache_dir: cache,
    placement: path.join(root, "work", "app"),
  };
}

test("plan:FU-1-1 exec replay substitutes {plugin_dir} and {data_dir} from init before matching", async (t) => {
  const dir = tempDir(t, "px-fu1-exec-");
  const p = runPaths(dir);
  fs.writeFileSync(
    path.join(dir, "exec.json"),
    JSON.stringify({
      calls: [
        {
          argv: [
            "tool",
            "add",
            "{plugin_dir}/marketplace",
            "--data={data_dir}",
          ],
          exit: 0,
          stdout: "added",
          stderr: "",
        },
      ],
    }),
  );
  /** @type {any} */
  let got = null;
  const h = harness({
    describe: { id: "host-x", interface: "host" },
    async run(/** @type {any} */ _params, /** @type {any} */ ctx) {
      got = await ctx.exec([
        "tool",
        "add",
        `${p.plugin_dir}/marketplace`,
        `--data=${p.data_dir}`,
      ]);
      return { ok: true };
    },
  });
  t.after(() => h.close());
  await h.call("init", {
    plugin_dir: p.plugin_dir,
    data_dir: p.data_dir,
    test: { replay_dir: dir },
  });
  const res = await h.call("run", {});
  assert.equal(res.result?.ok, true, JSON.stringify(res));
  assert.deepEqual(got, { exit: 0, stdout: "added", stderr: "" });
});

test("plan:FU-1-2 http replay substitutes placeholders in the URL and the body before matching", async (t) => {
  const dir = tempDir(t, "px-fu1-http-");
  const p = runPaths(dir);
  fs.writeFileSync(
    path.join(dir, "http.json"),
    JSON.stringify({
      interactions: [
        {
          request: {
            method: "POST",
            url: "http://127.0.0.1:1/open?dir={data_dir}",
            body: { folder: "{plugin_dir}", files: ["{plugin_dir}/a.json"] },
          },
          response: { status: 200, body: { done: true } },
          delay_ms: 0,
        },
      ],
    }),
  );
  /** @type {any} */
  let got = null;
  const h = harness({
    describe: { id: "integration-x", interface: "integration" },
    async run(/** @type {any} */ _params, /** @type {any} */ ctx) {
      const r = await ctx.http(`http://127.0.0.1:1/open?dir=${p.data_dir}`, {
        method: "POST",
        body: JSON.stringify({
          folder: p.plugin_dir,
          files: [`${p.plugin_dir}/a.json`],
        }),
      });
      got = await r.json();
      return { ok: true };
    },
  });
  t.after(() => h.close());
  await h.call("init", {
    plugin_dir: p.plugin_dir,
    data_dir: p.data_dir,
    test: { replay_dir: dir },
  });
  const res = await h.call("run", {});
  assert.equal(res.result?.ok, true, JSON.stringify(res));
  assert.deepEqual(got, { done: true });
});

test("plan:FU-1-3 {config_dir}, {cache_dir}, {data_dir} and {placement} come from the call's params", async (t) => {
  const dir = tempDir(t, "px-fu1-params-");
  const p = runPaths(dir);
  const callData = path.join(dir, "call-data");
  fs.writeFileSync(
    path.join(dir, "exec.json"),
    JSON.stringify({
      calls: [
        {
          argv: [
            "tool",
            "{config_dir}",
            "{cache_dir}",
            "{data_dir}",
            "--worktree",
            "path:{placement}",
          ],
          exit: 0,
          stdout: "ok",
          stderr: "",
        },
      ],
    }),
  );
  /** @type {any} */
  let got = null;
  const h = harness({
    describe: { id: "host-x", interface: "host" },
    async spawn(/** @type {any} */ params, /** @type {any} */ ctx) {
      got = await ctx.exec([
        "tool",
        params.config_dir,
        params.cache_dir,
        params.data_dir,
        "--worktree",
        `path:${params.placement.path}`,
      ]);
      return { ok: true };
    },
  });
  t.after(() => h.close());
  await h.call("init", {
    plugin_dir: p.plugin_dir,
    data_dir: p.data_dir,
    test: { replay_dir: dir },
  });
  const res = await h.call("spawn", {
    config_dir: p.config_dir,
    cache_dir: p.cache_dir,
    data_dir: callData,
    placement: { kind: "worktree", path: p.placement },
  });
  assert.equal(res.result?.ok, true, JSON.stringify(res));
  assert.deepEqual(got, { exit: 0, stdout: "ok", stderr: "" });
});

test("plan:FU-1-4 exec --record writes the placeholders back in place of the run's paths", async (t) => {
  const dir = tempDir(t, "px-fu1-exec-rec-");
  const recordDir = path.join(dir, "fixtures");
  const p = runPaths(dir);
  const h = harness({
    describe: { id: "host-x", interface: "host" },
    async spawn(/** @type {any} */ params, /** @type {any} */ ctx) {
      await ctx.exec([
        process.execPath,
        "-e",
        "process.exit(0)",
        path.join(p.plugin_dir, "marketplace"),
        params.cache_dir,
        `--worktree=path:${params.placement.path}`,
        params.config_dir,
        p.data_dir,
      ]);
      return { ok: true };
    },
  });
  t.after(() => h.close());
  await h.call("init", {
    plugin_dir: p.plugin_dir,
    data_dir: p.data_dir,
    test: { record_dir: recordDir },
  });
  const res = await h.call("spawn", {
    config_dir: p.config_dir,
    cache_dir: p.cache_dir,
    placement: { kind: "folder", path: p.placement },
  });
  assert.equal(res.result?.ok, true, JSON.stringify(res));
  const recorded = JSON.parse(
    fs.readFileSync(path.join(recordDir, "exec.json"), "utf8"),
  );
  assert.deepEqual(recorded.calls[0].argv.slice(3), [
    `{plugin_dir}${path.sep}marketplace`,
    "{cache_dir}",
    "--worktree=path:{placement}",
    "{config_dir}",
    "{data_dir}",
  ]);
});

test("plan:FU-1-5 http --record writes the placeholders back in the URL and the body", async (t) => {
  const dir = tempDir(t, "px-fu1-http-rec-");
  const recordDir = path.join(dir, "fixtures");
  const p = runPaths(dir);
  const http = await import("node:http");
  const server = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(null)));
  t.after(() => new Promise((r) => server.close(() => r(null))));
  const port = /** @type {any} */ (server.address()).port;
  const h = harness({
    describe: { id: "integration-x", interface: "integration" },
    async run(/** @type {any} */ _params, /** @type {any} */ ctx) {
      const r = await ctx.http(
        `http://127.0.0.1:${port}/open?dir=${p.data_dir}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ folder: p.plugin_dir }),
        },
      );
      await r.text();
      return { ok: true };
    },
  });
  t.after(() => h.close());
  await h.call("init", {
    plugin_dir: p.plugin_dir,
    data_dir: p.data_dir,
    test: { record_dir: recordDir },
  });
  const res = await h.call("run", {});
  assert.equal(res.result?.ok, true, JSON.stringify(res));
  const recorded = JSON.parse(
    fs.readFileSync(path.join(recordDir, "http.json"), "utf8"),
  );
  const request = recorded.interactions[0].request;
  assert.equal(request.url, `http://127.0.0.1:${port}/open?dir={data_dir}`);
  assert.deepEqual(request.body, { folder: "{plugin_dir}" });
});
