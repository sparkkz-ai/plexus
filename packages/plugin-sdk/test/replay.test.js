import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { serve } from "../src/index.js";
import { createLineReader, encodeMessage } from "../src/protocol/index.js";

function createTestHarness(impl, options = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const responses = [];

  const lineReader = createLineReader((msg) => {
    responses.push(msg);
  });
  stdout.on("data", (chunk) => lineReader.feed(chunk));

  const server = serve(impl, {
    stdin,
    stdout,
    stderr,
    exitOnShutdown: false,
    ...options,
  });

  return {
    server,
    stdin,
    stdout,
    stderr,
    responses,
    send(req) {
      stdin.write(encodeMessage(req));
    },
    async waitForResponse(id) {
      for (let i = 0; i < 200; i++) {
        const found = responses.find((r) => r.id === id);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`Timed out waiting for response id ${id}`);
    },
    async close() {
      if (server && typeof server.close === "function") {
        await server.close();
      }
      stdin.end();
    },
  };
}

test("kit:A4 ctx.http in replay mode matches method, URL, body and consumes in order per match key", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "px-sdk-http-replay-"));
  t.after(() =>
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );

  const httpFixture = {
    interactions: [
      {
        request: {
          method: "GET",
          url: "https://api.example.com/items?page=1",
        },
        response: {
          status: 200,
          headers: { "x-page": "1" },
          body: { page: 1, items: ["first-1"] },
        },
        delay_ms: 0,
      },
      {
        request: {
          method: "POST",
          url: "https://api.example.com/items",
          body: { name: "item-b" },
        },
        response: {
          status: 201,
          headers: { location: "/items/b" },
          body: { id: "b" },
        },
        delay_ms: 0,
      },
      {
        request: {
          method: "GET",
          url: "https://api.example.com/items?page=1",
        },
        response: {
          status: 200,
          headers: { "x-page": "1" },
          body: { page: 1, items: ["second-1"] },
        },
        delay_ms: 0,
      },
    ],
  };

  fs.writeFileSync(
    path.join(tmpDir, "http.json"),
    JSON.stringify(httpFixture, null, 2),
    "utf8",
  );

  let captured = [];
  const harness = createTestHarness({
    describe: { id: "integration-http-replay", interface: "integration" },
    async run(_params, ctx) {
      // 1. GET page 1 -> should match first interaction
      const r1 = await ctx.http("https://api.example.com/items?page=1");
      const b1 = await r1.json();

      // 2. POST item-b -> should match second interaction
      const r2 = await ctx.http("https://api.example.com/items", {
        method: "POST",
        body: JSON.stringify({ name: "item-b" }),
      });
      const b2 = await r2.json();

      // 3. GET page 1 again -> should consume second GET page 1 interaction in order
      const r3 = await ctx.http("https://api.example.com/items?page=1");
      const b3 = await r3.json();

      captured = [b1, b2, b3];
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: { test: { replay_dir: tmpDir } },
  });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "run", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, true);

  assert.deepEqual(captured[0], { page: 1, items: ["first-1"] });
  assert.deepEqual(captured[1], { id: "b" });
  assert.deepEqual(captured[2], { page: 1, items: ["second-1"] });
});

test("kit:A4 ctx.http response object provides status, ok, headers, json(), and text()", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "px-sdk-http-resp-"));
  t.after(() =>
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );

  const httpFixture = {
    interactions: [
      {
        request: { method: "GET", url: "https://api.example.com/text" },
        response: {
          status: 200,
          headers: { "content-type": "text/plain" },
          body: "hello world",
        },
      },
      {
        request: { method: "GET", url: "https://api.example.com/404" },
        response: {
          status: 404,
          headers: { "content-type": "application/json" },
          body: { error: "not found" },
        },
      },
    ],
  };

  fs.writeFileSync(
    path.join(tmpDir, "http.json"),
    JSON.stringify(httpFixture, null, 2),
    "utf8",
  );

  let details = {};
  const harness = createTestHarness({
    describe: { id: "integration-http-resp", interface: "integration" },
    async run(_params, ctx) {
      const r1 = await ctx.http("https://api.example.com/text");
      const t1 = await r1.text();

      const r2 = await ctx.http("https://api.example.com/404");
      const j2 = await r2.json();

      details = {
        r1Status: r1.status,
        r1Ok: r1.ok,
        r1ContentType: r1.headers.get("content-type"),
        r1Text: t1,
        r2Status: r2.status,
        r2Ok: r2.ok,
        r2Body: j2,
      };
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: { test: { replay_dir: tmpDir } },
  });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "run", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, true);

  assert.equal(details.r1Status, 200);
  assert.equal(details.r1Ok, true);
  assert.equal(details.r1ContentType, "text/plain");
  assert.equal(details.r1Text, "hello world");
  assert.equal(details.r2Status, 404);
  assert.equal(details.r2Ok, false);
  assert.deepEqual(details.r2Body, { error: "not found" });
});

test("plugin:sdk-http-replay-unmatched ctx.http throws unmatched fixture error without calling fetch", async (t) => {
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "px-sdk-http-unmatched-"),
  );
  t.after(() =>
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );

  // Empty interactions
  fs.writeFileSync(
    path.join(tmpDir, "http.json"),
    JSON.stringify({ interactions: [] }),
    "utf8",
  );

  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = /** @type {typeof fetch} */ (
    async () => {
      fetchCalls++;
      return new Response("{}", { status: 200 });
    }
  );
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const harness = createTestHarness({
    describe: { id: "integration-unmatched", interface: "integration" },
    async run(_params, ctx) {
      await ctx.http("https://api.example.com/not-in-fixtures");
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: { test: { replay_dir: tmpDir } },
  });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "run", params: {} });
  const res = await harness.waitForResponse(2);
  // Method threw an error, so serve normalized it to internal error
  assert.equal(res.result.ok, false);
  assert.equal(res.result.code, "internal");
  assert.match(res.result.reason, /Unmatched HTTP fixture/i);
  assert.equal(fetchCalls, 0);
});

test("plugin:sdk-http-record ctx.http records interaction to http.json with [secret:<name>] redaction", async (t) => {
  // Start a local HTTP server for real fetch
  let requestCount = 0;
  const server = http.createServer((req, res) => {
    requestCount++;
    res.writeHead(200, {
      "content-type": "application/json",
      "x-auth": req.headers.authorization || "",
    });
    res.end(JSON.stringify({ receivedSecret: req.headers.authorization }));
  });

  await new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
  const port = addr.port;
  t.after(() => server.close());

  const recordDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "px-sdk-http-record-"),
  );
  t.after(() =>
    fs.rmSync(recordDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );

  const harness = createTestHarness({
    describe: { id: "integration-record", interface: "integration" },
    async makeCall(_params, ctx) {
      const r = await ctx.http(
        `http://127.0.0.1:${port}/test?token=topsecret123`,
        {
          headers: { authorization: "Bearer topsecret123" },
        },
      );
      return { ok: true, status: r.status };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: {
      secrets: { api_secret: "topsecret123" },
      test: { record_dir: recordDir },
    },
  });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "makeCall", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, true);
  assert.equal(requestCount, 1);

  // Check recorded http.json
  const recordedPath = path.join(recordDir, "http.json");
  assert.ok(fs.existsSync(recordedPath));
  const recorded = JSON.parse(fs.readFileSync(recordedPath, "utf8"));
  assert.equal(recorded.interactions.length, 1);

  const interaction = recorded.interactions[0];
  assert.ok(interaction.request.url.includes("[secret:api_secret]"));
  assert.ok(!interaction.request.url.includes("topsecret123"));

  // Check authorization header redaction in recorded fixture
  const authHeader = interaction.request.headers?.authorization;
  assert.ok(authHeader, "authorization header should be recorded");
  if (authHeader) {
    assert.ok(authHeader.includes("[secret:api_secret]"));
    assert.ok(!authHeader.includes("topsecret123"));
  }
});

test("kit:A4 ctx.exec in replay mode matches argv and consumes in order per match key", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "px-sdk-exec-replay-"));
  t.after(() =>
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );

  const execFixture = {
    calls: [
      {
        argv: ["git", "status"],
        exit: 0,
        stdout: "clean",
        stderr: "",
      },
      {
        argv: ["git", "diff"],
        exit: 1,
        stdout: "",
        stderr: "differences exist",
      },
      {
        argv: ["git", "status"],
        exit: 0,
        stdout: "modified file.js",
        stderr: "",
      },
    ],
  };

  fs.writeFileSync(
    path.join(tmpDir, "exec.json"),
    JSON.stringify(execFixture, null, 2),
    "utf8",
  );

  let captured = [];
  const harness = createTestHarness({
    describe: { id: "host-replay", interface: "host" },
    async run(_params, ctx) {
      const c1 = await ctx.exec(["git", "status"]);
      const c2 = await ctx.exec(["git", "diff"]);
      const c3 = await ctx.exec(["git", "status"]);
      captured = [c1, c2, c3];
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: { test: { replay_dir: tmpDir } },
  });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "run", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, true);

  assert.deepEqual(captured[0], { exit: 0, stdout: "clean", stderr: "" });
  assert.deepEqual(captured[1], {
    exit: 1,
    stdout: "",
    stderr: "differences exist",
  });
  assert.deepEqual(captured[2], {
    exit: 0,
    stdout: "modified file.js",
    stderr: "",
  });
});

test("plugin:sdk-exec-replay-unmatched ctx.exec throws unmatched fixture error without spawning process", async (t) => {
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "px-sdk-exec-unmatched-"),
  );
  t.after(() =>
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );

  fs.writeFileSync(
    path.join(tmpDir, "exec.json"),
    JSON.stringify({ calls: [] }),
    "utf8",
  );

  const markerPath = path.join(tmpDir, "spawned.marker");
  const harness = createTestHarness({
    describe: { id: "host-unmatched", interface: "host" },
    async run(_params, ctx) {
      await ctx.exec([
        process.execPath,
        "-e",
        `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'x')`,
      ]);
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: { test: { replay_dir: tmpDir } },
  });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "run", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, false);
  assert.equal(res.result.code, "internal");
  assert.match(res.result.reason, /Unmatched exec fixture/i);
  assert.equal(fs.existsSync(markerPath), false);
});

test("plugin:sdk-exec-record ctx.exec executes command, resolves exit, stdout, stderr, and records with [secret:<name>] redaction", async (t) => {
  const recordDir = fs.mkdtempSync(
    path.join(os.tmpdir(), "px-sdk-exec-record-"),
  );
  t.after(() =>
    fs.rmSync(recordDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }),
  );

  /** @type {{ exit: number, stdout: string, stderr: string } | null} */
  let execResult = null;
  const harness = createTestHarness({
    describe: { id: "host-record", interface: "host" },
    async run(_params, ctx) {
      execResult = await ctx.exec([
        process.execPath,
        "-e",
        "console.log('Secret value is: mySecretVal456'); process.exit(0);",
      ]);
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: {
      secrets: { my_secret: "mySecretVal456" },
      test: { record_dir: recordDir },
    },
  });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "run", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, true);

  assert.ok(execResult);
  assert.equal(execResult.exit, 0);
  assert.ok(execResult.stdout.includes("mySecretVal456"));

  // Check recorded exec.json
  const recordedPath = path.join(recordDir, "exec.json");
  assert.ok(fs.existsSync(recordedPath));
  const recorded = JSON.parse(fs.readFileSync(recordedPath, "utf8"));
  assert.equal(recorded.calls.length, 1);

  const call = recorded.calls[0];
  assert.equal(call.exit, 0);
  assert.ok(!call.stdout.includes("mySecretVal456"));
  assert.ok(call.stdout.includes("[secret:my_secret]"));
});

test("plugin:sdk-exec-killed-exit ctx.exec resolves a non-zero exit for a command killed by a signal", async (t) => {
  /** @type {{ exit: number, stdout: string, stderr: string } | null} */
  let execResult = null;
  const harness = createTestHarness({
    describe: { id: "host-killed", interface: "host" },
    async run(_params, ctx) {
      execResult = await ctx.exec([
        process.execPath,
        "-e",
        "process.kill(process.pid, 'SIGKILL');",
      ]);
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({ jsonrpc: "2.0", id: 1, method: "init", params: {} });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "run", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, true);
  assert.ok(execResult);
  assert.notEqual(execResult.exit, 0);
});

test("plugin:sdk-exec-stdin-eof ctx.exec closes stdin when no stdin option is given", async (t) => {
  /** @type {{ exit: number, stdout: string, stderr: string } | null} */
  let execResult = null;
  const harness = createTestHarness({
    describe: { id: "host-stdin", interface: "host" },
    async run(_params, ctx) {
      execResult = await ctx.exec([
        process.execPath,
        "-e",
        "setTimeout(() => process.exit(3), 5000); process.stdin.resume(); process.stdin.on('end', () => { console.log('eof'); process.exit(0); });",
      ]);
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({ jsonrpc: "2.0", id: 1, method: "init", params: {} });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "run", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, true);
  assert.ok(execResult);
  assert.equal(execResult.exit, 0);
  assert.ok(execResult.stdout.includes("eof"));
});
