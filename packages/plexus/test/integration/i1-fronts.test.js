// Checkpoint I1 (spec/plan/execution.md section 3): one command through the
// CLI, the MCP server and HTTP gives equal results. The real server runs on a
// temporary data folder at 127.0.0.1 port 0 with the test credential source.
// Test-only; written by the I1 integrator for a later item to adopt.

import assert from "node:assert/strict";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createTestCredentialSource } from "../../src/core/registry/index.js";
import { runCli } from "../../src/front/cli/index.js";
import { runMcp, toolName } from "../../src/front/mcp/index.js";
import { openServerHarness, TEST_TIMEOUT_MS } from "../core/server/harness.js";

const AGENT = "pxa_i1-integration-agent-token";

/**
 * @param {string[]} argv
 * @param {Record<string, string>} env
 * @param {string} home
 */
async function viaCli(argv, env, home) {
  let out = "";
  let err = "";
  const code = await runCli([...argv, "--json"], {
    env,
    cwd: home,
    homedir: home,
    platform: process.platform,
    ancestorPids: async () => [],
    readStdin: async () => "",
    stdout: { write: (s) => (out += s) },
    stderr: { write: (s) => (err += s) },
  });
  assert.equal(code, 0, `CLI exit ${code}: ${err}${out}`);
  return JSON.parse(out);
}

/**
 * Starts `runMcp` on in-memory streams and calls one tool.
 * @param {string} name
 * @param {Record<string, unknown>} args
 * @param {Record<string, string>} env
 * @param {string} home
 */
async function viaMcp(name, args, env, home) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  stdout.setEncoding("utf8");
  let buffer = "";
  /** @type {Map<number, (msg: any) => void>} */
  const waiting = new Map();
  stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const msg = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      waiting.get(msg.id)?.(msg);
    }
  });
  const exited = runMcp({
    env,
    platform: process.platform,
    home,
    cwd: home,
    ancestors: [],
    version: "1.0.0",
    stdin,
    stdout,
    stderr,
  });
  let id = 0;
  /** @param {string} method @param {unknown} params @returns {Promise<any>} */
  const request = (method, params) =>
    new Promise((resolve) => {
      id += 1;
      waiting.set(id, resolve);
      stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });
  try {
    await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "i1", version: "0" },
    });
    const msg = await request("tools/call", {
      name: toolName(name),
      arguments: args,
    });
    assert.equal(msg.result.isError, false, JSON.stringify(msg));
    return JSON.parse(msg.result.content[0].text);
  } finally {
    stdin.end();
    await exited;
  }
}

/**
 * @param {number} port
 * @param {string} name
 */
async function viaHttp(port, name) {
  const res = await fetch(`http://127.0.0.1:${port}/api/q/${name}`, {
    headers: { Authorization: `Bearer ${AGENT}`, "X-Plexus-Client": "other" },
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  return body;
}

/** @type {[string, string[]][]} */
const COMMANDS = [
  ["registry.list", ["registry", "list"]],
  ["plugin.list", ["plugin", "list"]],
  ["job.list", ["job", "list"]],
  ["inbox.list", ["inbox", "list"]],
];

for (const [command, argv] of COMMANDS) {
  test(
    `integration:I1-fronts ${command} gives equal results through CLI, MCP and HTTP`,
    {
      timeout: TEST_TIMEOUT_MS,
    },
    async (t) => {
      const h = await openServerHarness(t);
      const server = await h.start({
        credentials: createTestCredentialSource({
          tokens: new Map([[AGENT, { credential: "agent" }]]),
        }),
      });
      const home = path.join(h.rootDir, "home");
      const env = {
        PLEXUS_DATA: h.dataDir,
        PLEXUS_TOKEN: AGENT,
        XDG_CACHE_HOME: path.join(h.rootDir, "cache"),
        LOCALAPPDATA: path.join(h.rootDir, "cache"),
      };

      const http = await viaHttp(server.port, command);
      const cli = await viaCli(argv, env, home);
      const mcp = await viaMcp(command, {}, env, home);

      assert.equal(cli.ok, true);
      assert.deepEqual(cli.result, http.result);
      assert.deepEqual(mcp, http.result);
      if (command === "registry.list") {
        assert.ok(http.result.commands.length > 0);
      }
      if (command === "job.list") {
        assert.deepEqual(
          http.result.items.map((/** @type {any} */ j) => j.id),
          ["node22"],
        );
      }
    },
  );
}
