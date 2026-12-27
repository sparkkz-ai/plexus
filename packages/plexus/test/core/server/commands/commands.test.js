import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import {
  decodeCursor,
  loadRegistry,
  NOT_IMPLEMENTED,
} from "../../../../src/core/registry/index.js";
import { knownSecrets } from "../../../../src/core/secrets/index.js";
import {
  createServerCommands,
  createServerLog,
  logPath,
  openerFor,
  SERVER_COMMANDS,
} from "../../../../src/core/server/commands/index.js";
import {
  createHandlers,
  IMPLEMENTED,
} from "../../../../src/core/server/handlers.js";
import { openStateDb } from "../../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../../helpers/index.js";
import {
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
  waitFor,
} from "../harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const SESSION = "01JQ9C0000000000000SESS0AB";

/**
 * POSTs a command to a running server with the user token.
 * @param {number} port
 * @param {string} name
 * @param {Record<string, unknown>} [body]
 * @returns {Promise<any>}
 */
function post(port, name, body = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: `/api/cmd/${name}`,
        headers: {
          authorization: `Bearer ${USER_TOKEN}`,
          "content-type": "application/json",
          "x-plexus-client": "tray",
        },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          raw += c;
        });
        res.on("end", () => resolve(JSON.parse(raw)));
      },
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

/**
 * A state database and the server commands over it.
 * @param {import("node:test").TestContext} t
 */
async function openCommands(t) {
  const folders = await createTempFolders();
  const clock = createClock("2027-03-03T10:45:12.000Z");
  const ids = createIdGenerator({ clock });
  const state = openStateDb({
    dbPath: path.join(folders.dataDir, ".plexus", "state.db"),
    clock,
    idGenerator: ids,
  });
  t.after(async () => {
    await state.close();
    await folders.cleanup();
  });
  /** @type {string[][]} */
  const opened = [];
  const commands = createServerCommands({
    stop: async () => 0,
    respawn: () => {},
    state,
    dataDir: folders.dataDir,
    configDir: folders.configDir,
    platform: "linux",
    execFile: async (file, args) => {
      opened.push([file, ...args]);
      return { stdout: "" };
    },
  });
  return { ...folders, clock, state, commands, opened };
}

/**
 * @param {any} handler
 * @param {Record<string, unknown>} args
 * @param {{ limit?: number, after?: (string | number)[] | null }} [page]
 */
function call(handler, args, page) {
  return handler(args, {
    caller: { credential: "user" },
    actor: "user",
    page: page ? { limit: page.limit ?? 50, after: page.after ?? null } : null,
  });
}

/**
 * @param {() => unknown} fn
 * @param {string} code
 */
async function rejectsWith(fn, code) {
  await assert.rejects(
    async () => fn(),
    (/** @type {any} */ err) => err.code === code,
  );
}

/** @param {{ items: { rev: number }[] }} page */
const revs = (page) => page.items.map((e) => e.rev);

test("plan:SV-6-1 the server commands are wired, not stubs", OPTS, () => {
  assert.deepEqual([...SERVER_COMMANDS].sort(), [
    "event.list",
    "file.open",
    "server.restart",
    "server.stop",
  ]);
  for (const name of SERVER_COMMANDS) {
    assert.ok(IMPLEMENTED.includes(name), name);
    assert.ok(!NOT_IMPLEMENTED.includes(name), name);
  }
  const table = createHandlers({
    registry: loadRegistry(),
    supervisor: /** @type {any} */ ({}),
    packages: {},
    server: /** @type {any} */ ({
      stop: async () => 0,
      respawn: () => {},
      state: null,
      dataDir: ".",
      configDir: ".",
    }),
  });
  for (const name of SERVER_COMMANDS) {
    assert.equal(typeof table[name], "function", name);
  }
});

test(
  "plan:SV-6-2 event.list pages events in rev order with filters",
  OPTS,
  async (t) => {
    const c = await openCommands(t);
    const rows = [
      ["job.create", "user", "node22", null],
      ["action.state", `session:${SESSION}`, "node22", SESSION],
      ["job.create", "server", "other", null],
      ["action.state", "user", "other", null],
    ];
    await c.state.writeTransaction((tx) => {
      const insert = tx.db.prepare(
        "INSERT INTO events (id, ts, type, actor, job, run, session, data) VALUES (?, ?, ?, ?, ?, NULL, ?, '{}')",
      );
      rows.forEach(([type, actor, job, session], i) => {
        insert.run(
          `01JQ9D000000000000000000${i}A`,
          c.clock.nowMs(),
          type,
          actor,
          job,
          session,
        );
      });
    });
    const list = c.commands["event.list"];

    const all = await call(list, {}, {});
    assert.deepEqual(revs(all), [1, 2, 3, 4]);
    assert.equal(all.next_cursor, null);
    const second = all.items[1];
    assert.deepEqual(Object.keys(second).sort(), [
      "actor",
      "data",
      "id",
      "job",
      "rev",
      "run",
      "session",
      "ts",
      "type",
    ]);
    assert.equal(second.ts, "2027-03-03T10:45:12+00:00");
    assert.deepEqual(second.actor, { credential: "agent", session: SESSION });
    assert.deepEqual(all.items[0].actor, { credential: "user" });
    assert.deepEqual(all.items[2].actor, { credential: "server" });
    assert.equal(second.run, null);
    assert.equal(second.session, SESSION);
    assert.deepEqual(second.data, {});

    assert.deepEqual(revs(await call(list, { job: "node22" }, {})), [1, 2]);
    assert.deepEqual(revs(await call(list, { after_rev: 2 }, {})), [3, 4]);
    assert.deepEqual(
      revs(await call(list, { type: "job.create" }, {})),
      [1, 3],
    );
    assert.deepEqual(revs(await call(list, { type: "action." }, {})), [2, 4]);
    const short = SESSION.slice(-8).toLowerCase();
    assert.deepEqual(revs(await call(list, { session: short }, {})), [2]);
    assert.deepEqual(revs(await call(list, { session: SESSION }, {})), [2]);

    const p1 = await call(list, {}, { limit: 3 });
    assert.deepEqual(revs(p1), [1, 2, 3]);
    const key = decodeCursor("event.list", p1.next_cursor);
    assert.ok(key);
    const p2 = await call(list, {}, { limit: 3, after: key });
    assert.deepEqual(revs(p2), [4]);
    assert.equal(p2.next_cursor, null);
  },
);

test(
  "plan:SV-6-3 file.open opens a tracked file with the OS opener",
  OPTS,
  async (t) => {
    const c = await openCommands(t);
    const rel = "jobs/node22/job.md";
    const abs = path.join(c.dataDir, "jobs", "node22", "job.md");
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, "x\n");
    await fs.writeFile(path.join(c.configDir, "plexus.yaml"), "x: 1\n");
    const attachment = path.join(
      c.dataDir,
      "jobs",
      "node22",
      "runs",
      "1",
      "attachments",
      "log.txt",
    );
    await fs.mkdir(path.dirname(attachment), { recursive: true });
    await fs.writeFile(attachment, "x\n");
    const open = c.commands["file.open"];

    assert.deepEqual(await call(open, { path: rel }), { path: abs });
    assert.deepEqual(c.opened, [["xdg-open", abs]]);
    assert.deepEqual(
      await call(open, { path: "plexus.yaml", folder: "config" }),
      { path: path.join(c.configDir, "plexus.yaml") },
    );

    await rejectsWith(
      () => call(open, { path: "jobs/node22/missing.md" }),
      "not_found",
    );
    for (const bad of [
      "../outside.md",
      "jobs/../../outside.md",
      path.join(c.dataDir, "jobs", "node22", "job.md"),
      ".plexus/state.db",
      ".git/config",
      "jobs/node22/runs/1/attachments/log.txt",
      "jobs/node22",
    ]) {
      await rejectsWith(() => call(open, { path: bad }), "invalid");
    }
    assert.equal(c.opened.length, 2);

    assert.deepEqual(openerFor("darwin", abs), ["open", [abs]]);
    assert.deepEqual(openerFor("linux", abs), ["xdg-open", [abs]]);
    const [file, args] = openerFor("win32", abs);
    assert.match(file, /^rundll32(\.exe)?$/i);
    assert.equal(args.at(-1), abs);
  },
);

test(
  "plan:SV-6-4 server.stop answers, then shuts the server down",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const server = await h.start();
    const reply = await post(server.port, "server.stop");
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.result, { stopping: true });
    assert.equal(await server.done, 0);
    assert.equal(await h.exists(".plexus/server.json"), false);
    assert.equal(await h.exists(".plexus/server.lock"), false);
  },
);

test(
  "plan:SV-6-5 server.restart stops, then starts a new server process",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const lock = path.join(h.dataDir, ".plexus", "server.lock");
    /** @type {boolean[]} */
    const lockAtRespawn = [];
    const server = await h.start({
      respawn: () => {
        lockAtRespawn.push(existsSync(lock));
      },
    });
    const reply = await post(server.port, "server.restart");
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.result, { restarting: true });
    assert.equal(await server.done, 0);
    await waitFor(() => lockAtRespawn.length === 1, "respawn");
    assert.deepEqual(lockAtRespawn, [false]);
  },
);

test(
  "plan:SV-6-6 server logs are JSON lines with known secrets redacted",
  OPTS,
  async (t) => {
    const folders = await createTempFolders(t);
    const clock = createClock("2027-03-03T23:59:59.000Z");
    const log = createServerLog({ dataDir: folders.dataDir, clock });
    const secret = "s3cret-value-for-sv6-log-test";
    knownSecrets.add(secret);
    log(`token ${secret} seen`);
    log("plugin failed", new Error(`bad ${secret}`));
    clock.advance(1000);
    log("next day");

    const file = logPath(folders.dataDir, Date.parse("2027-03-03T12:00:00Z"));
    assert.equal(
      file,
      path.join(folders.dataDir, ".plexus", "logs", "server-2027-03-03.log"),
    );
    const text = await fs.readFile(file, "utf8");
    assert.doesNotMatch(text, new RegExp(secret));
    const lines = text.split("\n");
    assert.equal(lines.pop(), "");
    assert.equal(lines.length, 2);
    const [first, second] = lines.map((l) => JSON.parse(l));
    assert.deepEqual(first, {
      ts: "2027-03-03T23:59:59+00:00",
      level: "info",
      msg: "token [redacted] seen",
    });
    assert.equal(second.level, "error");
    assert.equal(second.msg, "plugin failed");
    assert.equal(second.error, "bad [redacted]");
    const next = await fs.readFile(
      path.join(folders.dataDir, ".plexus", "logs", "server-2027-03-04.log"),
      "utf8",
    );
    assert.equal(JSON.parse(next).msg, "next day");
  },
);
