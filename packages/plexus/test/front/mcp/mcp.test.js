// The MCP front end (spec/api/mcp.md): JSON-RPC over stdio, tools built from
// the bundled registry and filtered by credential, tool calls sent as HTTP
// requests to a fake Plexus server on 127.0.0.1 port 0.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";
import {
  loadRegistry,
  registryList,
} from "../../../src/core/registry/index.js";
import { roleRefusal } from "../../../src/core/roles/index.js";
import { runCli } from "../../../src/front/cli/index.js";
import { buildTools, runMcp, toolName } from "../../../src/front/mcp/index.js";
import { createTempFolders, startTestServer } from "../../helpers/index.js";

const LOADED = loadRegistry();
const VERSION = "1.0.0";
const AGENT = "pxa_agentfiletoken";
const ENV_AGENT = "pxa_envtoken";
const REVIEWER = "pxr_reviewertoken";
const USER = "pxu_usertoken";
const NOT_RUNNING = "Plexus server is not running. Start it with: plexus start";

/**
 * Starts `runMcp` on in-memory streams.
 * @param {any} t
 * @param {{ env?: Record<string, string>, folders?: any, ancestors?: number[] | null, platform?: string, execFile?: any }} [opts]
 */
async function startMcp(t, opts = {}) {
  const folders = opts.folders ?? (await createTempFolders(t));
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let out = "";
  let err = "";
  /** @type {Map<unknown, (msg: any) => void>} */
  const waiting = new Map();
  /** @type {any[]} */
  const unmatched = [];
  stdout.setEncoding("utf8");
  stderr.setEncoding("utf8");
  stdout.on("data", (chunk) => {
    out += chunk;
    let nl = out.indexOf("\n");
    while (nl >= 0) {
      const line = out.slice(0, nl);
      out = out.slice(nl + 1);
      const msg = JSON.parse(line);
      const resolve = waiting.get(msg.id);
      if (resolve) {
        waiting.delete(msg.id);
        resolve(msg);
      } else unmatched.push(msg);
      nl = out.indexOf("\n");
    }
  });
  stderr.on("data", (chunk) => {
    err += chunk;
  });
  const exited = runMcp({
    env: {
      PLEXUS_DATA: folders.dataDir,
      XDG_CACHE_HOME: path.join(folders.rootDir, "cache"),
      ...opts.env,
    },
    platform: opts.platform ?? "linux",
    home: folders.rootDir,
    ancestors:
      opts.ancestors === null ? undefined : (opts.ancestors ?? [48210]),
    execFile: opts.execFile,
    version: VERSION,
    stdin,
    stdout,
    stderr,
  });
  t.after(() => stdin.end());
  let nextId = 1;
  return {
    folders,
    exited,
    stdin,
    unmatched,
    stderrText: () => err,
    /** @param {string} line */
    sendRaw(line) {
      stdin.write(`${line}\n`);
    },
    /**
     * @param {string} method
     * @param {unknown} [params]
     * @returns {Promise<any>}
     */
    request(method, params) {
      const id = nextId++;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
        );
      });
    },
    /**
     * @param {string} name
     * @param {unknown} args
     * @returns {Promise<any>}
     */
    async call(name, args) {
      const msg = await this.request("tools/call", { name, arguments: args });
      return msg.result;
    },
  };
}

/**
 * A fake Plexus server. `answers` maps a command name to its result, or to
 * `{status, error}` for a command error.
 * @param {any} t
 * @param {string} dataDir
 * @param {{ api?: number, answers?: Record<string, any> }} [opts]
 */
async function startFakeServer(t, dataDir, opts = {}) {
  /** @type {{ method: string, url: string, headers: any, body: any }[]} */
  const requests = [];
  const answers = opts.answers ?? {};
  const pid = 48211;
  const srv = await startTestServer((req, res) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      text += c;
    });
    req.on("end", () => {
      const url = String(req.url);
      res.setHeader("Content-Type", "application/json");
      if (url === "/health") {
        res.end(
          JSON.stringify({
            ok: true,
            status: "ok",
            version: VERSION,
            api: opts.api ?? 1,
            pid,
            started: "2027-03-03T08:59:58+00:00",
            rev: 813,
          }),
        );
        return;
      }
      requests.push({
        method: String(req.method),
        url,
        headers: req.headers,
        body: text ? JSON.parse(text) : undefined,
      });
      const name = url.replace(/^\/api\/(q|cmd)\//, "");
      const answer = answers[name] ?? {};
      if (answer?.error) {
        res.statusCode = answer.status ?? 409;
        res.end(JSON.stringify({ ok: false, error: answer.error }));
      } else {
        res.end(JSON.stringify({ ok: true, result: answer, rev: 814 }));
      }
    });
  }, t);
  await fs.mkdir(path.join(dataDir, ".plexus"), { recursive: true });
  await fs.writeFile(
    path.join(dataDir, ".plexus", "server.json"),
    JSON.stringify({
      pid,
      port: srv.port,
      version: VERSION,
      api: 1,
      format_version: 1,
      started: "2027-03-03T08:59:58+00:00",
    }),
  );
  return { ...srv, requests };
}

/** @param {any} result */
function payload(result) {
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, "text");
  return JSON.parse(result.content[0].text);
}

/** @param {any} mcp @returns {Promise<string[]>} */
async function toolNames(mcp) {
  const msg = await mcp.request("tools/list", {});
  return msg.result.tools.map((/** @type {any} */ x) => x.name);
}

describe("MCP tools by credential", () => {
  test("api:X10 an agent token lists agent tools only", async (t) => {
    const mcp = await startMcp(t, { env: { PLEXUS_TOKEN: ENV_AGENT } });
    const names = await toolNames(mcp);
    for (const n of [
      "plexus_job_move",
      "plexus_config_propose",
      "plexus_outbox_approveFromChat",
    ]) {
      assert.ok(names.includes(n), n);
    }
    for (const n of [
      "plexus_policy_set",
      "plexus_outbox_approve",
      "plexus_config_applyProposal",
    ]) {
      assert.ok(!names.includes(n), n);
    }
  });

  test("api:X10 a reviewer token lists reviewer tools only", async (t) => {
    const mcp = await startMcp(t, { env: { PLEXUS_TOKEN: REVIEWER } });
    const names = await toolNames(mcp);
    assert.ok(names.includes("plexus_outbox_approve"));
    assert.ok(!names.includes("plexus_outbox_draft"));
  });

  test("api:X10 a user token exits 6", async (t) => {
    const mcp = await startMcp(t, { env: { PLEXUS_TOKEN: USER } });
    assert.equal(await mcp.exited, 6);
    assert.equal(
      mcp.stderrText(),
      "the user credential must not be given to an MCP server\n",
    );
  });

  for (const [kind, token] of [
    ["agent", ENV_AGENT],
    ["reviewer", REVIEWER],
  ]) {
    test(`plan:RG-3-1 tools/list for ${kind} equals registry.list`, async (t) => {
      const mcp = await startMcp(t, { env: { PLEXUS_TOKEN: token } });
      const names = await toolNames(mcp);
      const listed = /** @type {any} */ (
        registryList(LOADED, VERSION)(
          {},
          /** @type {any} */ ({ caller: { credential: kind } }),
        )
      );
      assert.deepEqual(
        [...names].sort(),
        listed.commands.map((/** @type {any} */ c) => toolName(c.name)).sort(),
      );
    });
  }
});

describe("MCP tools by session role", () => {
  /**
   * @param {any} t
   * @param {any} whoami The `auth.whoami` answer.
   */
  async function listFor(t, whoami) {
    const folders = await createTempFolders(t);
    await startFakeServer(t, folders.dataDir, {
      answers: { "auth.whoami": whoami },
    });
    const mcp = await startMcp(t, {
      folders,
      env: { PLEXUS_TOKEN: ENV_AGENT },
    });
    return new Set(await toolNames(mcp));
  }
  const session = (/** @type {string} */ role) => ({
    credential: "agent",
    session: { id: "01S", role },
  });

  test("behaviour:MCP-role-01 a worker lists no orchestrator-only tool", async (t) => {
    const names = await listFor(t, session("worker"));
    assert.ok(names.has("plexus_job_log"));
    assert.ok(names.has("plexus_run_report"));
    for (const n of [
      "plexus_inbox_accept",
      "plexus_state_set",
      "plexus_session_takeover",
      "plexus_inbox_add",
      "plexus_cursor_set",
    ]) {
      assert.ok(!names.has(n), n);
    }
  });

  test("behaviour:MCP-role-02 an orchestrator lists the orchestrating tools", async (t) => {
    const names = await listFor(t, session("orchestrator"));
    for (const n of [
      "plexus_inbox_accept",
      "plexus_state_set",
      "plexus_session_takeover",
    ]) {
      assert.ok(names.has(n), n);
    }
    const job = await listFor(t, session("job_orchestrator"));
    assert.ok(job.has("plexus_inbox_accept"));
    assert.ok(!job.has("plexus_state_set"));
  });

  test("behaviour:MCP-role-03 a poll session lists reads and its own commands", async (t) => {
    const names = await listFor(t, session("poll"));
    for (const n of [
      "plexus_inbox_add",
      "plexus_cursor_set",
      "plexus_session_done",
    ]) {
      assert.ok(names.has(n), n);
    }
    assert.ok(names.has("plexus_job_show"));
    assert.ok(!names.has("plexus_job_log"));
    assert.ok(!names.has("plexus_outbox_draft"));
  });

  test("behaviour:MCP-role-04 a credential with no session lists the credential kind's tools", async (t) => {
    const names = await listFor(t, { credential: "agent", session: null });
    assert.ok(names.has("plexus_session_register"));
    assert.ok(names.has("plexus_role_show"));
    assert.ok(names.has("plexus_host_status"));
    assert.ok(names.has("plexus_session_start"));
    assert.ok(names.has("plexus_job_setSection"));
    assert.ok(names.has("plexus_state_set"));
  });

  test("behaviour:MCP-role-05 when the role is unknown the list is the credential kind's", async (t) => {
    const mcp = await startMcp(t, { env: { PLEXUS_TOKEN: ENV_AGENT } });
    const names = await toolNames(mcp);
    assert.ok(names.includes("plexus_state_set"));
    assert.ok(names.includes("plexus_job_log"));
  });

  test("behaviour:MCP-role-06 registering sends tools/list_changed", async (t) => {
    const folders = await createTempFolders(t);
    await startFakeServer(t, folders.dataDir, {
      answers: {
        "host.status": { capabilities: { whoami_env: [] } },
        "session.register": {
          session: { host: "orca", host_ref: { id: "ctx_1" } },
          pid: null,
          token: "pxa_registered",
        },
      },
    });
    const mcp = await startMcp(t, { folders, env: {} });
    await mcp.call("plexus_session_register", { role: "worker" });
    assert.ok(
      mcp.unmatched.some(
        (m) => m.method === "notifications/tools/list_changed",
      ),
    );
  });

  test("behaviour:MCP-role-07 a listed tool is never refused by role at call time", () => {
    for (const role of ["worker", "job_orchestrator", "orchestrator", "poll"]) {
      for (const tool of buildTools(LOADED.registry, "agent", role)) {
        const entry = LOADED.registry.commands.find(
          (c) => toolName(c.name) === tool.name,
        );
        assert.equal(roleRefusal(/** @type {any} */ (entry).name, role), null);
      }
    }
  });
});

describe("MCP protocol", () => {
  test("plan:RG-3-2 initialize, ping, notifications and bad requests", async (t) => {
    const mcp = await startMcp(t, { env: { PLEXUS_TOKEN: ENV_AGENT } });
    const init = await mcp.request("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    assert.deepEqual(init.result, {
      protocolVersion: "2025-11-25",
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: "plexus", version: VERSION },
    });
    mcp.sendRaw(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    );
    assert.deepEqual((await mcp.request("ping")).result, {});
    assert.equal((await mcp.request("server/discover")).error.code, -32601);
    mcp.sendRaw("{not json");
    const unknownTool = await mcp.request("tools/call", {
      name: "plexus_nope",
      arguments: {},
    });
    assert.equal(unknownTool.error.code, -32602);
    const notForAgent = await mcp.request("tools/call", {
      name: "plexus_policy_set",
      arguments: {},
    });
    assert.equal(notForAgent.error.code, -32602);
    assert.deepEqual(
      mcp.unmatched.map((m) => m.error?.code),
      [-32700],
      "only the parse error has no matching id; the notification has no reply",
    );
  });

  test("plan:RG-3-3 tool shape follows T3 to T7", () => {
    const tools = buildTools(LOADED.registry, "agent");
    const log = tools.find((x) => x.name === "plexus_job_log");
    assert.deepEqual(log, {
      name: "plexus_job_log",
      description:
        "Append an entry to the job's Log. The server adds the time.\nEffect: local.\nThe entry is an event of type job.log; the Log section shows the last 10, and older ones move to history.md.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id", "text"],
        properties: {
          // mcp.md's example shows an older JobId pattern; registry.json wins.
          id: {
            .../** @type {any} */ (LOADED.registry.$defs.JobId),
            description: "Job slug.",
          },
          text: { type: "string", minLength: 1, maxLength: 500 },
        },
      },
      annotations: {
        readOnlyHint: false,
        idempotentHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
    });
    for (const tool of [...tools, ...buildTools(LOADED.registry, "reviewer")]) {
      assert.match(tool.name, /^[a-zA-Z0-9_]+$/);
      assert.ok(tool.name.length < 64, tool.name);
      assert.ok(
        !JSON.stringify(tool.inputSchema).includes('"$ref"'),
        tool.name,
      );
      assert.equal(tool.annotations.destructiveHint, false);
    }
    const byName = new Map(tools.map((x) => [x.name, x]));
    assert.equal(byName.get("plexus_job_show")?.annotations.readOnlyHint, true);
    assert.equal(
      byName.get("plexus_outbox_submit")?.annotations.openWorldHint,
      true,
    );
    assert.equal(
      byName.get("plexus_outbox_approveFromChat")?.annotations.openWorldHint,
      true,
    );
  });
});

describe("MCP tool calls", () => {
  test("api:X11 a tool call while the server is down is unavailable", async (t) => {
    const mcp = await startMcp(t, { env: { PLEXUS_TOKEN: ENV_AGENT } });
    const result = await mcp.call("plexus_job_show", { id: "node22" });
    assert.equal(result.isError, true);
    const err = payload(result);
    assert.equal(err.code, "unavailable");
    assert.equal(err.message, NOT_RUNNING);
  });

  test("api:X11 a stale server.json is unavailable", async (t) => {
    const folders = await createTempFolders(t);
    const srv = await startFakeServer(t, folders.dataDir);
    await srv.close();
    const mcp = await startMcp(t, {
      folders,
      env: { PLEXUS_TOKEN: ENV_AGENT },
    });
    const result = await mcp.call("plexus_job_show", { id: "node22" });
    assert.equal(result.isError, true);
    assert.equal(payload(result).code, "unavailable");
  });

  test("api:X12 a server with another api is unavailable on every call", async (t) => {
    const folders = await createTempFolders(t);
    const srv = await startFakeServer(t, folders.dataDir, { api: 2 });
    const mcp = await startMcp(t, {
      folders,
      env: { PLEXUS_TOKEN: ENV_AGENT },
    });
    for (const [name, args] of /** @type {[string, any][]} */ ([
      ["plexus_job_show", { id: "node22" }],
      ["plexus_job_log", { id: "node22", text: "x" }],
    ])) {
      const result = await mcp.call(name, args);
      assert.equal(result.isError, true);
      assert.deepEqual(payload(result), {
        code: "unavailable",
        message:
          "Plexus server API 2 differs from client API 1; restart the server (plexus restart)",
      });
    }
    assert.equal(srv.requests.length, 0);
  });

  test("plan:RG-3-4 success maps to the command route with the credential", async (t) => {
    const folders = await createTempFolders(t);
    const event = { id: "01JQ9E", rev: 815, type: "job.log" };
    const job = { id: "node22", title: "Upgrade" };
    const srv = await startFakeServer(t, folders.dataDir, {
      answers: { "job.log": event, "job.show": job },
    });
    const mcp = await startMcp(t, {
      folders,
      env: { PLEXUS_TOKEN: ENV_AGENT },
    });
    const logged = await mcp.call("plexus_job_log", {
      id: "node22",
      text: "Opened PR 413",
    });
    assert.equal(logged.isError, false);
    assert.equal(logged.structuredContent, undefined);
    assert.deepEqual(payload(logged), event);
    const shown = await mcp.call("plexus_job_show", { id: "node22" });
    assert.deepEqual(payload(shown), job);
    assert.deepEqual(
      srv.requests.map((r) => [r.method, r.url, r.body]),
      [
        ["POST", "/api/cmd/job.log", { id: "node22", text: "Opened PR 413" }],
        ["POST", "/api/q/job.show", { id: "node22" }],
      ],
    );
    for (const r of srv.requests) {
      assert.equal(r.headers.authorization, `Bearer ${ENV_AGENT}`);
      assert.equal(r.headers["x-plexus-client"], "mcp");
    }
  });

  test("plan:RG-3-5 a command error is the error object with isError", async (t) => {
    const folders = await createTempFolders(t);
    const error = {
      code: "not_found",
      message: "No job nope",
      details: {},
      command: "job.show",
      request_id: "01JQ9D2B7C8E0F1G2H3J4K5M6N",
    };
    await startFakeServer(t, folders.dataDir, {
      answers: { "job.show": { status: 404, error } },
    });
    const mcp = await startMcp(t, {
      folders,
      env: { PLEXUS_TOKEN: ENV_AGENT },
    });
    const result = await mcp.call("plexus_job_show", { id: "nope" });
    assert.equal(result.isError, true);
    assert.deepEqual(payload(result), error);
  });

  test("plan:RG-3-6 arguments that fail the schema are usage with no request", async (t) => {
    const folders = await createTempFolders(t);
    const srv = await startFakeServer(t, folders.dataDir);
    const mcp = await startMcp(t, {
      folders,
      env: { PLEXUS_TOKEN: ENV_AGENT },
    });
    const result = await mcp.call("plexus_job_log", { id: "node22" });
    assert.equal(result.isError, true);
    const err = payload(result);
    assert.equal(err.code, "usage");
    assert.deepEqual(err.details.errors, [
      { path: "/text", message: "must have required property 'text'" },
    ]);
    assert.equal(srv.requests.length, 0);
  });
});

describe("MCP credential", () => {
  test("plan:RG-3-7 without PLEXUS_TOKEN the agent file token is used", async (t) => {
    const folders = await createTempFolders(t);
    const srv = await startFakeServer(t, folders.dataDir);
    await fs.writeFile(
      path.join(folders.dataDir, ".plexus", "agent.token"),
      `${AGENT}\n`,
    );
    const mcp = await startMcp(t, { folders });
    const names = await toolNames(mcp);
    assert.ok(names.includes("plexus_job_move"));
    const result = await mcp.call("plexus_board_show", {});
    assert.equal(result.isError, false);
    assert.equal(srv.requests[0].headers.authorization, `Bearer ${AGENT}`);
  });

  test("plan:RG-3-8 session_register fills env and pids and caches the token", async (t) => {
    const folders = await createTempFolders(t);
    const token = "pxa_sessiontoken";
    const srv = await startFakeServer(t, folders.dataDir, {
      answers: {
        "host.status": {
          host: "host-orca",
          runtime: null,
          capabilities: {
            spawn: "cli",
            wake: "live",
            completion_push: true,
            whoami_env: ["ORCA_AGENT_SESSION_ID"],
          },
          state: "ok",
        },
        "session.register": {
          session: {
            id: "01JQ7Y0B4K6H2M9P3R5T7V1X3Z",
            host: "host-orca",
            host_ref: { id: "4e2c9a17" },
          },
          lease: null,
          token,
          environment: [`PLEXUS_TOKEN=${token}`],
          pid: null,
        },
      },
    });
    await fs.writeFile(
      path.join(folders.dataDir, ".plexus", "agent.token"),
      `${AGENT}\n`,
    );
    const env = { ORCA_AGENT_SESSION_ID: "4e2c9a17", OTHER: "x" };
    const mcp = await startMcp(t, { folders, env, ancestors: [48210, 1022] });
    const result = await mcp.call("plexus_session_register", {
      role: "orchestrator",
    });
    assert.equal(result.isError, false);
    assert.equal(payload(result).token, token);
    const reg = srv.requests.find((r) => r.url === "/api/cmd/session.register");
    assert.deepEqual(reg?.body, {
      role: "orchestrator",
      env: { ORCA_AGENT_SESSION_ID: "4e2c9a17" },
      pids: [48210, 1022],
    });
    assert.equal(reg?.headers.authorization, `Bearer ${AGENT}`);

    const key = createHash("sha256")
      .update(`${folders.dataDir}\nhost-orca\n4e2c9a17`)
      .digest("hex")
      .slice(0, 16);
    const file = path.join(
      folders.rootDir,
      "cache",
      "plexus",
      "sessions",
      `${key}.json`,
    );
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), {
      data: folders.dataDir,
      host: "host-orca",
      host_ref_id: "4e2c9a17",
      env: { ORCA_AGENT_SESSION_ID: "4e2c9a17" },
      pid: null,
      token,
    });
    if (process.platform !== "win32") {
      assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    }

    await mcp.call("plexus_board_show", {});
    assert.equal(srv.requests.at(-1)?.headers.authorization, `Bearer ${token}`);
  });

  test("plan:RG-3-9 a cache entry for another host session is not used", async (t) => {
    const folders = await createTempFolders(t);
    const srv = await startFakeServer(t, folders.dataDir);
    await fs.writeFile(
      path.join(folders.dataDir, ".plexus", "agent.token"),
      `${AGENT}\n`,
    );
    const dir = path.join(folders.rootDir, "cache", "plexus", "sessions");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "0000000000000000.json"),
      JSON.stringify({
        data: folders.dataDir,
        host: "host-orca",
        host_ref_id: "other",
        env: { ORCA_AGENT_SESSION_ID: "other" },
        pid: null,
        token: "pxa_othersession",
      }),
    );
    const mcp = await startMcp(t, {
      folders,
      env: { ORCA_AGENT_SESSION_ID: "4e2c9a17" },
    });
    await mcp.call("plexus_board_show", {});
    assert.equal(srv.requests[0].headers.authorization, `Bearer ${AGENT}`);
  });
});

describe("MCP review findings", () => {
  const HOST_STATUS = {
    host: "host-orca",
    runtime: null,
    capabilities: {
      spawn: "cli",
      wake: "live",
      completion_push: true,
      whoami_env: ["ORCA_AGENT_SESSION_ID"],
    },
    state: "ok",
  };
  const REGISTER = {
    session: {
      id: "01JQ7Y0B4K6H2M9P3R5T7V1X3Z",
      host: "host-orca",
      host_ref: { id: "4e2c9a17" },
    },
    lease: null,
    token: "pxa_sessiontoken",
    environment: [],
    pid: null,
  };

  test("plan:RG-3-10 on Windows PLEXUS_DATA alone is enough", async (t) => {
    const folders = await createTempFolders(t);
    const srv = await startFakeServer(t, folders.dataDir);
    const mcp = await startMcp(t, {
      folders,
      platform: "win32",
      env: { PLEXUS_TOKEN: ENV_AGENT },
    });
    const result = await mcp.call("plexus_board_show", {});
    assert.equal(result.isError, false, mcp.stderrText());
    assert.equal(srv.requests[0].headers.authorization, `Bearer ${ENV_AGENT}`);
  });

  test("plan:RG-3-11 on Windows the cache is made owner-only with icacls", async (t) => {
    const folders = await createTempFolders(t);
    await startFakeServer(t, folders.dataDir, {
      answers: { "host.status": HOST_STATUS, "session.register": REGISTER },
    });
    /** @type {string[][]} */
    const calls = [];
    /** @param {string} file @param {string[]} args */
    const execFile = async (file, args) => {
      const name = path.win32.basename(file);
      calls.push([name, ...args]);
      return name === "whoami.exe"
        ? { stdout: '"host\\dev","S-1-5-21-1-2-3-1001"\r\n' }
        : { stdout: "" };
    };
    const cache = path.join(folders.rootDir, "cache");
    const mcp = await startMcp(t, {
      folders,
      platform: "win32",
      execFile,
      env: { LOCALAPPDATA: cache, ORCA_AGENT_SESSION_ID: "4e2c9a17" },
    });
    const result = await mcp.call("plexus_session_register", {
      role: "orchestrator",
    });
    assert.equal(result.isError, false);
    const dir = path.join(cache, "plexus", "sessions");
    assert.ok(
      calls.some(
        (c) =>
          c[0] === "icacls.exe" &&
          c[1] === dir &&
          c.includes("*S-1-5-21-1-2-3-1001:(OI)(CI)(F)"),
      ),
    );
    assert.ok(
      calls.some(
        (c) =>
          c[0] === "icacls.exe" &&
          c[1].startsWith(dir) &&
          c[1] !== dir &&
          c.includes("/inheritance:r") &&
          c.includes("*S-1-5-21-1-2-3-1001:(F)"),
      ),
    );
  });

  test("plan:RG-3-12 pids are the ancestor chain and replace the caller's", async (t) => {
    const folders = await createTempFolders(t);
    const srv = await startFakeServer(t, folders.dataDir, {
      answers: { "host.status": HOST_STATUS, "session.register": REGISTER },
    });
    /** @param {string} file @param {string[]} args */
    const execFile = async (file, args) => {
      assert.equal(file, "ps");
      const pid = Number(args.at(-1));
      return { stdout: pid === process.ppid ? "1022\n" : "0\n" };
    };
    const mcp = await startMcp(t, {
      folders,
      ancestors: null,
      execFile,
      env: { PLEXUS_TOKEN: ENV_AGENT, ORCA_AGENT_SESSION_ID: "4e2c9a17" },
    });
    const result = await mcp.call("plexus_session_register", {
      role: "orchestrator",
      env: { X: "y" },
      pids: [1],
    });
    assert.equal(result.isError, false);
    const reg = srv.requests.find((r) => r.url === "/api/cmd/session.register");
    assert.deepEqual(reg?.body, {
      role: "orchestrator",
      env: { ORCA_AGENT_SESSION_ID: "4e2c9a17" },
      pids: [process.ppid, 1022],
    });
  });

  test("plan:RG-3-13 a 401 on a cached token deletes the cache entry", async (t) => {
    const folders = await createTempFolders(t);
    await startFakeServer(t, folders.dataDir, {
      answers: {
        "board.show": {
          status: 401,
          error: { code: "forbidden", message: "Bad token." },
        },
      },
    });
    const dir = path.join(folders.rootDir, "cache", "plexus", "sessions");
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, "0000000000000000.json");
    await fs.writeFile(
      file,
      JSON.stringify({
        data: folders.dataDir,
        host: "host-orca",
        host_ref_id: "4e2c9a17",
        env: { ORCA_AGENT_SESSION_ID: "4e2c9a17" },
        pid: null,
        token: "pxa_stale",
      }),
    );
    const mcp = await startMcp(t, {
      folders,
      env: { ORCA_AGENT_SESSION_ID: "4e2c9a17" },
    });
    const result = await mcp.call("plexus_board_show", {});
    assert.equal(result.isError, true);
    await assert.rejects(fs.stat(file), { code: "ENOENT" });
  });

  test("plan:RG-3-14 plexus mcp runs the MCP server", async () => {
    let err = "";
    const code = await runCli(["mcp"], {
      env: { PLEXUS_TOKEN: USER },
      stderr: {
        write: (/** @type {string} */ s) => {
          err += s;
        },
      },
    });
    assert.equal(code, 6);
    assert.match(err, /the user credential must not be given to an MCP server/);
  });
});
