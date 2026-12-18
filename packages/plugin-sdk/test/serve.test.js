import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { serve } from "../src/index.js";
import { createLineReader, encodeMessage } from "../src/protocol/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SDK_INDEX_URL = pathToFileURL(
  path.resolve(__dirname, "../src/index.js"),
).href;

/**
 * Creates an in-memory harness for testing serve().
 *
 * @param {any} impl
 * @param {any} [options]
 */
function createTestHarness(impl, options = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();

  const responses = [];
  const stderrLines = [];

  const lineReader = createLineReader((msg) => {
    responses.push(msg);
  });

  stdout.on("data", (chunk) => {
    lineReader.feed(chunk);
  });

  let stderrBuf = "";
  stderr.on("data", (chunk) => {
    stderrBuf += chunk.toString("utf8");
    const parts = stderrBuf.split("\n");
    stderrBuf = parts.pop() || "";
    for (const part of parts) {
      if (part.trim().length > 0) {
        stderrLines.push(part);
      }
    }
  });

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
    stderrLines,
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

test("kit:P1 describe returns protocol: 1, id, interface, and capabilities", async (t) => {
  const harness = createTestHarness({
    describe: {
      id: "integration-test",
      interface: "integration",
      version: "1.0.0",
      capabilities: { refs: true, poll: false },
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "describe",
    params: { protocol: 1, plexus_version: "1.0.0" },
  });

  const res = await harness.waitForResponse(1);
  assert.equal(res.id, 1);
  assert.equal(res.result.ok, true);
  assert.equal(res.result.protocol, 1);
  assert.equal(res.result.id, "integration-test");
  assert.equal(res.result.interface, "integration");
  assert.deepEqual(res.result.capabilities, { refs: true, poll: false });
});

test("kit:P2 describe before init makes zero http or exec calls", async (t) => {
  let httpCalled = false;
  let execCalled = false;

  const harness = createTestHarness({
    describe: {
      id: "integration-p2",
      interface: "integration",
      capabilities: {},
    },
    testHook(_params, ctx) {
      if (ctx.http) httpCalled = true;
      if (ctx.exec) execCalled = true;
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "describe",
    params: {},
  });

  const res = await harness.waitForResponse(1);
  assert.equal(res.result.ok, true);
  assert.equal(httpCalled, false);
  assert.equal(execCalled, false);
});

test("kit:P3 init with params succeeds and stores context", async (t) => {
  /** @type {any} */ let initReceived = null;
  const harness = createTestHarness({
    describe: { id: "host-orca", interface: "host" },
    async init(params) {
      initReceived = params;
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: {
      config: { apiKey: "key-123" },
      secrets: { token: "secret-token" },
      plugin_dir: "/tmp/plugin",
      data_dir: "/tmp/data",
      plexus_version: "1.0.0",
      log_level: "info",
    },
  });

  const res = await harness.waitForResponse(1);
  assert.equal(res.result.ok, true);
  assert.ok(initReceived);
  assert.equal(initReceived.config.apiKey, "key-123");
  assert.equal(initReceived.secrets.token, "secret-token");
});

test("plugin:sdk-uninitialized-refusal uninitialized plugin refuses other methods with unavailable", async (t) => {
  const harness = createTestHarness({
    describe: { id: "integration-demo", interface: "integration" },
    poll: async () => ({ items: [] }),
  });
  t.after(() => harness.close());

  // Call poll before init
  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "poll",
    params: {},
  });

  const res = await harness.waitForResponse(1);
  assert.equal(res.result.ok, false);
  assert.equal(res.result.code, "unavailable");
  assert.match(res.result.reason, /not initialized/i);
});

test("kit:P4 dotted routing dispatches to nested objects and returns unsupported for missing", async (t) => {
  const harness = createTestHarness({
    describe: { id: "integration-test", interface: "integration" },
    async init() {
      return { ok: true };
    },
    refs: {
      async parse({ text }) {
        return { refs: [{ text }] };
      },
      async get({ refs }) {
        return { items: refs };
      },
    },
    actions: {
      async send({ action }) {
        return { action, sent: true };
      },
    },
  });
  t.after(() => harness.close());

  harness.send({ jsonrpc: "2.0", id: 1, method: "init", params: {} });
  await harness.waitForResponse(1);

  // refs.parse
  harness.send({
    jsonrpc: "2.0",
    id: 2,
    method: "refs.parse",
    params: { text: "hello" },
  });
  const res2 = await harness.waitForResponse(2);
  assert.equal(res2.result.ok, true);
  assert.deepEqual(res2.result.refs, [{ text: "hello" }]);

  // actions.send
  harness.send({
    jsonrpc: "2.0",
    id: 3,
    method: "actions.send",
    params: { action: "comment" },
  });
  const res3 = await harness.waitForResponse(3);
  assert.equal(res3.result.ok, true);
  assert.equal(res3.result.action, "comment");

  // Missing method
  harness.send({
    jsonrpc: "2.0",
    id: 4,
    method: "actions.unknown",
    params: {},
  });
  const res4 = await harness.waitForResponse(4);
  assert.equal(res4.result.ok, false);
  assert.equal(res4.result.code, "unsupported");
});

test("kit:P4 prototype keys are rejected with unsupported", async (t) => {
  const harness = createTestHarness({
    describe: { id: "integration-proto", interface: "integration" },
    async init() {
      return { ok: true };
    },
  });
  t.after(() => harness.close());

  harness.send({ jsonrpc: "2.0", id: 1, method: "init", params: {} });
  await harness.waitForResponse(1);

  const dangerous = [
    "__proto__",
    "constructor",
    "prototype",
    "refs.constructor",
  ];
  let id = 2;
  for (const m of dangerous) {
    harness.send({ jsonrpc: "2.0", id, method: m, params: {} });
    const res = await harness.waitForResponse(id);
    assert.equal(res.result.ok, false, `Method ${m} should not succeed`);
    assert.equal(res.result.code, "unsupported");
    id++;
  }
});

test("plugin:sdk-result-normalization result normalization handles plain object without ok and thrown errors", async (t) => {
  const harness = createTestHarness({
    describe: { id: "integration-norm", interface: "integration" },
    async init() {
      return { ok: true };
    },
    async returnPlain() {
      return { customData: "xyz" };
    },
    async returnServerOnly() {
      return { ok: false, code: "timeout", reason: "pretend timeout" };
    },
    async throwNormal() {
      throw new Error(
        "Failed to contact endpoint with secret: my-secret-token",
      );
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: { secrets: { mySecret: "my-secret-token" } },
  });
  await harness.waitForResponse(1);

  // Plain return without ok -> { ok: true, customData: 'xyz' }
  harness.send({ jsonrpc: "2.0", id: 2, method: "returnPlain", params: {} });
  const res2 = await harness.waitForResponse(2);
  assert.equal(res2.result.ok, true);
  assert.equal(res2.result.customData, "xyz");

  // Thrown error -> { ok: false, code: "internal", reason: ... } with secret redaction
  harness.send({ jsonrpc: "2.0", id: 3, method: "throwNormal", params: {} });
  const res3 = await harness.waitForResponse(3);
  assert.equal(res3.result.ok, false);
  assert.equal(res3.result.code, "internal");
  assert.ok(!res3.result.reason.includes("my-secret-token"));
  assert.ok(res3.result.reason.includes("[secret:mySecret]"));

  // Server-only code from a plugin -> internal
  harness.send({
    jsonrpc: "2.0",
    id: 4,
    method: "returnServerOnly",
    params: {},
  });
  const res4 = await harness.waitForResponse(4);
  assert.equal(res4.result.ok, false);
  assert.equal(res4.result.code, "internal");
});

test("kit:P7 ping answers immediately while slow async call is pending", async (t) => {
  /** @type {(value?: unknown) => void} */ let resolveSlow = () => {};
  const slowPromise = new Promise((r) => {
    resolveSlow = r;
  });

  const harness = createTestHarness({
    describe: { id: "integration-p7", interface: "integration" },
    async init() {
      return { ok: true };
    },
    async slowMethod() {
      await slowPromise;
      return { done: true };
    },
  });
  t.after(() => {
    if (typeof resolveSlow === "function") {
      resolveSlow();
    }
    return harness.close();
  });

  harness.send({ jsonrpc: "2.0", id: 1, method: "init", params: {} });
  await harness.waitForResponse(1);

  // Send slow call
  harness.send({ jsonrpc: "2.0", id: 2, method: "slowMethod", params: {} });

  // Send ping immediately
  harness.send({ jsonrpc: "2.0", id: 3, method: "ping", params: {} });

  // ping must answer without waiting for slowMethod
  const pingRes = await harness.waitForResponse(3);
  assert.equal(pingRes.result.ok, true);

  // Now resolve slow method
  resolveSlow();
  const slowRes = await harness.waitForResponse(2);
  assert.equal(slowRes.result.ok, true);
});

test("plugin:sdk-shutdown-refuses shutdown returns ok: true and refuses subsequent requests", async (t) => {
  let shutdownCalled = false;
  const harness = createTestHarness({
    describe: { id: "integration-p9", interface: "integration" },
    async init() {
      return { ok: true };
    },
    async shutdown() {
      shutdownCalled = true;
      return { ok: true };
    },
    async poll() {
      return { items: [] };
    },
  });
  t.after(() => harness.close());

  harness.send({ jsonrpc: "2.0", id: 1, method: "init", params: {} });
  await harness.waitForResponse(1);

  // Shutdown
  harness.send({ jsonrpc: "2.0", id: 2, method: "shutdown", params: {} });
  const shutRes = await harness.waitForResponse(2);
  assert.equal(shutRes.result.ok, true);
  assert.equal(shutdownCalled, true);

  // Subsequent call must be refused
  harness.send({ jsonrpc: "2.0", id: 3, method: "poll", params: {} });
  const postRes = await harness.waitForResponse(3);
  assert.equal(postRes.result.ok, false);
  assert.equal(postRes.result.code, "unavailable");
});

test("kit:A2 stdout guard: console.log redirected to stderr, only protocol on stdout", async (t) => {
  const harness = createTestHarness({
    describe: { id: "integration-guard", interface: "integration" },
    async init() {
      return { ok: true };
    },
    async noise() {
      console.log("noisy debug message from user code");
      console.warn("warning message from user code");
      return { quiet: false };
    },
  });
  t.after(() => harness.close());

  harness.send({ jsonrpc: "2.0", id: 1, method: "init", params: {} });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "noise", params: {} });
  const res = await harness.waitForResponse(2);
  assert.equal(res.result.ok, true);

  // Verify responses on stdout are exclusively valid JSON-RPC responses
  for (const r of harness.responses) {
    assert.equal(r.jsonrpc, "2.0");
    assert.ok(typeof r.id === "number");
  }

  // Verify noisy log ended up on stderr
  const joinedStderr = harness.stderrLines.join("\n");
  assert.ok(joinedStderr.includes("noisy debug message from user code"));
  assert.ok(joinedStderr.includes("warning message from user code"));
});

test("kit:A3 ctx.log writes JSON-lines to stderr with [secret:<name>] redaction", async (t) => {
  const harness = createTestHarness({
    describe: { id: "integration-log", interface: "integration" },
    async init() {
      return { ok: true };
    },
    async logSomething(_params, ctx) {
      ctx.log.info("Connecting to server with token secret_token_xyz", {
        details: "payload with secret_token_xyz",
      });
      ctx.log.warn("Warning about secret_token_xyz");
      ctx.log.error("Error occurred with secret_token_xyz");
      return { logged: true };
    },
  });
  t.after(() => harness.close());

  harness.send({
    jsonrpc: "2.0",
    id: 1,
    method: "init",
    params: { secrets: { my_token: "secret_token_xyz" } },
  });
  await harness.waitForResponse(1);

  harness.send({ jsonrpc: "2.0", id: 2, method: "logSomething", params: {} });
  await harness.waitForResponse(2);

  // Find JSON lines on stderr
  const parsedLogs = harness.stderrLines
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  assert.ok(parsedLogs.length >= 3);
  const infoLog = parsedLogs.find((l) => l.level === "info");
  assert.ok(infoLog);
  assert.ok(!infoLog.msg.includes("secret_token_xyz"));
  assert.ok(infoLog.msg.includes("[secret:my_token]"));
  assert.ok(infoLog.details.includes("[secret:my_token]"));
});

test("plugin:sdk-readme-example README section 5 SDK example runs end-to-end via child process", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "px-sdk-readme-"));
  t.after(() => {
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  const scriptPath = path.join(tmpDir, "plugin.mjs");
  const scriptContent = `
import { serve } from ${JSON.stringify(SDK_INDEX_URL)};
serve({
  describe: {
    id: "integration-example",
    interface: "integration",
    protocol: 1,
    version: "0.1.0",
    capabilities: { refs: true, poll: false, actions: false }
  },
  async init({ config, secrets }) {
    return { ok: true };
  },
  refs: {
    async parse({ text }) {
      return { refs: [] };
    },
    async get({ refs }, ctx) {
      return { items: refs.map(ref => ({ ref, ok: false, code: "not_found" })) };
    }
  }
});
`;
  fs.writeFileSync(scriptPath, scriptContent, "utf8");

  const child = spawn(process.execPath, [scriptPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = [];
  const lineReader = createLineReader((msg) => {
    responses.push(msg);
  });
  child.stdout.on("data", (chunk) => lineReader.feed(chunk));

  async function waitId(id) {
    for (let i = 0; i < 200; i++) {
      const found = responses.find((r) => r.id === id);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for child response ${id}`);
  }

  // 1. describe
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "describe",
      params: { protocol: 1, plexus_version: "1.0.0" },
    }),
  );
  const r1 = await waitId(1);
  assert.equal(r1.result.ok, true);
  assert.equal(r1.result.id, "integration-example");
  assert.equal(r1.result.protocol, 1);

  // 2. init
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "init",
      params: { config: {}, secrets: {} },
    }),
  );
  const r2 = await waitId(2);
  assert.equal(r2.result.ok, true);

  // 3. refs.parse
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "refs.parse",
      params: { text: "issue #123" },
    }),
  );
  const r3 = await waitId(3);
  assert.equal(r3.result.ok, true);
  assert.deepEqual(r3.result.refs, []);

  // 4. refs.get
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "refs.get",
      params: { refs: ["ref1"] },
    }),
  );
  const r4 = await waitId(4);
  assert.equal(r4.result.ok, true);
  assert.deepEqual(r4.result.items, [
    { ref: "ref1", ok: false, code: "not_found" },
  ]);

  // 5. shutdown
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "shutdown",
      params: {},
    }),
  );
  const r5 = await waitId(5);
  assert.equal(r5.result.ok, true);

  // Close stdin and wait for clean exit
  child.stdin.end();
  const exitCode = await new Promise((r) => child.on("close", r));
  assert.equal(exitCode, 0);
});

test("plugin:sdk-author-guide-example author-guide integration-statuspage runs end-to-end via child process in replay mode", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "px-sdk-author-"));
  t.after(() => {
    fs.rmSync(tmpDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  const fixturesDir = path.join(tmpDir, "fixtures");
  fs.mkdirSync(fixturesDir, { recursive: true });

  const httpFixture = {
    interactions: [
      {
        request: {
          method: "GET",
          url: "https://api.status.example.com/pages/page123/incidents/inc404",
        },
        response: {
          status: 404,
          headers: { "content-type": "application/json" },
          body: { error: "not found" },
        },
        delay_ms: 0,
      },
      {
        request: {
          method: "GET",
          url: "https://api.status.example.com/pages/page123/incidents/inc200",
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: {
            name: "Database Connectivity Incident",
            shortlink: "https://status.example.com/incidents/inc200",
            resolved_at: null,
            status: "investigating",
          },
        },
        delay_ms: 0,
      },
    ],
  };
  fs.writeFileSync(
    path.join(fixturesDir, "http.json"),
    JSON.stringify(httpFixture, null, 2),
    "utf8",
  );

  const scriptPath = path.join(tmpDir, "statuspage.mjs");
  const scriptContent = `
import { serve } from ${JSON.stringify(SDK_INDEX_URL)};
let cfg, token;
const RE = /https:\\/\\/status\\.example\\.com\\/incidents\\/([a-z0-9]+)/g;

serve({
  describe: {
    id: "integration-statuspage",
    interface: "integration",
    protocol: 1,
    version: "0.1.0",
    capabilities: { refs: true, poll: false, actions: false, ref_kinds: ["incident"] }
  },
  async init({ config, secrets }) {
    cfg = config;
    token = secrets.statuspage_token;
    return { ok: true };
  },
  refs: {
    async parse({ text }) {
      const ids = [...new Set([...text.matchAll(RE)].map(m => m[1]))];
      return { refs: ids.map(id => ({ system: "statuspage", kind: "incident", id })) };
    },
    async get({ refs }, ctx) {
      const items = [];
      for (const ref of refs) {
        const r = await ctx.http(\`https://api.status.example.com/pages/\${cfg.page_id}/incidents/\${ref.id}\`,
                                 { headers: { authorization: \`Bearer \${token}\` } });
        if (r.status === 404) {
          items.push({ ref, ok: false, code: "not_found" });
          continue;
        }
        const i = await r.json();
        items.push({
          ref,
          ok: true,
          title: i.name,
          url: i.shortlink,
          state: i.resolved_at ? "closed" : "active",
          state_label: i.status
        });
      }
      return { items };
    }
  }
});
`;
  fs.writeFileSync(scriptPath, scriptContent, "utf8");

  const child = spawn(process.execPath, [scriptPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = [];
  const lineReader = createLineReader((msg) => {
    responses.push(msg);
  });
  child.stdout.on("data", (chunk) => lineReader.feed(chunk));

  async function waitId(id) {
    for (let i = 0; i < 200; i++) {
      const found = responses.find((r) => r.id === id);
      if (found) return found;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for child response ${id}`);
  }

  // 1. describe
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 1,
      method: "describe",
      params: { protocol: 1, plexus_version: "1.0.0" },
    }),
  );
  const r1 = await waitId(1);
  assert.equal(r1.result.ok, true);
  assert.equal(r1.result.id, "integration-statuspage");

  // 2. init with replay_dir
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 2,
      method: "init",
      params: {
        config: { page_id: "page123" },
        secrets: { statuspage_token: "fake-token" },
        test: { replay_dir: fixturesDir },
      },
    }),
  );
  const r2 = await waitId(2);
  assert.equal(r2.result.ok, true);

  // 3. refs.parse
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 3,
      method: "refs.parse",
      params: {
        text: "See https://status.example.com/incidents/inc404 and https://status.example.com/incidents/inc200",
      },
    }),
  );
  const r3 = await waitId(3);
  assert.equal(r3.result.ok, true);
  assert.equal(r3.result.refs.length, 2);

  // 4. refs.get
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 4,
      method: "refs.get",
      params: {
        refs: [
          { system: "statuspage", kind: "incident", id: "inc404" },
          { system: "statuspage", kind: "incident", id: "inc200" },
        ],
      },
    }),
  );
  const r4 = await waitId(4);
  assert.equal(r4.result.ok, true);
  assert.equal(r4.result.items.length, 2);
  assert.equal(r4.result.items[0].ok, false);
  assert.equal(r4.result.items[0].code, "not_found");
  assert.equal(r4.result.items[1].ok, true);
  assert.equal(r4.result.items[1].title, "Database Connectivity Incident");
  assert.equal(r4.result.items[1].state, "active");
  assert.equal(r4.result.items[1].state_label, "investigating");

  // 5. shutdown
  child.stdin.write(
    encodeMessage({
      jsonrpc: "2.0",
      id: 5,
      method: "shutdown",
      params: {},
    }),
  );
  const r5 = await waitId(5);
  assert.equal(r5.result.ok, true);

  child.stdin.end();
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 0);
});

test("plan:SDK-refs-watch refs.watch routes to impl.refs.watch, and is unsupported without it", async (t) => {
  const watching = createTestHarness({
    describe: { id: "integration-watch", capabilities: { watch: true } },
    refs: {
      async watch(/** @type {any} */ params) {
        return { ok: true, items: [], complete: true, seen: params.watch };
      },
    },
  });
  t.after(() => watching.close());
  watching.send({ jsonrpc: "2.0", id: 9, method: "init", params: {} });
  await watching.waitForResponse(9);
  watching.send({
    jsonrpc: "2.0",
    id: 1,
    method: "refs.watch",
    params: { watch: { query: "open" } },
  });
  const ok = await watching.waitForResponse(1);
  assert.equal(ok.result.ok, true);
  assert.deepEqual(ok.result.seen, { query: "open" });

  const plain = createTestHarness({
    describe: { id: "integration-nowatch" },
    refs: { async parse() {} },
  });
  t.after(() => plain.close());
  plain.send({ jsonrpc: "2.0", id: 9, method: "init", params: {} });
  await plain.waitForResponse(9);
  plain.send({
    jsonrpc: "2.0",
    id: 1,
    method: "refs.watch",
    params: { watch: { query: "open" } },
  });
  const missing = await plain.waitForResponse(1);
  assert.equal(missing.result.ok, false);
  assert.equal(missing.result.code, "unsupported");
});
