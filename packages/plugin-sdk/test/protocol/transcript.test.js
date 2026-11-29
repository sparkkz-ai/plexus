import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createLineReader,
  encodeMessage,
  isRequest,
  isResponse,
  validateRequest,
  validateResponse,
} from "../../src/protocol/index.js";

test("protocol:transcript-01 replay worked transcript from spec section 4.6 line by line over stream", async () => {
  const transcript = [
    {
      direction: "server->plugin",
      line: '{"jsonrpc":"2.0","id":1,"method":"describe","params":{"protocol":1,"plexus_version":"1.0.0"}}\n',
      obj: {
        jsonrpc: "2.0",
        id: 1,
        method: "describe",
        params: { protocol: 1, plexus_version: "1.0.0" },
      },
    },
    {
      direction: "plugin->server",
      line: '{"jsonrpc":"2.0","id":1,"result":{"ok":true,"id":"integration-github","interface":"integration","protocol":1,"version":"1.0.0","capabilities":{"refs":true,"poll":true,"actions":true,"ref_kinds":["pr","issue"]},"timeouts":{"poll":120000,"actions.send":300000},"max_concurrency":2}}\n',
      obj: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          ok: true,
          id: "integration-github",
          interface: "integration",
          protocol: 1,
          version: "1.0.0",
          capabilities: {
            refs: true,
            poll: true,
            actions: true,
            ref_kinds: ["pr", "issue"],
          },
          timeouts: { poll: 120000, "actions.send": 300000 },
          max_concurrency: 2,
        },
      },
    },
    {
      direction: "server->plugin",
      line: '{"jsonrpc":"2.0","id":2,"method":"init","params":{"config":{"repos":["example-org/app"]},"secrets":{"github_token":"ghp_…"},"plugin_dir":"/Users/u/Library/Caches/plexus/plugins/integration-github","data_dir":"/Users/u/plexus-data","plexus_version":"1.0.0","log_level":"info"}}\n',
      obj: {
        jsonrpc: "2.0",
        id: 2,
        method: "init",
        params: {
          config: { repos: ["example-org/app"] },
          secrets: { github_token: "ghp_…" },
          plugin_dir:
            "/Users/u/Library/Caches/plexus/plugins/integration-github",
          data_dir: "/Users/u/plexus-data",
          plexus_version: "1.0.0",
          log_level: "info",
        },
      },
    },
    {
      direction: "plugin->server",
      line: '{"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n',
      obj: {
        jsonrpc: "2.0",
        id: 2,
        result: { ok: true },
      },
    },
    {
      direction: "server->plugin",
      line: '{"jsonrpc":"2.0","id":3,"method":"poll","params":{"config":{"repos":["example-org/app"]},"cursor":null,"jobs":[]}}\n',
      obj: {
        jsonrpc: "2.0",
        id: 3,
        method: "poll",
        params: {
          config: { repos: ["example-org/app"] },
          cursor: null,
          jobs: [],
        },
      },
    },
    {
      direction: "plugin->server",
      line: '{"jsonrpc":"2.0","id":3,"result":{"ok":true,"items":[],"cursor":"{\\"since\\":\\"2027-03-03T10:00:00Z\\"}","sets":{"review_requested":[]}}}\n',
      obj: {
        jsonrpc: "2.0",
        id: 3,
        result: {
          ok: true,
          items: [],
          cursor: '{"since":"2027-03-03T10:00:00Z"}',
          sets: { review_requested: [] },
        },
      },
    },
    {
      direction: "server->plugin",
      line: '{"jsonrpc":"2.0","id":4,"method":"actions.send","params":{"id":"01JQ9C4RXT","action":"comment","target":{"repo":"example-org/app","number":412},"content":"Rebased on main."}}\n',
      obj: {
        jsonrpc: "2.0",
        id: 4,
        method: "actions.send",
        params: {
          id: "01JQ9C4RXT",
          action: "comment",
          target: { repo: "example-org/app", number: 412 },
          content: "Rebased on main.",
        },
      },
    },
    {
      direction: "plugin->server",
      line: '{"jsonrpc":"2.0","id":4,"result":{"ok":false,"code":"rate_limited","reason":"secondary rate limit","retry_after_s":30}}\n',
      obj: {
        jsonrpc: "2.0",
        id: 4,
        result: {
          ok: false,
          code: "rate_limited",
          reason: "secondary rate limit",
          retry_after_s: 30,
        },
      },
    },
  ];

  // Test encoding produces expected byte-accurate output
  for (const item of transcript) {
    const encoded = encodeMessage(item.obj);
    assert.equal(encoded, item.line);
  }

  // Test decoding via stream reader yields matching parsed objects
  const parsedMessages = [];
  const violations = [];
  const reader = createLineReader(
    (msg) => parsedMessages.push(msg),
    (err) => violations.push(err),
  );

  for (const item of transcript) {
    reader.feed(Buffer.from(item.line, "utf8"));
  }
  reader.end();

  assert.equal(violations.length, 0);
  assert.equal(parsedMessages.length, transcript.length);
  for (let i = 0; i < transcript.length; i++) {
    assert.deepEqual(parsedMessages[i], transcript[i].obj);
  }
});

test("protocol:transcript-02 envelopes in worked transcript pass structural validation", () => {
  const req1 = {
    jsonrpc: "2.0",
    id: 1,
    method: "describe",
    params: { protocol: 1, plexus_version: "1.0.0" },
  };
  assert.equal(isRequest(req1), true);
  assert.deepEqual(validateRequest(req1), { valid: true });

  const res1 = {
    jsonrpc: "2.0",
    id: 1,
    result: {
      ok: true,
      id: "integration-github",
      interface: "integration",
      protocol: 1,
      version: "1.0.0",
      capabilities: {
        refs: true,
        poll: true,
        actions: true,
        ref_kinds: ["pr", "issue"],
      },
      timeouts: { poll: 120000, "actions.send": 300000 },
      max_concurrency: 2,
    },
  };
  assert.equal(isResponse(res1), true);
  assert.deepEqual(validateResponse(res1), { valid: true });

  const req4 = {
    jsonrpc: "2.0",
    id: 4,
    method: "actions.send",
    params: {
      id: "01JQ9C4RXT",
      action: "comment",
      target: { repo: "example-org/app", number: 412 },
      content: "Rebased on main.",
    },
  };
  assert.equal(isRequest(req4), true);

  const res4 = {
    jsonrpc: "2.0",
    id: 4,
    result: {
      ok: false,
      code: "rate_limited",
      reason: "secondary rate limit",
      retry_after_s: 30,
    },
  };
  assert.equal(isResponse(res4), true);
  assert.deepEqual(validateResponse(res4), { valid: true });
});

test("protocol:transcript-03 each message line terminates with LF and contains no unescaped newline", () => {
  const messages = [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "describe",
      params: { protocol: 1, plexus_version: "1.0.0" },
    },
    {
      jsonrpc: "2.0",
      id: 2,
      method: "init",
      params: {
        config: {},
        secrets: {},
        plugin_dir: "/tmp",
        data_dir: "/data",
        plexus_version: "1.0.0",
        log_level: "info",
      },
    },
  ];

  for (const msg of messages) {
    const line = encodeMessage(msg);
    assert.equal(line.endsWith("\n"), true);
    assert.equal(line.endsWith("\r\n"), false);
    // Everything except the final LF must contain no newline bytes
    const body = line.slice(0, -1);
    assert.equal(body.includes("\n"), false);
    assert.equal(body.includes("\r"), false);
  }
});
