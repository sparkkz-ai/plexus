import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { isValidUlid } from "../../../src/core/ids/index.js";
import {
  CommandError,
  createHandlers,
  exitCode,
  IMPLEMENTED,
  INTERNAL_MESSAGE,
  NOT_IMPLEMENTED,
  NOT_IMPLEMENTED_CODE,
} from "../../../src/core/registry/index.js";
import { PluginCommandError } from "../../../src/core/supervisor/commands.js";
import { setup as setupPackages } from "../packages/helpers.js";
import {
  allowedCaller,
  CLIENT_COMMANDS,
  COOKIE,
  exampleInput,
  fakePackages,
  fakeSupervisor,
  LOADED,
  openInvokeHarness,
  POLL_SOURCE,
  SERVER_COMMANDS,
  TEST_TIMEOUT_MS,
} from "./harness.js";

const SPEC_API = fileURLToPath(
  new URL("../../../../../spec/api/", import.meta.url),
);
const OPTS = { timeout: TEST_TIMEOUT_MS };

/**
 * Asserts the failure shape of API README 1.3.
 * @param {any} res
 * @param {string} code
 * @param {string} command
 * @param {number} [status]
 */
function assertFailure(res, code, command, status) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.deepEqual(Object.keys(res), ["ok", "error"]);
  assert.deepEqual(Object.keys(res.error).sort(), [
    "code",
    "command",
    "details",
    "message",
    "request_id",
  ]);
  assert.equal(res.error.code, code, JSON.stringify(res.error));
  assert.equal(res.error.command, command);
  assert.equal(typeof res.error.message, "string");
  assert.ok(res.error.message.length > 0);
  assert.equal(typeof res.error.details, "object");
  assert.ok(isValidUlid(res.error.request_id), res.error.request_id);
  const want = LOADED.registry.errors[code];
  assert.equal(res.status, status ?? want.http);
  assert.equal(JSON.parse(JSON.stringify(res)).status, undefined);
}

/** The effect table of API README 2.1, as written there. */
const EFFECT_CALLERS = Object.freeze({
  read: ["agent", "reviewer", "user"],
  local: ["agent", "user"],
  review: ["reviewer", "user"],
  user: ["user"],
});

test("api:R1", OPTS, async () => {
  const { code, stdout } = await new Promise((resolve) => {
    execFile(
      process.execPath,
      ["tools/render.mjs"],
      { cwd: SPEC_API, timeout: 60000, windowsHide: true },
      (err, out, errOut) =>
        resolve({
          code: err ? (err.code ?? 1) : 0,
          stdout: `${out}${errOut}`,
        }),
    );
  });
  assert.equal(code, 0, stdout);
  assert.match(stdout, /^ok: \d+ commands/m);
});

test("api:R2", OPTS, async (t) => {
  const h = await openInvokeHarness(t);
  let checked = 0;
  for (const entry of SERVER_COMMANDS) {
    for (const arg of entry.args.required) {
      const input = exampleInput(entry.name);
      assert.ok(Object.hasOwn(input, arg), `${entry.name} example has ${arg}`);
      delete input[arg];
      const res = await h.call(entry.name, input, allowedCaller(entry));
      assertFailure(res, "usage", entry.name);
      assert.equal(
        res.error.details.errors[0].path,
        `/${arg}`,
        `${entry.name} without ${arg}: ${JSON.stringify(res.error.details)}`,
      );
      checked += 1;
    }
  }
  assert.ok(checked > 50, `checked ${checked} required args`);
  assert.deepEqual(h.calls, []);
  assert.equal(h.events(), 0);
});

test("api:R3", OPTS, async (t) => {
  const h = await openInvokeHarness(t);
  for (const entry of SERVER_COMMANDS) {
    const input = { ...exampleInput(entry.name), not_an_arg: 1 };
    const res = await h.call(entry.name, input, allowedCaller(entry));
    assertFailure(res, "usage", entry.name);
    assert.ok(
      res.error.details.errors.some(
        (/** @type {any} */ e) => e.path === "/not_an_arg",
      ),
      `${entry.name}: ${JSON.stringify(res.error.details)}`,
    );
  }
  assert.deepEqual(h.calls, []);
  assert.equal(h.events(), 0);
});

test("api:R6", OPTS, async (t) => {
  const h = await openInvokeHarness(t);
  /** @param {string[]} names */
  const sorted = (names) => [...names].sort();
  const all = LOADED.list();
  const names = (/** @type {(c: any) => boolean} */ f) =>
    sorted(all.filter(f).map((c) => c.name));

  /** @type {Record<string, string[]>} */
  const seen = {};
  for (const who of /** @type {const} */ (["agent", "reviewer", "user"])) {
    const res = await h.call("registry.list", {}, who);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.api, 1);
    assert.equal(res.result.version, LOADED.registry.version);
    assert.equal(res.rev, h.rev());
    seen[who] = sorted(
      res.result.commands.map((/** @type {any} */ c) => c.name),
    );
    for (const c of res.result.commands) {
      assert.deepEqual(
        c,
        LOADED.get(c.name),
        `${c.name} is the registry entry`,
      );
    }
  }
  assert.deepEqual(
    seen.agent,
    names(
      (c) =>
        c.effect === "read" ||
        c.effect === "local" ||
        c.name === "outbox.approveFromChat",
    ),
  );
  assert.deepEqual(
    seen.reviewer,
    names(
      (c) =>
        c.effect === "read" ||
        c.name === "outbox.approve" ||
        c.name === "outbox.reject",
    ),
  );
  assert.deepEqual(
    seen.user,
    names(
      (c) =>
        c.effect !== "client" &&
        c.name !== "outbox.approveFromChat" &&
        c.name !== "config.propose",
    ),
  );

  const mail = await h.call("registry.list", { group: "mail" }, "reviewer");
  assert.equal(mail.ok, true);
  assert.ok(mail.result.commands.length > 0);
  for (const c of mail.result.commands) {
    assert.equal(c.group, "mail");
    assert.ok(seen.reviewer.includes(c.name));
  }
});

test("plan:RG-1a-1 step 1 runs before authentication", OPTS, async (t) => {
  const h = await openInvokeHarness(t, { spy: true });
  for (const who of /** @type {const} */ ([null, "user"])) {
    const unknown = await h.call("no.such", {}, who);
    assertFailure(unknown, "not_found", "no.such");
  }
  // `client` commands never reach `invoke` (SD-1).
  for (const entry of CLIENT_COMMANDS) {
    const res = await h.invoke(entry.name, {}, { transport: "cli" });
    assertFailure(res, "not_found", entry.name);
  }
  // The transport must be in the command's `transport`.
  assert.deepEqual(LOADED.get("file.open")?.transport, ["http"]);
  const cli = await h.invoke("file.open", exampleInput("file.open"), {
    transport: "cli",
  });
  assertFailure(cli, "not_found", "file.open");
  const http = await h.call("file.open", exampleInput("file.open"), "user");
  assert.equal(http.ok, true, JSON.stringify(http));
  assert.deepEqual(h.calls, ["file.open"]);
});

test("plan:RG-1a-2 authentication runs before validation", OPTS, async (t) => {
  const h = await openInvokeHarness(t, { spy: true });
  for (const entry of SERVER_COMMANDS) {
    for (const input of [{ not_an_arg: 1 }, "not an object", undefined]) {
      for (const extra of [{}, { token: "pxa_nothing" }, { cookie: "stale" }]) {
        const res = await h.call(entry.name, input, null, extra);
        assertFailure(res, "forbidden", entry.name, 401);
        assert.deepEqual(res.error.details, {});
      }
    }
  }
  // A valid cookie authenticates as the user.
  const ok = await h.call("policy.show", {}, null, { cookie: COOKIE });
  assert.equal(ok.ok, true);
  assert.deepEqual(h.calls, ["policy.show"]);
  assert.equal(h.events(), 0);
});

test(
  "plan:RG-1a-3 the credential kind is checked before validation",
  OPTS,
  async (t) => {
    const h = await openInvokeHarness(t, { spy: true });
    for (const [name, who] of /** @type {const} */ ([
      ["policy.set", "orch"],
      ["outbox.approve", "agent"],
      ["job.log", "reviewer"],
      ["outbox.approveFromChat", "user"],
    ])) {
      const res = await h.call(name, { not_an_arg: 1 }, who);
      assertFailure(res, "forbidden", name, 403);
    }
    assert.deepEqual(h.calls, []);
  },
);

test(
  "plan:RG-1a-4 caller restrictions run before validation and the handler",
  OPTS,
  async (t) => {
    const h = await openInvokeHarness(t, { spy: true });
    // Invalid input: step 4 refuses before step 5 sees it.
    for (const [name, who] of /** @type {const} */ ([
      ["job.log", "poll"],
      ["job.log", "lost"],
      ["state.set", "agent"],
      ["inbox.add", "orch"],
    ])) {
      const res = await h.call(name, { not_an_arg: 1 }, who);
      assertFailure(res, "forbidden", name, 403);
    }
    // Valid input: step 4 refuses and the handler is never reached.
    for (const [name, who] of /** @type {const} */ ([
      ["job.log", "poll"],
      ["job.log", "lost"],
      ["state.set", "agent"],
    ])) {
      const res = await h.call(name, exampleInput(name), who);
      assertFailure(res, "forbidden", name, 403);
    }
    assert.deepEqual(h.calls, []);
  },
);

test("plan:RG-1a-5 validation runs before the handler", OPTS, async (t) => {
  const h = await openInvokeHarness(t, { spy: true });
  const bad = await h.call("job.log", {
    ...exampleInput("job.log"),
    extra: true,
  });
  assertFailure(bad, "usage", "job.log");
  assert.deepEqual(bad.error.details.errors, [
    { path: "/extra", message: bad.error.details.errors[0].message },
  ]);
  assert.deepEqual(h.calls, []);
  const good = await h.call("job.log", exampleInput("job.log"));
  assert.deepEqual(good, { ok: true, result: null, rev: 0 });
  assert.deepEqual(h.calls, ["job.log"]);
});

test("plan:RG-1a-6 effect classes decide who may call", OPTS, async (t) => {
  const h = await openInvokeHarness(t, { spy: true });
  for (const entry of SERVER_COMMANDS) {
    const derived =
      EFFECT_CALLERS[/** @type {keyof typeof EFFECT_CALLERS} */ (entry.effect)];
    const expected =
      entry.name === "outbox.approveFromChat" || entry.name === "config.propose"
        ? ["agent"]
        : derived;
    assert.ok(expected, `${entry.name} has a known effect`);
    assert.deepEqual([...LOADED.callers(entry)].sort(), [...expected].sort());
  }
  for (const entry of SERVER_COMMANDS) {
    const input = exampleInput(entry.name);
    const agent =
      entry.name === "inbox.add" || entry.name === "cursor.set"
        ? "poll"
        : "orch";
    if (agent === "poll")
      h.standings.set(h.sessions.poll, {
        state: "live",
        source: /** @type {string} */ (input.source),
      });
    for (const [kind, who] of /** @type {const} */ ([
      ["agent", agent],
      ["reviewer", "reviewer"],
      ["user", "user"],
    ])) {
      h.calls.length = 0;
      // A session reads only its own role's text (roles.md).
      const own =
        entry.name === "role.show" && kind !== "user"
          ? { ...input, role: kind === "agent" ? "orchestrator" : "reviewer" }
          : input;
      const res = await h.call(entry.name, own, who);
      if (LOADED.callers(entry).includes(kind)) {
        assert.equal(
          res.ok,
          true,
          `${kind} ${entry.name}: ${JSON.stringify(res)}`,
        );
        assert.deepEqual(h.calls, [entry.name]);
      } else {
        assertFailure(res, "forbidden", entry.name, 403);
        assert.deepEqual(h.calls, []);
      }
    }
  }
});

test("plan:RG-1a-7 caller restrictions", OPTS, async (t) => {
  const h = await openInvokeHarness(t, { spy: true });
  /**
   * @param {string} name
   * @param {any} input
   * @param {import("./harness.js").Who} who
   * @param {boolean} allowed
   */
  async function expect(name, input, who, allowed) {
    h.calls.length = 0;
    const res = await h.call(name, input, who);
    if (allowed) {
      assert.equal(res.ok, true, `${who} ${name}: ${JSON.stringify(res)}`);
      assert.deepEqual(h.calls, [name]);
    } else {
      assertFailure(res, "forbidden", name, 403);
      assert.deepEqual(h.calls, []);
    }
  }
  const inbox = { ...exampleInput("inbox.add"), source: POLL_SOURCE };
  const cursor = { ...exampleInput("cursor.set"), source: POLL_SOURCE };

  // The session is starting or live.
  await expect("job.log", exampleInput("job.log"), "starting", true);
  await expect("job.log", exampleInput("job.log"), "worker", true);
  await expect("job.log", exampleInput("job.log"), "lost", false);
  await expect("job.list", {}, "lost", false);
  await expect("job.list", {}, "unknown", false);
  h.standings.set(h.sessions.worker, { state: "ended" });
  await expect("job.list", {}, "worker", false);
  h.standings.set(h.sessions.reviewer, { state: "lost" });
  await expect("job.list", {}, "reviewer", false);
  h.standings.set(h.sessions.reviewer, { state: "live" });

  // A poll session: read commands, inbox.add, cursor.set, session.done.
  await expect("job.list", {}, "poll", true);
  await expect("inbox.add", inbox, "poll", true);
  await expect("cursor.set", cursor, "poll", true);
  await expect("session.done", {}, "poll", true);
  await expect("job.log", exampleInput("job.log"), "poll", false);
  await expect("mail.ack", exampleInput("mail.ack"), "poll", false);

  // inbox.add and cursor.set from the agent credential: only the poll
  // session's own source.
  await expect("inbox.add", { ...inbox, source: "pack/other" }, "poll", false);
  await expect(
    "cursor.set",
    { ...cursor, source: "pack/other" },
    "poll",
    false,
  );
  await expect("inbox.add", inbox, "orch", false);
  await expect("cursor.set", cursor, "worker", false);
  await expect("inbox.add", inbox, "agent", false);
  await expect("inbox.add", inbox, "user", true);
  await expect("cursor.set", cursor, "user", true);

  // A reviewer session: read commands, outbox.approve, outbox.reject.
  await expect("job.list", {}, "reviewer", true);
  await expect(
    "outbox.approve",
    exampleInput("outbox.approve"),
    "reviewer",
    true,
  );
  await expect(
    "outbox.reject",
    exampleInput("outbox.reject"),
    "reviewer",
    true,
  );

  // Commands on the caller's session need a session token.
  for (const [name, input] of /** @type {const} */ ([
    ["session.done", {}],
    ["session.takeover", exampleInput("session.takeover")],
    ["state.set", exampleInput("state.set")],
    ["outbox.approveFromChat", exampleInput("outbox.approveFromChat")],
    ["mail.read", {}],
    ["mail.ack", { upto: 3 }],
  ])) {
    await expect(name, input, "agent", false);
    await expect(name, input, "orch", true);
  }
  await expect("session.done", { session: h.sessions.worker }, "agent", true);
  await expect("mail.read", { box: "role:orchestrator" }, "agent", true);
  await expect(
    "mail.ack",
    { box: "role:orchestrator", upto: 3 },
    "agent",
    true,
  );
  await expect("session.done", {}, "user", true);
  await expect("mail.read", {}, "user", true);
  assert.equal(h.events(), 0);
});

test(
  "plan:RG-1a-8 the error shape of each code invoke produces",
  OPTS,
  async (t) => {
    const h = await openInvokeHarness(t);
    for (const [code, http, exit] of /** @type {const} */ ([
      ["usage", 400, 2],
      ["not_found", 404, 3],
      ["conflict", 409, 4],
      ["invalid", 422, 5],
      ["forbidden", 403, 6],
      ["unsupported", 501, 7],
      ["unavailable", 503, 8],
      ["internal", 500, 1],
    ])) {
      assert.equal(LOADED.registry.errors[code].http, http);
      assert.equal(exitCode(code), exit);
    }

    assertFailure(await h.call("nope.nope", {}), "not_found", "nope.nope");
    assertFailure(
      await h.call("job.list", {}, null),
      "forbidden",
      "job.list",
      401,
    );
    assertFailure(
      await h.call("policy.set", {}, "orch"),
      "forbidden",
      "policy.set",
      403,
    );
    const usage = await h.call("job.show", {});
    assertFailure(usage, "usage", "job.show");
    assert.deepEqual(usage.error.details.errors, [
      { path: "/id", message: usage.error.details.errors[0].message },
    ]);

    // The front end's request id is kept.
    const rid = "01JQ9D2B7C8E0F1G2H3J4K5M6N";
    const kept = await h.call("nope.nope", {}, "user", { request_id: rid });
    assert.equal(kept.error.request_id, rid);
    const a = await h.call("nope.nope", {});
    const b = await h.call("nope.nope", {});
    assert.notEqual(a.error.request_id, b.error.request_id);

    // Step-6 errors: listed codes pass with their message and details.
    h.handlers["job.move"] = () => {
      throw new CommandError("invalid", "Job node22 needs an outcome.", {
        errors: [{ path: "/outcome", message: "is required" }],
      });
    };
    const invalid = await h.call("job.move", exampleInput("job.move"));
    assertFailure(invalid, "invalid", "job.move");
    assert.equal(invalid.error.message, "Job node22 needs an outcome.");
    assert.deepEqual(invalid.error.details, {
      errors: [{ path: "/outcome", message: "is required" }],
    });

    // A code the command does not list, a plain throw and a non-error throw
    // are defects: `internal`, with the doctor message, logged.
    for (const thrown of [
      new CommandError("conflict", "not listed for job.list"),
      new Error("boom"),
      "a string",
    ]) {
      h.handlers["job.list"] = () => {
        throw thrown;
      };
      h.logged.length = 0;
      const res = await h.call("job.list", {});
      assertFailure(res, "internal", "job.list");
      assert.equal(res.error.message, INTERNAL_MESSAGE);
      assert.match(res.error.message, /plexus doctor/);
      assert.deepEqual(res.error.details, {});
      assert.equal(h.logged.length, 1);
    }
    // `unavailable` is common to every command.
    h.handlers["job.list"] = () => {
      throw Object.assign(new Error("The server is stopping."), {
        code: "unavailable",
      });
    };
    assertFailure(await h.call("job.list", {}), "unavailable", "job.list");
    // `unsupported` passes for a command that lists it, and is `internal`
    // for one that does not.
    for (const name of ["session.start", "job.list"]) {
      h.handlers[name] = () => {
        throw new CommandError("unsupported", "The host cannot spawn.", {
          plugin_code: "unsupported",
          reason: "no spawn",
        });
      };
    }
    const unsupported = await h.call(
      "session.start",
      exampleInput("session.start"),
    );
    assertFailure(unsupported, "unsupported", "session.start");
    assert.deepEqual(unsupported.error.details, {
      plugin_code: "unsupported",
      reason: "no spawn",
    });
    assertFailure(await h.call("job.list", {}), "internal", "job.list");
    assert.equal(h.events(), 0);
  },
);

test(
  "plan:RG-1a-9 plugin command errors map to the error shape",
  OPTS,
  async (t) => {
    const supervisor = fakeSupervisor({
      "integration-fake": { state: "disabled" },
      "host-fake": {
        state: "disabled",
        onEnable: { state: "failed", reason: "config_invalid" },
        configErrors: [{ path: "/x", message: "bad" }],
      },
      "runtime-fake": {
        state: "ready",
        onRestart: { state: "crashed", reason: "exit 1" },
      },
    });
    const h = await openInvokeHarness(t, { supervisor });

    const list = await h.call("plugin.list", {}, "agent");
    assert.equal(list.ok, true);
    assert.deepEqual(
      list.result.plugins.map((/** @type {any} */ p) => p.id),
      ["integration-fake", "host-fake", "runtime-fake"],
    );

    const missing = await h.call("plugin.enable", { id: "nope" });
    assertFailure(missing, "not_found", "plugin.enable");
    assert.equal(missing.error.message, "Plugin nope does not exist.");

    const enabled = await h.call("plugin.enable", { id: "integration-fake" });
    assert.deepEqual(enabled, {
      ok: true,
      result: { id: "integration-fake", state: "ready" },
      rev: 0,
    });

    const invalid = await h.call("plugin.enable", { id: "host-fake" });
    assertFailure(invalid, "invalid", "plugin.enable");
    assert.deepEqual(invalid.error.details, {
      errors: [{ path: "/x", message: "bad" }],
    });

    const down = await h.call("plugin.restart", { id: "runtime-fake" });
    assertFailure(down, "unavailable", "plugin.restart");
    assert.deepEqual(down.error.details, {
      state: "crashed",
      state_reason: "exit 1",
    });

    // A PluginCommandError with a code the command does not list is a defect.
    h.handlers["plugin.list"] = () => {
      throw new PluginCommandError("conflict", "x");
    };
    assertFailure(await h.call("plugin.list", {}), "internal", "plugin.list");
    assert.deepEqual(h.calls, [
      "plugin.list",
      "plugin.enable",
      "plugin.enable",
      "plugin.enable",
      "plugin.restart",
    ]);
  },
);

test(
  "plan:RG-1a-10 every command has a handler or a listed stub",
  OPTS,
  async (t) => {
    const server = SERVER_COMMANDS.map((c) => c.name).sort();
    assert.equal(new Set(NOT_IMPLEMENTED).size, NOT_IMPLEMENTED.length);
    assert.equal(new Set(IMPLEMENTED).size, IMPLEMENTED.length);
    for (const name of IMPLEMENTED)
      assert.ok(!NOT_IMPLEMENTED.includes(name), name);
    assert.deepEqual([...NOT_IMPLEMENTED, ...IMPLEMENTED].sort(), server);

    const table = createHandlers({
      registry: LOADED,
      supervisor: fakeSupervisor({}),
      packages: fakePackages(),
    });
    assert.deepEqual(Object.keys(table).sort(), server);
    for (const name of server)
      assert.equal(typeof table[name], "function", name);
    for (const c of CLIENT_COMMANDS) assert.equal(table[c.name], undefined);

    const h = await openInvokeHarness(t);
    for (const name of NOT_IMPLEMENTED) {
      const entry = /** @type {any} */ (LOADED.get(name));
      const res = await h.call(name, exampleInput(name), allowedCaller(entry));
      assertFailure(res, NOT_IMPLEMENTED_CODE, name);
    }
    assert.deepEqual(h.calls, [...NOT_IMPLEMENTED]);
    assert.equal(h.events(), 0);
  },
);

test(
  "plan:RG-1a-12 R2 and R3 skip client commands because they never reach invoke (SD-1)",
  OPTS,
  async (t) => {
    const h = await openInvokeHarness(t, { spy: true });
    assert.deepEqual(CLIENT_COMMANDS.map((c) => c.name).sort(), [
      "init",
      "mcp",
      "open",
      "restore",
      "start",
      "uninstall",
    ]);
    for (const c of CLIENT_COMMANDS) {
      assert.ok(!SERVER_COMMANDS.includes(c));
      for (const who of /** @type {const} */ (["user", "agent", null])) {
        assertFailure(
          await h.call(c.name, exampleInput(c.name), who),
          "not_found",
          c.name,
        );
      }
    }
    assert.equal(
      SERVER_COMMANDS.length + CLIENT_COMMANDS.length,
      LOADED.list().length,
    );
    assert.deepEqual(h.calls, []);
  },
);

test(
  "plan:RG-1a-13 a stub's name goes only to the server log",
  OPTS,
  async (t) => {
    const h = await openInvokeHarness(t);
    const res = await h.call("job.list", {});
    assertFailure(res, "internal", "job.list");
    assert.equal(res.error.message, INTERNAL_MESSAGE);
    assert.doesNotMatch(JSON.stringify(res), /not implemented/);
    assert.equal(h.logged.length, 1);
    assert.match(h.logged[0].message, /job\.list.*not implemented/);
  },
);

test(
  "plan:RG-1a-15 the PS-6 package handlers answer through invoke",
  OPTS,
  async (t) => {
    const pkg = await setupPackages(t);
    const h = await openInvokeHarness(t, { packages: pkg.commands });

    const res = await h.call("package.remove", { id: "nope" });
    assertFailure(res, "not_found", "package.remove");
    assert.equal(res.error.message, "Package nope does not exist.");

    const list = await h.call("package.list", {}, "agent");
    assert.equal(list.ok, true, JSON.stringify(list));
    assert.deepEqual(list.result, { packages: [] });
    assert.deepEqual(h.calls, ["package.remove", "package.list"]);
    assert.equal(h.events(), 0);
  },
);
