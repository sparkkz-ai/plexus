import assert from "node:assert/strict";
import test from "node:test";
import {
  createRedactor,
  createRunProcess,
  createSecretStore,
  envName,
  knownSecrets,
  SECRET_COMMANDS,
  secretAccount,
  USER_TOKEN,
} from "../../../src/core/secrets/index.js";
import { onlyOn } from "../../helpers/index.js";
import {
  createFakeRunner,
  OPTS,
  openSecretsHarness,
  storedFor,
} from "./harness.js";

const BACKEND_OF = Object.freeze({
  darwin: "keychain",
  win32: "wincred",
  linux: "secret-service",
});
/** @type {("darwin" | "win32" | "linux")[]} */
const PLATFORMS = ["darwin", "win32", "linux"];

const USER_VALUE = `pxu_${"Ab0-_".repeat(8)}xyz`;
const MULTI_VALUE = "-----BEGIN KEY-----\nline 2 é 🙂\r\n\tend ";
const BIG_VALUE = "🙂".repeat(16384);
const REAL_STORE_CALL_MS = 90000;
/** The contract makes about 30 store calls; Windows runs each in its own PowerShell. */
const REAL_STORE_OPTS = { timeout: 240000 };

/**
 * A store on `platform` over the process runner double.
 * @param {"darwin" | "win32" | "linux"} platform
 * @param {Record<string, string>} [env]
 */
function fakeStore(platform, env = {}) {
  const fake = createFakeRunner();
  const redactor = createRedactor();
  const store = createSecretStore({
    platform,
    env,
    service: "plexus",
    run: fake.run,
    redactor,
  });
  return { fake, store, redactor };
}

/** @param {string} value */
function encodings(value) {
  const bytes = Buffer.from(value, "utf8");
  return [value, bytes.toString("hex"), bytes.toString("base64")];
}

/**
 * The backend contract against the real OS store, under a test-only service.
 * @param {import("node:test").TestContext} t
 * @param {"darwin" | "win32" | "linux"} platform
 */
async function backendContract(t, platform) {
  const service = `plexus-test-${process.pid}-${platform}`;
  // Each call starts a PowerShell that compiles P/Invoke code. On a busy CI
  // runner the first call can pass the 20 s production limit and read as a
  // refusing store, so the real-store contract allows a call 90 s.
  const store = createSecretStore({
    platform,
    service,
    run: createRunProcess(REAL_STORE_CALL_MS),
    redactor: createRedactor(),
  });
  const accounts = [
    USER_TOKEN,
    secretAccount("plain"),
    secretAccount("multi"),
    secretAccount("big"),
  ];
  t.after(async () => {
    for (const a of accounts) await store.delete(a).catch(() => {});
  });
  assert.equal(store.backend, BACKEND_OF[platform]);
  if (platform === "linux") {
    const where = await store
      .status(secretAccount("plain"))
      .catch((/** @type {any} */ err) => err);
    if (
      where instanceof Error
        ? /** @type {any} */ (where).code === "unavailable"
        : where.backend === "env"
    ) {
      t.skip("no Secret Service on this machine");
      return;
    }
  }
  assert.equal(await store.get(secretAccount("plain")), null);
  assert.equal(await store.has(secretAccount("plain")), false);

  await store.set(USER_TOKEN, USER_VALUE);
  assert.equal(await store.get(USER_TOKEN), USER_VALUE);
  assert.equal(await store.has(USER_TOKEN), true);

  await store.set(secretAccount("plain"), "first");
  await store.set(secretAccount("plain"), "second");
  assert.equal(await store.get(secretAccount("plain")), "second");
  assert.deepEqual(await store.status(secretAccount("plain")), {
    present: true,
    backend: BACKEND_OF[platform],
  });

  await store.set(secretAccount("multi"), MULTI_VALUE);
  assert.equal(await store.get(secretAccount("multi")), MULTI_VALUE);

  await store.set(secretAccount("big"), BIG_VALUE);
  assert.equal(await store.get(secretAccount("big")), BIG_VALUE);
  await store.set(secretAccount("big"), "small");
  assert.equal(await store.get(secretAccount("big")), "small");

  for (const a of accounts) {
    await store.delete(a);
    assert.equal(await store.get(a), null);
    assert.equal(await store.has(a), false);
    await store.delete(a);
  }
}

onlyOn(
  "darwin",
  "plan:SV-3-1 keychain backend contract on the login keychain",
  REAL_STORE_OPTS,
  (t) => backendContract(t, "darwin"),
);

onlyOn(
  "win32",
  "plan:SV-3-2 wincred backend contract on Credential Manager",
  REAL_STORE_OPTS,
  (t) => backendContract(t, "win32"),
);

onlyOn(
  "linux",
  "plan:SV-3-3 secret-service backend contract, skipped where the store is absent",
  REAL_STORE_OPTS,
  (t) => backendContract(t, "linux"),
);

test("plan:SV-3-4 no secret value reaches any command line", OPTS, async () => {
  for (const platform of PLATFORMS) {
    const { fake, store } = fakeStore(platform, { PSModulePath: "C:\\pwsh7" });
    await store.set(USER_TOKEN, USER_VALUE);
    await store.set(secretAccount("multi"), MULTI_VALUE);
    await store.set(secretAccount("big"), BIG_VALUE);
    assert.equal(await store.get(USER_TOKEN), USER_VALUE);
    assert.equal(await store.get(secretAccount("multi")), MULTI_VALUE);
    assert.equal(await store.get(secretAccount("big")), BIG_VALUE);
    await store.delete(secretAccount("big"));

    const secrets = [USER_VALUE, MULTI_VALUE, BIG_VALUE].flatMap(encodings);
    const stored = [...fake.items.values()].flatMap(encodings);
    assert.ok(fake.calls.length > 0);
    for (const call of fake.calls) {
      const argv = [call.file, ...call.args].join("\n");
      for (const s of [...secrets, ...stored]) {
        assert.ok(!argv.includes(s), `${platform}: value in argv`);
      }
      for (const v of Object.values(call.env)) {
        for (const s of secrets) assert.notEqual(v, s);
      }
    }
    // Every value went in on stdin instead.
    assert.ok(fake.calls.some((c) => c.input.length > 0));
    if (platform === "win32") {
      for (const c of fake.calls) {
        assert.equal(c.file, "powershell.exe");
        assert.equal(c.env.PSModulePath, undefined);
      }
    }
  }
});

test(
  "plan:SV-3-5 values of any size round trip within each store's item limit",
  OPTS,
  async () => {
    for (const platform of PLATFORMS) {
      const { fake, store } = fakeStore(platform);
      const big = secretAccount("big");
      await store.set(big, BIG_VALUE);
      assert.equal(await store.get(big), BIG_VALUE, platform);
      if (platform !== "linux")
        assert.ok(storedFor(fake.items, big).length > 1);
      await store.set(big, "small");
      assert.equal(await store.get(big), "small");
      assert.equal(storedFor(fake.items, big).length, 1, platform);
      await store.set(big, BIG_VALUE);
      await store.delete(big);
      assert.deepEqual(storedFor(fake.items, big), [], platform);
      assert.equal(await store.get(big), null);

      // Values that look like the store's own framing come back unchanged.
      for (const v of ["pxb64:abc", "pxchunk:3", " ", "x", "a\nb"]) {
        await store.set(secretAccount("odd"), v);
        assert.equal(await store.get(secretAccount("odd")), v, platform);
      }
    }
  },
);

test(
  "plan:SV-3-6 integration secrets fall back to PLEXUS_SECRET_<NAME>; the user token never does",
  OPTS,
  async () => {
    assert.equal(envName("github_token"), "PLEXUS_SECRET_GITHUB_TOKEN");

    // No OS store: the environment is the backend.
    const absent = fakeStore("linux", {
      PLEXUS_SECRET_GITHUB_TOKEN: "env-value",
      PLEXUS_SECRET_USER_TOKEN: "not-the-user-token",
    });
    absent.fake.inject.absent = true;
    assert.equal(
      await absent.store.get(secretAccount("github_token")),
      "env-value",
    );
    assert.deepEqual(await absent.store.status(secretAccount("github_token")), {
      present: true,
      backend: "env",
    });
    assert.deepEqual(await absent.store.status(secretAccount("jira_token")), {
      present: false,
      backend: "env",
    });
    assert.equal(await absent.store.get(USER_TOKEN), null);
    await assert.rejects(absent.store.set(secretAccount("github_token"), "v"), {
      code: "unavailable",
    });
    await assert.rejects(absent.store.set(USER_TOKEN, USER_VALUE), {
      code: "unavailable",
    });

    // An OS store without the value: the environment fills in; the OS wins.
    const os = fakeStore("darwin", {
      PLEXUS_SECRET_A: "env-a",
      PLEXUS_SECRET_B: "env-b",
    });
    await os.store.set(secretAccount("b"), "os-b");
    assert.equal(await os.store.get(secretAccount("a")), "env-a");
    assert.equal(await os.store.get(secretAccount("b")), "os-b");
    assert.deepEqual(await os.store.status(secretAccount("a")), {
      present: true,
      backend: "env",
    });
    assert.deepEqual(await os.store.status(secretAccount("b")), {
      present: true,
      backend: "keychain",
    });
    assert.deepEqual(await os.store.status(secretAccount("c")), {
      present: false,
      backend: "keychain",
    });
  },
);

test(
  "plan:SV-3-7 a refusing store fails unavailable without echoing the value",
  OPTS,
  async () => {
    for (const platform of PLATFORMS) {
      const { fake, store } = fakeStore(platform);
      fake.inject.refuse = true;
      const err = await store.set(secretAccount("x"), MULTI_VALUE).then(
        () => assert.fail("set succeeded"),
        (e) => e,
      );
      assert.equal(err.code, "unavailable", platform);
      const text = `${err.message} ${err.stack} ${JSON.stringify(err.details ?? {})}`;
      for (const s of encodings(MULTI_VALUE)) assert.ok(!text.includes(s));
      assert.ok(!text.includes("refused:"), "no store stderr in the error");
      await assert.rejects(store.get(USER_TOKEN), { code: "unavailable" });
    }
  },
);

test(
  "plan:SV-3-8 account names outside config.md section 7 are refused before any process runs",
  OPTS,
  async () => {
    const { fake, store } = fakeStore("darwin");
    for (const bad of [
      "secret:a b -X 41",
      "secret:Upper",
      "secret:9lead",
      `secret:${"a".repeat(65)}`,
      "secret:a#1",
      "other",
      "",
    ]) {
      await assert.rejects(store.set(bad, "v"), { code: "invalid" }, bad);
      await assert.rejects(store.get(bad), { code: "invalid" }, bad);
      await assert.rejects(store.delete(bad), { code: "invalid" }, bad);
    }
    assert.equal(fake.calls.length, 0);
    assert.equal(secretAccount("github_token"), "secret:github_token");
    assert.equal(USER_TOKEN, "user-token");
  },
);

test(
  "plan:SV-3-9 known secret values are redacted in every log line",
  OPTS,
  async () => {
    const { fake, store, redactor } = fakeStore("linux");
    await store.set(secretAccount("a"), "s3cr3t-value");
    fake.items.set("plexus|secret:b", "other-secret\nsecond-line");
    assert.equal(
      await store.get(secretAccount("b")),
      "other-secret\nsecond-line",
    );
    await store.set(secretAccount("short"), "abc");
    await store.set(secretAccount("long"), "abcdef");

    assert.equal(
      redactor.redact("token s3cr3t-value used"),
      "token [redacted] used",
    );
    assert.equal(
      redactor.redact("x abcdef y abc"),
      "x [redacted] y [redacted]",
    );
    // Each line of a multi-line value is a known value too, so a value
    // escaped or split across log text is still caught.
    assert.equal(
      redactor.redact('{"msg":"got other-secret\\nsecond-line"}'),
      '{"msg":"got [redacted]\\n[redacted]"}',
    );
    const line = redactor.line({
      ts: "2026-01-01T00:00:00Z",
      level: "info",
      msg: "read other-secret\nsecond-line",
      details: { list: ["s3cr3t-value"], n: 3 },
    });
    assert.equal(typeof line, "string");
    assert.ok(!line.includes("\n"));
    for (const s of ["s3cr3t-value", "other-secret", "second-line"]) {
      assert.ok(!line.includes(s), s);
    }
    assert.deepEqual(JSON.parse(line), {
      ts: "2026-01-01T00:00:00Z",
      level: "info",
      msg: "read [redacted]",
      details: { list: ["[redacted]"], n: 3 },
    });

    // A store made without a redactor registers values with the shared one
    // every log writer uses.
    const shared = createSecretStore({
      platform: "linux",
      env: {},
      run: createFakeRunner().run,
    });
    await shared.set(secretAccount("c"), "shared-secret-value");
    assert.equal(knownSecrets.redact("x shared-secret-value"), "x [redacted]");
  },
);

/** The secret commands over a store on a fake Secret Service. */
async function commandsHarness(t, packages) {
  const { fake, store } = fakeStore("linux");
  const h = await openSecretsHarness(t, { store, packages });
  return { ...h, fake, store };
}

test(
  "plan:SV-3-10 secret.list joins declared names with the store",
  OPTS,
  async (t) => {
    assert.deepEqual([...SECRET_COMMANDS].sort(), [
      "secret.delete",
      "secret.list",
      "secret.set",
    ]);
    const h = await commandsHarness(t, [
      { id: "pack-b", secrets: ["jira_token", "github_token"] },
      { id: "integration-github", secrets: ["github_token"] },
    ]);
    await h.store.set(secretAccount("github_token"), "gh-value-123");
    for (const who of /** @type {const} */ (["user", "agent"])) {
      const res = await h.call("secret.list", {}, who);
      assert.equal(res.ok, true, JSON.stringify(res));
      assert.deepEqual(res.result, {
        secrets: [
          {
            name: "github_token",
            declared_by: ["integration-github", "pack-b"],
            present: true,
            backend: "secret-service",
          },
          {
            name: "jira_token",
            declared_by: ["pack-b"],
            present: false,
            backend: "secret-service",
          },
        ],
      });
      assert.ok(!JSON.stringify(res).includes("gh-value-123"));
    }
  },
);

test(
  "plan:SV-3-11 secret.set stores the value, emits secret.changed with the name only, and restarts plugins",
  OPTS,
  async (t) => {
    const h = await commandsHarness(t, [
      { id: "integration-github", secrets: ["github_token"] },
    ]);
    const value = "ghp_set-value-456";
    const res = await h.call("secret.set", { name: "github_token", value });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.result, { name: "github_token", present: true });
    assert.equal(await h.store.get(secretAccount("github_token")), value);
    const events = h.events();
    assert.deepEqual(
      events.map((e) => [e.type, e.data]),
      [["secret.changed", { name: "github_token", op: "set" }]],
    );
    assert.deepEqual(h.restarted, ["github_token"]);
    const seen = JSON.stringify({
      res,
      events,
      logged: h.logged.map((l) => `${l.message} ${String(l.error)}`),
    });
    assert.ok(!seen.includes(value));

    const agent = await h.call(
      "secret.set",
      { name: "github_token", value },
      "agent",
    );
    assert.equal(agent.ok, false);
    assert.equal(agent.error.code, "forbidden");
  },
);

test(
  "plan:SV-3-12 secret.delete removes the value and emits secret.changed deleted",
  OPTS,
  async (t) => {
    const h = await commandsHarness(t, [
      { id: "integration-github", secrets: ["github_token"] },
    ]);
    await h.store.set(secretAccount("github_token"), "to-delete");
    const res = await h.call("secret.delete", { name: "github_token" });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(res.result, { name: "github_token", present: false });
    assert.equal(await h.store.get(secretAccount("github_token")), null);
    assert.deepEqual(
      h.events().map((e) => [e.type, e.data]),
      [["secret.changed", { name: "github_token", op: "deleted" }]],
    );
    assert.deepEqual(h.restarted, ["github_token"]);
    const again = await h.call("secret.delete", { name: "github_token" });
    assert.equal(again.ok, true);
    assert.deepEqual(again.result, { name: "github_token", present: false });
  },
);

test(
  "plan:SV-3-13 secret.set on a refusing store fails unavailable, changes nothing and logs no value",
  OPTS,
  async (t) => {
    const h = await commandsHarness(t, []);
    h.fake.inject.refuse = true;
    const value = "never-logged-789";
    const res = await h.call("secret.set", { name: "github_token", value });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "unavailable");
    assert.deepEqual(h.events(), []);
    assert.deepEqual(h.restarted, []);
    const logged = h.logged
      .map(
        (l) =>
          `${l.message} ${String(l.error)} ${/** @type {any} */ (l.error)?.stack}`,
      )
      .join("\n");
    assert.ok(!JSON.stringify(res).includes(value));
    assert.ok(!logged.includes(value));
  },
);
