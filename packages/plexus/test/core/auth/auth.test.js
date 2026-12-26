import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import {
  hashesEqual,
  mintToken,
  PREFIX,
  sha256Hex,
} from "../../../src/core/auth/tokens.js";
import { actorOf } from "../../../src/core/registry/index.js";
import { USER_TOKEN } from "../../../src/core/secrets/index.js";
import { skipOn } from "../../helpers/index.js";
import { LOADED } from "../registry/harness.js";
import { openServerHarness } from "../server/harness.js";
import {
  countingBytes,
  memorySecrets,
  OPTS,
  openAuthHarness,
  UNKNOWN_AGENT,
} from "./harness.js";

/** Random bytes of one fill value, distinct from the harness's. @param {number} fill */
const fixedBytes = (fill) => (/** @type {number} */ n) => Buffer.alloc(n, fill);
const FORMAT = /^px[aur]_[A-Za-z0-9_-]{43}$/;
const COMMANDS = LOADED.list().filter((c) => c.effect !== "client");

/** @param {string} dataDir */
async function fileToken(dataDir) {
  return (
    await fs.readFile(path.join(dataDir, ".plexus", "agent.token"), "utf8")
  ).trim();
}

/**
 * @param {any} res
 * @param {number} status
 */
function refused(res, status) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, "forbidden");
  assert.equal(res.status, status, `${res.error.command}: ${res.status}`);
}

/**
 * Asserts that none of `secrets` appears in the logs, events or `extra`.
 * @param {any} h
 * @param {string[]} secrets
 * @param {unknown[]} [extra]
 */
function leaksNone(h, secrets, extra = []) {
  const text = JSON.stringify([
    h.events(),
    h.logged.map((/** @type {any} */ l) => [l.message, String(l.error)]),
    extra,
  ]);
  for (const s of secrets) assert.ok(!text.includes(s), "a token leaked");
}

test("plan:SV-2-1 tokens have the spec's prefixes and 43 base64url characters; hashes compare in constant time", () => {
  assert.deepEqual(
    { ...PREFIX },
    { agent: "pxa_", user: "pxu_", reviewer: "pxr_" },
  );
  const bytes = countingBytes();
  for (const prefix of Object.values(PREFIX)) {
    const token = mintToken(prefix, bytes);
    assert.match(token, FORMAT);
    assert.ok(token.startsWith(prefix));
  }
  assert.notEqual(
    mintToken(PREFIX.agent, bytes),
    mintToken(PREFIX.agent, bytes),
  );
  const h = sha256Hex("pxa_x");
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.equal(hashesEqual(h, sha256Hex("pxa_x")), true);
  assert.equal(hashesEqual(h, sha256Hex("pxa_y")), false);
  assert.equal(hashesEqual(h, "abc"), false);
  assert.equal(hashesEqual(h, null), false);
});

skipOn(
  "win32",
  "plan:SV-2-2 start-up writes the agent file token owner-only and keeps an existing one",
  OPTS,
  async (/** @type {any} */ t) => {
    const h = await openAuthHarness(t);
    const file = path.join(h.w.dataDir, ".plexus", "agent.token");
    const text = await fs.readFile(file, "utf8");
    assert.match(text, /^pxa_[A-Za-z0-9_-]{43}\n$/);
    assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
    await h.auth.ensureAgentToken();
    assert.equal(await fs.readFile(file, "utf8"), text);
  },
);

test(
  "plan:SV-2-3 on Windows the agent file token gets an owner-only ACL for the user's SID, with no token on a command line",
  OPTS,
  async (t) => {
    /** @type {{ file: string, args: string[] }[]} */
    const calls = [];
    const sid = "S-1-5-21-1111-2222-3333-1001";
    const h = await openAuthHarness(t, {
      platform: "win32",
      async execFile(file, args) {
        const name = path.win32.basename(file);
        calls.push({ file: name, args });
        if (name === "whoami.exe") {
          return { stdout: `"host\\user","${sid}"\r\n` };
        }
        return { stdout: "" };
      },
    });
    const first = await fileToken(h.w.dataDir);
    h.secrets.items.set(USER_TOKEN, mintToken(PREFIX.user, fixedBytes(101)));
    const res = await h.call(
      "auth.rotate",
      { credential: "agent" },
      { token: /** @type {string} */ (h.secrets.items.get(USER_TOKEN)) },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    const second = await fileToken(h.w.dataDir);
    const icacls = calls.filter((c) => c.file === "icacls.exe");
    assert.equal(icacls.length, 2, "one ACL per file written");
    for (const c of icacls) {
      assert.equal(path.dirname(c.args[0]), path.join(h.w.dataDir, ".plexus"));
      assert.deepEqual(c.args.slice(1), [
        "/inheritance:r",
        "/grant:r",
        `*${sid}:(F)`,
      ]);
    }
    const argv = JSON.stringify(calls);
    assert.ok(!argv.includes(first) && !argv.includes(second));
  },
);

test(
  "api:C1 agent and session S call each user and review command: forbidden, no state change",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const file = await fileToken(h.w.dataDir);
    const session = mintToken(PREFIX.agent, fixedBytes(102));
    h.addSession({ token: session, role: "orchestrator" });
    const before = h.events().length;
    const names = COMMANDS.filter(
      (c) => c.effect === "user" || c.effect === "review",
    ).map((c) => c.name);
    assert.ok(
      names.includes("auth.rotate") && names.includes("outbox.approve"),
    );
    for (const token of [file, session]) {
      for (const name of names) refused(await h.call(name, {}, { token }), 403);
    }
    assert.equal(h.events().length, before);
    assert.equal(await fileToken(h.w.dataDir), file);
  },
);

test(
  "api:C2 a reviewer calls each local command and policy.set: forbidden",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const token = mintToken(PREFIX.reviewer, fixedBytes(103));
    h.addSession({ token, role: "reviewer" });
    const who = await h.call("auth.whoami", {}, { token });
    assert.equal(who.ok, true, JSON.stringify(who));
    assert.equal(who.result.credential, "reviewer");
    const names = COMMANDS.filter((c) => c.effect === "local").map(
      (c) => c.name,
    );
    assert.ok(names.length > 0);
    for (const name of [...names, "policy.set"]) {
      refused(await h.call(name, {}, { token }), 403);
    }
  },
);

test(
  "plan:SV-2-4 auth.whoami names the caller from the credential alone",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const user = mintToken(PREFIX.user, fixedBytes(104));
    h.secrets.items.set(USER_TOKEN, user);
    const session = mintToken(PREFIX.agent, () => Buffer.alloc(32, 9));
    const id = h.addSession({ token: session, role: "worker" });
    const cases = [
      [
        { token: user, client: "tray" },
        { credential: "user", session: null, client: "tray" },
      ],
      [
        { token: await fileToken(h.w.dataDir), client: "cli" },
        { credential: "agent", session: null, client: "cli" },
      ],
    ];
    for (const [cred, expected] of cases) {
      const res = await h.call("auth.whoami", {}, /** @type {any} */ (cred));
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.deepEqual(res.result, expected);
    }
    const res = await h.call(
      "auth.whoami",
      {},
      { token: session, client: "mcp" },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.credential, "agent");
    assert.equal(res.result.client, "mcp");
    assert.equal(res.result.session.id, id);
    assert.equal(res.result.session.role, "worker");
  },
);

test(
  "api:C4 a bearer token with a known prefix that matches nothing is refused 401",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    h.secrets.items.set(USER_TOKEN, mintToken(PREFIX.user, fixedBytes(105)));
    const tokens = [
      UNKNOWN_AGENT,
      `pxu_${"Z".repeat(43)}`,
      `pxr_${"Z".repeat(43)}`,
      "not-a-token",
    ];
    for (const token of tokens) {
      refused(await h.call("job.list", {}, { token }), 401);
    }
    refused(await h.call("job.list", {}), 401);
  },
);

test(
  "plan:SV-2-5 a session token: refused 401 once its session ended, 403 while lost, and works again when live",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const token = mintToken(PREFIX.agent, fixedBytes(106));
    const id = h.addSession({ token, role: "worker" });
    assert.equal((await h.call("auth.whoami", {}, { token })).ok, true);
    h.setState(id, "lost");
    refused(await h.call("auth.whoami", {}, { token }), 403);
    h.setState(id, "live");
    assert.equal(
      (await h.call("auth.whoami", {}, { token })).result.session.id,
      id,
    );
    h.setState(id, "ended");
    refused(await h.call("auth.whoami", {}, { token }), 401);
  },
);

test(
  "plan:SV-2-6 SCR-050: a reviewer token whose session is not starting or live is refused",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const token = mintToken(PREFIX.reviewer, fixedBytes(107));
    const id = h.addSession({ token, role: "reviewer", state: "starting" });
    assert.equal((await h.call("auth.whoami", {}, { token })).ok, true);
    h.setState(id, "lost");
    refused(await h.call("auth.whoami", {}, { token }), 403);
    // A reviewer token is not an agent token, nor the reverse.
    const agent = `pxa_${token.slice(4)}`;
    refused(await h.call("auth.whoami", {}, { token: agent }), 401);
  },
);

test("plan:SV-2-7 SCR-049: events caused with the agent file token have actor agent", () => {
  assert.equal(actorOf({ credential: "agent", client: "cli" }), "agent");
  assert.equal(
    actorOf({
      credential: "agent",
      session: "S",
      role: "worker",
      client: "cli",
    }),
    "session:S",
  );
  assert.equal(actorOf({ credential: "user", client: "tray" }), "user");
});

test(
  "behaviour:AUTH-06 rotating the agent file token refuses the old one and keeps session tokens",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const user = mintToken(PREFIX.user, fixedBytes(108));
    h.secrets.items.set(USER_TOKEN, user);
    const old = await fileToken(h.w.dataDir);
    const worker = mintToken(PREFIX.agent, () => Buffer.alloc(32, 200));
    const id = h.addSession({ token: worker, role: "worker" });
    assert.equal((await h.call("auth.whoami", {}, { token: old })).ok, true);

    h.w.clock.set("2027-03-03T10:50:00.000Z");
    const res = await h.call(
      "auth.rotate",
      { credential: "agent" },
      { token: user, client: "dashboard" },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.result, {
      credential: "agent",
      at: "2027-03-03T10:50:00+00:00",
    });
    const fresh = await fileToken(h.w.dataDir);
    assert.match(fresh, /^pxa_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(fresh, old);

    refused(await h.call("auth.whoami", {}, { token: old }), 401);
    const now = await h.call("auth.whoami", {}, { token: fresh });
    assert.equal(now.result.credential, "agent");
    assert.equal(now.result.session, null);
    assert.equal(
      (await h.call("auth.whoami", {}, { token: worker })).result.session.id,
      id,
    );

    const changed = h.events().filter((e) => e.type === "auth.changed");
    assert.deepEqual(changed, [
      {
        type: "auth.changed",
        actor: "user",
        data: { credential: "agent", op: "rotated" },
      },
    ]);
    leaksNone(h, [old, fresh, user, worker], [res]);
  },
);

test(
  "behaviour:AUTH-10 rotating the user token ends every browser session and refuses the old token",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const old = mintToken(PREFIX.user, fixedBytes(109));
    h.secrets.items.set(USER_TOKEN, old);
    const a = h.addBrowser("cookie-browser-a-0000000000000000000000000000");
    const b = h.addBrowser("cookie-browser-b-0000000000000000000000000000");
    for (const cookie of [a, b]) {
      const who = await h.call(
        "auth.whoami",
        {},
        { cookie, client: "dashboard" },
      );
      assert.equal(who.result.credential, "user", JSON.stringify(who));
    }

    const res = await h.call(
      "auth.rotate",
      { credential: "user" },
      { cookie: a, client: "dashboard" },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.result.credential, "user");
    const fresh = /** @type {string} */ (h.secrets.items.get(USER_TOKEN));
    assert.match(fresh, /^pxu_[A-Za-z0-9_-]{43}$/);
    assert.notEqual(fresh, old);

    for (const cookie of [a, b]) {
      refused(await h.call("auth.whoami", {}, { cookie }), 401);
    }
    refused(await h.call("auth.whoami", {}, { token: old }), 401);
    assert.equal(
      (await h.call("auth.whoami", {}, { token: fresh })).result.credential,
      "user",
    );
    assert.equal(h.w.all("SELECT * FROM browser_sessions").length, 0);
    const changed = h.events().filter((e) => e.type === "auth.changed");
    assert.deepEqual(
      changed.map((e) => e.data),
      [{ credential: "user", op: "rotated" }],
    );
    leaksNone(h, [old, fresh, a, b], [res]);
  },
);

test(
  "plan:SV-2-8 auth.signOut ends the calling browser's session, or every one with all",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const user = mintToken(PREFIX.user, fixedBytes(110));
    h.secrets.items.set(USER_TOKEN, user);
    const a = h.addBrowser("cookie-browser-a-0000000000000000000000000000");
    const b = h.addBrowser("cookie-browser-b-0000000000000000000000000000");
    const c = h.addBrowser("cookie-browser-c-0000000000000000000000000000");

    const one = await h.call("auth.signOut", {}, { cookie: a });
    assert.deepEqual(one.result, { signed_out: 1 });
    refused(await h.call("auth.whoami", {}, { cookie: a }), 401);
    assert.equal((await h.call("auth.whoami", {}, { cookie: b })).ok, true);

    const none = await h.call("auth.signOut", {}, { token: user });
    assert.deepEqual(none.result, { signed_out: 0 });

    const all = await h.call("auth.signOut", { all: true }, { token: user });
    assert.deepEqual(all.result, { signed_out: 2 });
    for (const cookie of [b, c]) {
      refused(await h.call("auth.whoami", {}, { cookie }), 401);
    }
    assert.equal((await h.call("auth.whoami", {}, { token: user })).ok, true);
    assert.deepEqual(
      h
        .events()
        .filter((e) => e.type === "auth.changed")
        .map((e) => e.data),
      [
        { credential: "user", op: "signed_out", count: 1 },
        { credential: "user", op: "signed_out", count: 0 },
        { credential: "user", op: "signed_out", count: 2 },
      ],
    );
    leaksNone(h, [user, a, b, c]);
  },
);

test(
  "plan:SV-2-9 without a user token in the secret store every pxu_ token is refused",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    refused(
      await h.call(
        "auth.whoami",
        {},
        { token: mintToken(PREFIX.user, fixedBytes(111)) },
      ),
      401,
    );
  },
);

test(
  "api:C3 the server refuses a request with no credential 401, and the real credential source serves the file token across a restart",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const secrets = memorySecrets();
    const extra = { credentials: undefined, secrets };
    let server = await h.start(extra);
    const url = (/** @type {string} */ p) =>
      `http://127.0.0.1:${server.port}${p}`;
    /** @param {string} p @param {Record<string, string>} [headers] */
    const get = async (p, headers = {}) => {
      const res = await fetch(url(p), {
        headers: { "x-plexus-client": "cli", ...headers },
      });
      return { status: res.status, body: await res.json() };
    };

    const none = await get("/api/q/job.list");
    assert.equal(none.status, 401);
    assert.equal(none.body.error.code, "forbidden");
    const unknown = await get("/api/q/job.list", {
      authorization: `Bearer ${UNKNOWN_AGENT}`,
    });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.error.code, "forbidden");

    const file = await fileToken(h.dataDir);
    assert.match(file, /^pxa_[A-Za-z0-9_-]{43}$/);
    const session = mintToken(PREFIX.agent, () => Buffer.alloc(32, 77));
    const id = h.ids.next();
    await h.db((db) =>
      db
        .prepare(
          `INSERT INTO sessions (id, role, name, host, runtime, report_to, credential, token_sha256, state, created_at)
         VALUES (?, 'orchestrator', 'o', 'host-fake', 'runtime-fake', 'user', 'agent', ?, 'live', 1)`,
        )
        .run(id, sha256Hex(session)),
    );
    /** @param {string} token */
    const whoami = async (token) =>
      (await get("/api/q/auth.whoami", { authorization: `Bearer ${token}` }))
        .body;
    assert.deepEqual((await whoami(file)).result, {
      credential: "agent",
      session: null,
      client: "cli",
    });
    assert.equal((await whoami(session)).result.session.id, id);

    await server.close();
    server = await h.start(extra);
    assert.equal(await fileToken(h.dataDir), file);
    assert.equal((await whoami(file)).result.credential, "agent");
    assert.equal((await whoami(session)).result.session.id, id);
    const logs = JSON.stringify(
      h.logged.map((l) => [l.message, String(l.error)]),
    );
    assert.ok(!logs.includes(file) && !logs.includes(session));
  },
);
