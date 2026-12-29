// The CLI against a fake server: acceptance X6-X9, X12, X13, SM8 and the
// output, exit code, help, session cache and client-command rules.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { REGISTRY } from "../../../src/core/registry/index.js";
import { onlyOn, startTestServer } from "../../helpers/index.js";
import {
  errorReply,
  FILE_TOKEN,
  okReply,
  SERVER_PID,
  setup,
  VERSION,
} from "./harness.js";

const ULID_A = "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D";
const ULID_B = "01JQ9C4RXT2M8B5K7Q3W1Z6Y0E";
const SESSION_TOKEN = `pxa_${"S".repeat(43)}`;

/** @param {Record<string, unknown>} over */
function session(over = {}) {
  return {
    id: ULID_A,
    role: "orchestrator",
    job: null,
    run: null,
    name: null,
    host: "host-fake",
    host_ref: { id: "w-1" },
    state: "live",
    parent: null,
    report_to: null,
    done_at: null,
    started: "2027-03-03T09:00:00+00:00",
    ended: null,
    runtime: "runtime-fake",
    keep_open: false,
    action: null,
    lease: null,
    unacked: 0,
    delivery_overdue: false,
    ...over,
  };
}

/** @param {string} data @param {string} host @param {string} ref */
function cacheKey(data, host, ref) {
  return createHash("sha256")
    .update(`${data}\n${host}\n${ref}`)
    .digest("hex")
    .slice(0, 16);
}

test("api:X6 CLI with the server stopped", async (t) => {
  const s = await setup(t, { server: false });
  let r = await s.run(["job", "list"]);
  assert.equal(r.code, 8);
  assert.match(r.stderr, /Plexus server is not running/);
  assert.equal(r.stdout, "");

  r = await s.run(["--json", "doctor"]);
  assert.equal(r.code, 9);
  const env = JSON.parse(r.stdout);
  assert.equal(env.ok, true);
  assert.equal(env.result.ok, false);
  const finding = env.result.findings.find(
    (/** @type {any} */ f) => f.check === "server",
  );
  assert.deepEqual(finding, {
    check: "server",
    severity: "error",
    message: "Server not running",
    fix: "plexus start",
  });

  // server.json present but nothing answers: also not running.
  const live = await setup(t);
  const json = path.join(live.dataDir, ".plexus", "server.json");
  const info = JSON.parse(await fs.readFile(json, "utf8"));
  await fs.writeFile(json, JSON.stringify({ ...info, pid: SERVER_PID + 1 }));
  r = await live.run(["job", "list"]);
  assert.equal(r.code, 8);
  assert.match(r.stderr, /Plexus server is not running/);
  assert.equal(live.apiRequests().length, 0);
});

test("api:X17 a slow reply is waited for; a reset says the command may have run", async (t) => {
  // The global agent's 5 s socket timeout is lowered so the delay needs only
  // a fraction of a second.
  const agentOptions = /** @type {any} */ (http.globalAgent).options;
  const was = agentOptions.timeout;
  agentOptions.timeout = 50;
  t.after(() => {
    agentOptions.timeout = was;
  });

  /** @param {(req: http.IncomingMessage, res: http.ServerResponse) => void} onCommand */
  async function withServer(onCommand) {
    const s = await setup(t, { server: false });
    const srv = await startTestServer((req, res) => {
      if (req.url === "/health") {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            ok: true,
            version: VERSION,
            api: 1,
            pid: SERVER_PID,
          }),
        );
        return;
      }
      req.resume();
      req.on("end", () => onCommand(req, res));
    }, t);
    await fs.writeFile(
      path.join(s.dataDir, ".plexus", "server.json"),
      JSON.stringify({ pid: SERVER_PID, port: srv.port }),
    );
    return s;
  }

  const slow = await withServer((_req, res) => {
    setTimeout(() => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(okReply({ items: [], next_cursor: null }).body));
    }, 300);
  });
  let r = await slow.run(["--json", "job", "list"]);
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.stdout).ok, true);

  const reset = await withServer((req) => req.socket.destroy());
  r = await reset.run(["job", "list"]);
  assert.equal(r.code, 8);
  assert.doesNotMatch(r.stderr, /is not running/);
  assert.match(r.stderr, /connection to the Plexus server was lost/);
  assert.match(r.stderr, /may have run/);
});

test("api:X7 a user command prints a dashboard link and sends nothing", async (t) => {
  const s = await setup(t);
  let r = await s.run(["policy", "set", "github", "--mode", "auto"]);
  assert.equal(r.code, 0);
  const url = `http://127.0.0.1:${s.port}/#/cmd/policy.set?outlet=github&mode=auto`;
  assert.equal(r.stdout, `Run this in the dashboard: ${url}\n`);
  assert.equal(r.stdout.split("\n").filter(Boolean).length, 1);
  assert.doesNotMatch(r.stdout, /px[aur]_|code=|token/);
  assert.equal(s.apiRequests().length, 0);

  r = await s.run(["--json", "backup", "/Volumes/Backup"]);
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.stdout), {
    ok: true,
    link: `http://127.0.0.1:${s.port}/#/cmd/backup.create?dir=%2FVolumes%2FBackup`,
  });

  // An action is decided on its own screen, where its content shows.
  for (const args of [
    ["outbox", "approve", "9f2c41aa", "--content-sha256", "0".repeat(64)],
    ["outbox", "reject", "9f2c41aa", "--note", "No"],
  ]) {
    r = await s.run(args);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /#\/approvals\/action:9f2c41aa\n$/);
  }

  // Required args may be missing; text args from files are left out;
  // `secret set` takes the name only.
  r = await s.run(["secret", "set", "github_token"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /#\/cmd\/secret\.set\?name=github_token\n$/);
  r = await s.run(["secret", "set", "github_token", "--value", "hunter2"]);
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.stdout + r.stderr, /hunter2/);
  r = await s.run(["config", "apply-proposal"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /#\/cmd\/config\.applyProposal\n$/);
  assert.equal(s.apiRequests().length, 0);

  const down = await setup(t, { server: false });
  r = await down.run(["policy", "set", "github", "--mode", "auto"]);
  assert.equal(r.code, 8);
});

test("api:X8 job move to done without outcome exits 5", async (t) => {
  const s = await setup(t, {
    routes: {
      "job.move": errorReply(
        "invalid",
        "Moving a job to done needs an outcome.",
      ),
    },
  });
  const r = await s.run(["job", "move", "node22", "done"]);
  assert.equal(r.code, 5);
  assert.match(
    r.stderr,
    /^plexus: invalid: Moving a job to done needs an outcome\.\n/,
  );
  const sent = s.apiRequests();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, "/api/cmd/job.move");
  assert.deepEqual(sent[0].body, { id: "node22", status: "done" });
  assert.equal(sent[0].headers["x-plexus-client"], "cli");
  assert.equal(sent[0].headers.authorization, `Bearer ${FILE_TOKEN}`);
});

test("api:X9 --json prints the failure envelope on one line", async (t) => {
  const s = await setup(t, {
    routes: { "job.show": errorReply("not_found", "No job nope.") },
  });
  const r = await s.run(["--json", "job", "show", "nope"]);
  assert.equal(r.code, 3);
  const lines = r.stdout.split("\n").filter(Boolean);
  assert.equal(lines.length, 1);
  const env = JSON.parse(lines[0]);
  assert.equal(env.ok, false);
  assert.equal(env.error.code, "not_found");
  assert.equal(r.stderr, "");
});

test("api:X12 a server with another api fails every call", async (t) => {
  const s = await setup(t, { health: { api: 2 } });
  for (const argv of [
    ["job", "list"],
    ["policy", "set", "github"],
  ]) {
    const r = await s.run(argv);
    assert.equal(r.code, 8);
    assert.match(
      r.stderr,
      /Plexus server API 2 differs from client API 1; restart the server \(plexus restart\)/,
    );
  }
  assert.equal(s.apiRequests().length, 0);
});

test("api:X13 a user token in PLEXUS_TOKEN is refused", async (t) => {
  const s = await setup(t);
  s.env.PLEXUS_TOKEN = `pxu_${"U".repeat(43)}`;
  const r = await s.run(["job", "list"]);
  assert.equal(r.code, 6);
  assert.match(r.stderr, /the user credential must not be given to the CLI/);
  assert.equal(s.requests.length, 0);
});

test("api:SM8 session register sends only whoami_env and caches the token", async (t) => {
  const s = await setup(t, {
    routes: {
      "host.status": okReply({
        host: "host-fake",
        runtime: "runtime-fake",
        capabilities: {
          spawn: "cli",
          wake: "live",
          completion_push: false,
          whoami_env: ["ORCA_TERMINAL"],
        },
        state: "ready",
      }),
      "session.register": okReply({
        session: session(),
        lease: null,
        token: SESSION_TOKEN,
        environment: [`PLEXUS_TOKEN=${SESSION_TOKEN}`],
        pid: 4241,
      }),
    },
  });
  Object.assign(s.env, {
    HOME: s.home,
    PATH: "/usr/bin",
    ORCA_TERMINAL: "t-1",
  });
  const r = await s.run(["session", "register", "--role", "orchestrator"]);
  assert.equal(r.code, 0, r.stderr);
  const reg = s.apiRequests().find((q) => q.path.endsWith("session.register"));
  assert.ok(reg);
  assert.deepEqual(reg.body, {
    role: "orchestrator",
    env: { ORCA_TERMINAL: "t-1" },
    pids: [4242, 4241, 1],
  });
  // The token is cached, never printed.
  assert.match(r.stdout, /^session: /m);
  assert.ok(!(r.stdout + r.stderr).includes(SESSION_TOKEN));

  const file = path.join(
    s.cache,
    "plexus",
    "sessions",
    `${cacheKey(s.dataDir, "host-fake", "w-1")}.json`,
  );
  assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), {
    data: s.dataDir,
    host: "host-fake",
    host_ref_id: "w-1",
    env: { ORCA_TERMINAL: "t-1" },
    pid: 4241,
    token: SESSION_TOKEN,
  });

  const json = await s.run([
    "session",
    "register",
    "--role",
    "orchestrator",
    "--json",
  ]);
  assert.equal(json.code, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).result.session.host, "host-fake");
  assert.ok(!(json.stdout + json.stderr).includes(SESSION_TOKEN));
});

onlyOn(
  ["darwin", "linux"],
  "plan:RG-2-6 the session cache is owner-only",
  async (t) => {
    const s = await setup(t, {
      routes: {
        "host.status": okReply({
          host: "host-fake",
          runtime: null,
          capabilities: {
            spawn: "cli",
            wake: "none",
            completion_push: false,
            whoami_env: [],
          },
          state: "ready",
        }),
        "session.register": okReply({
          session: session(),
          lease: null,
          token: SESSION_TOKEN,
          environment: [],
          pid: null,
        }),
      },
    });
    const r = await s.run(["session", "register", "--role", "orchestrator"]);
    assert.equal(r.code, 0, r.stderr);
    const dir = path.join(s.cache, "plexus", "sessions");
    assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
    const [name] = await fs.readdir(dir);
    assert.equal((await fs.stat(path.join(dir, name))).mode & 0o777, 0o600);
  },
);

test("plan:RG-2-7 on Windows the cache is made owner-only with icacls", async (t) => {
  const s = await setup(t, {
    routes: {
      "host.status": okReply({
        host: "host-fake",
        runtime: null,
        capabilities: {
          spawn: "cli",
          wake: "none",
          completion_push: false,
          whoami_env: [],
        },
        state: "ready",
      }),
      "session.register": okReply({
        session: session(),
        lease: null,
        token: SESSION_TOKEN,
        environment: [],
        pid: null,
      }),
    },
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
  s.env.LOCALAPPDATA = s.cache;
  const r = await s.run(["session", "register", "--role", "orchestrator"], {
    platform: "win32",
    execFile,
  });
  assert.equal(r.code, 0, r.stderr);
  const dir = path.join(s.cache, "plexus", "sessions");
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
  assert.equal(
    (await fs.readdir(dir)).filter((n) => n.endsWith(".json")).length,
    1,
  );
});

test("plan:RG-2-8 the session cache supplies, refuses and forgets tokens", async (t) => {
  let refuse = false;
  const s = await setup(t, {
    routes: {
      "job.list": () =>
        refuse
          ? errorReply(
              "forbidden",
              "No valid credential was presented.",
              {},
              401,
            )
          : okReply({ items: [], next_cursor: null }),
      "session.done": okReply(
        session({ done_at: "2027-03-03T10:00:00+00:00" }),
      ),
    },
  });
  s.env.ORCA_TERMINAL = "t-1";
  const dir = path.join(s.cache, "plexus", "sessions");
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(
    dir,
    `${cacheKey(s.dataDir, "host-fake", "w-1")}.json`,
  );
  /** @param {number | null} pid @param {string} [term] */
  const writeEntry = (pid, term = "t-1") =>
    fs.writeFile(
      file,
      JSON.stringify({
        data: s.dataDir,
        host: "host-fake",
        host_ref_id: "w-1",
        env: { ORCA_TERMINAL: term },
        pid,
        token: SESSION_TOKEN,
      }),
    );
  const lastAuth = () => s.apiRequests().at(-1)?.headers.authorization;

  await writeEntry(4241);
  let r = await s.run(["job", "list"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lastAuth(), `Bearer ${SESSION_TOKEN}`);

  // Not an ancestor, or another env value: the file token.
  await writeEntry(999);
  await s.run(["job", "list"]);
  assert.equal(lastAuth(), `Bearer ${FILE_TOKEN}`);
  await writeEntry(null, "t-2");
  await s.run(["job", "list"]);
  assert.equal(lastAuth(), `Bearer ${FILE_TOKEN}`);

  // PLEXUS_TOKEN wins over the cache.
  await writeEntry(null);
  const override = `pxa_${"O".repeat(43)}`;
  r = await s.run(["job", "list"], {
    env: { ...s.env, PLEXUS_TOKEN: override },
  });
  assert.equal(lastAuth(), `Bearer ${override}`);

  // A refused cached token: entry deleted, no fallback.
  refuse = true;
  const before = s.apiRequests().length;
  r = await s.run(["job", "list"]);
  assert.equal(r.code, 6);
  assert.match(
    r.stderr,
    /plexus: forbidden: .*\nRun: plexus session register\n/,
  );
  assert.equal(s.apiRequests().length, before + 1);
  await assert.rejects(fs.stat(file), { code: "ENOENT" });

  // session done deletes the entry of that session.
  await writeEntry(null);
  r = await s.run(["session", "done"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(lastAuth(), `Bearer ${SESSION_TOKEN}`);
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
});

test("plan:RG-2-9 output: entity lines, page table, --all, --quiet, role text", async (t) => {
  const page1 = {
    items: [
      { id: ULID_A, state: "submitted", integration: "github" },
      { id: ULID_B, state: "draft", integration: "slack" },
    ],
    next_cursor: "c1",
  };
  const page2 = {
    items: [
      {
        id: "01JQ9C4RXT2M8B5K7Q3W1Z6Y0F",
        state: "sent",
        integration: "github",
      },
    ],
    next_cursor: null,
  };
  const s = await setup(t, {
    routes: {
      "job.show": okReply({
        id: "node22",
        title: "Upgrade",
        labels: ["project:build"],
        summary: "Line one\nLine two",
      }),
      "outbox.list": (body) => okReply(body?.cursor === "c1" ? page2 : page1),
      "role.show": okReply({
        role: "worker",
        text: "# Worker\nDo it.\n",
        sha256: "0".repeat(64),
      }),
    },
  });
  let r = await s.run(["job", "show", "node22"]);
  assert.equal(r.code, 0);
  assert.equal(
    r.stdout,
    'id: node22\ntitle: Upgrade\nlabels: ["project:build"]\nsummary: Line one\nLine two\n',
  );

  r = await s.run(["outbox", "list"]);
  assert.equal(r.code, 0);
  const lines = r.stdout.trimEnd().split("\n");
  assert.match(lines[0], /^id\s+state\s+integration$/);
  assert.match(lines[1], /^3W1Z6Y0D\s+submitted\s+github$/);
  assert.doesNotMatch(r.stdout, new RegExp(ULID_A));
  assert.equal(lines.at(-1), "more: --cursor c1");

  r = await s.run(["outbox", "list", "--all"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /3W1Z6Y0D[\s\S]*3W1Z6Y0E[\s\S]*3W1Z6Y0F/);
  assert.doesNotMatch(r.stdout, /more:/);
  assert.deepEqual(
    s
      .apiRequests()
      .slice(-2)
      .map((q) => q.body),
    [{}, { cursor: "c1" }],
  );

  r = await s.run(["--json", "outbox", "list"]);
  assert.deepEqual(JSON.parse(r.stdout), { ok: true, result: page1, rev: 7 });

  r = await s.run(["job", "show", "node22", "--quiet"]);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, "");

  r = await s.run(["role", "worker"]);
  assert.equal(r.stdout, "# Worker\nDo it.\n");
});

test("plan:RG-2-10 every error code maps to its exit code and stderr form", async (t) => {
  /** @type {Record<string, any>} */
  const routes = {};
  const s = await setup(t, { routes });
  for (const [code, row] of Object.entries(REGISTRY.errors)) {
    routes["job.show"] = errorReply(code, `Failed with ${code}.`, {
      errors: [{ path: "/id", message: "is bad" }],
    });
    const r = await s.run(["job", "show", "node22"]);
    assert.equal(r.code, row.exit, code);
    assert.equal(
      r.stderr,
      `plexus: ${code}: Failed with ${code}.\n  /id: is bad\n`,
    );
    assert.equal(r.stdout, "");
  }
});

test("plan:RG-2-11 usage errors exit 2 before any request", async (t) => {
  const s = await setup(t);
  for (const argv of [
    ["job", "show"],
    ["job", "list", "--limit", "0"],
    ["job", "list", "--bogus"],
    ["nothing", "here"],
    ["job", "move", "node22", "sideways"],
  ]) {
    const r = await s.run(argv);
    assert.equal(r.code, 2, argv.join(" "));
    assert.match(r.stderr, /^plexus: usage: /);
  }
  const r = await s.run(["--json", "job", "show"]);
  assert.equal(r.code, 2);
  const env = JSON.parse(r.stdout);
  assert.equal(env.error.code, "usage");
  assert.equal(env.error.details.errors[0].path, "/id");
  assert.equal(s.requests.length, 0);
});

test("plan:RG-2-12 help and version come from the registry", async (t) => {
  const s = await setup(t);
  let r = await s.run(["help"]);
  assert.equal(r.code, 0);
  for (const group of /** @type {string[]} */ (
    /** @type {unknown} */ (REGISTRY.groups)
  )) {
    assert.match(r.stdout, new RegExp(`^${group}`, "m"));
  }
  for (const c of REGISTRY.commands.filter((x) =>
    x.transport.includes("cli"),
  )) {
    assert.ok(r.stdout.includes(`plexus ${c.cli}`), c.cli);
    assert.ok(r.stdout.includes(c.summary), c.name);
  }
  r = await s.run(["job", "move", "--help"]);
  assert.equal(r.code, 0);
  const move = REGISTRY.commands.find((c) => c.name === "job.move");
  assert.ok(move);
  assert.ok(r.stdout.includes(move.summary));
  assert.ok(r.stdout.includes("plexus job move <id> <status>"));
  assert.match(r.stdout, /--waiting-on/);
  assert.match(r.stdout, /effect: local/);
  assert.match(r.stdout, /callers: agent, user/);

  r = await s.run(["--version"]);
  assert.equal(r.code, 0);
  assert.equal(r.stdout, `plexus ${VERSION} api ${REGISTRY.api}\n`);
  assert.equal(s.requests.length, 0);
});

test("plan:RG-2-13 doctor exits 9 on a failing finding; --check sets strict", async (t) => {
  /** @type {any[]} */
  let findings = [];
  const s = await setup(t, {
    routes: {
      "doctor.run": (body) =>
        okReply({
          ok: !findings.some(
            (f) =>
              f.severity === "error" || (body.strict && f.severity === "warn"),
          ),
          findings,
        }),
    },
  });
  findings = [
    {
      check: "backup",
      severity: "warn",
      message: "No backup",
      fix: "plexus backup",
    },
  ];
  let r = await s.run(["doctor"]);
  assert.equal(r.code, 0);
  r = await s.run(["doctor", "--check"]);
  assert.equal(r.code, 9);
  assert.deepEqual(s.apiRequests().at(-1)?.body, { strict: true });
  findings = [
    { check: "git", severity: "error", message: "Broken", fix: null },
  ];
  r = await s.run(["doctor"]);
  assert.equal(r.code, 9);
});

test("plan:RG-2-14 client-only commands run without the server", async (t) => {
  const s = await setup(t, { server: false });
  /** @type {any[]} */
  const seen = [];
  const r = await s.run(["init", "--yes", "--data", "/tmp/px"], {
    clientCommands: {
      /** @param {any} input */
      init: async (input) => {
        seen.push(input);
        return 0;
      },
    },
  });
  assert.equal(r.code, 0);
  assert.deepEqual(seen, [{ yes: true, data: "/tmp/px" }]);

  // Not built yet: named, `internal`.
  const stub = await s.run(["restore", "/tmp/px-backup"], {
    clientCommands: {},
  });
  assert.equal(stub.code, 1);
  assert.match(stub.stderr, /^plexus: internal: .*restore/);
});

test("plan:RG-2-15 a server version that differs warns once and proceeds", async (t) => {
  const s = await setup(t, {
    health: { version: "9.9.9" },
    routes: { "job.list": okReply({ items: [], next_cursor: null }) },
  });
  const r = await s.run(["job", "list"]);
  assert.equal(r.code, 0);
  assert.equal(r.stderr.split("\n").filter(Boolean).length, 1);
  assert.match(r.stderr, /9\.9\.9/);
  const q = await s.run(["job", "list", "--quiet"]);
  assert.equal(q.stderr, "");
});
