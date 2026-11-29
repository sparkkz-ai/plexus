import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  commitFile,
  createClock,
  createIdGenerator,
  createMemorySecretStore,
  createTempFolders,
  gitLog,
  gitStatus,
  initGitRepo,
  isPlatformMatch,
  onlyOn,
  runGit,
  skipOn,
  startTestServer,
  withWindowsRetry,
} from "./index.js";

test("helper:platform-01 onlyOn executes test on matching platform", async () => {
  let executed = false;
  await onlyOn(process.platform, "inner platform test", () => {
    executed = true;
  });
  assert.equal(executed, true);
});

test("helper:platform-02 onlyOn skips test on non-matching platform", async () => {
  const dummyPlatform = process.platform === "win32" ? "darwin" : "win32";
  let executed = false;
  await onlyOn(dummyPlatform, "inner skipped platform test", () => {
    executed = true;
  });
  assert.equal(executed, false);
});

test("helper:platform-03 skipOn executes test on non-matching platform", async () => {
  const dummyPlatform = process.platform === "win32" ? "darwin" : "win32";
  let executed = false;
  await skipOn(dummyPlatform, "inner non-skipped platform test", () => {
    executed = true;
  });
  assert.equal(executed, true);
});

test("helper:platform-04 skipOn skips test on matching platform", async () => {
  let executed = false;
  await skipOn(process.platform, "inner skipped platform test", () => {
    executed = true;
  });
  assert.equal(executed, false);
});

test("helper:platform-05 isPlatformMatch matches string and array of platforms", () => {
  assert.equal(isPlatformMatch("win32", "win32"), true);
  assert.equal(isPlatformMatch("darwin", "win32"), false);
  assert.equal(isPlatformMatch(["darwin", "linux"], "linux"), true);
  assert.equal(isPlatformMatch(["darwin", "linux"], "win32"), false);
});

test("helper:clock-01 createClock defaults to 2026-01-01T00:00:00.000Z", () => {
  const clock = createClock();
  assert.equal(clock.toISOString(), "2026-01-01T00:00:00.000Z");
  assert.equal(clock.nowMs(), Date.parse("2026-01-01T00:00:00.000Z"));
  assert.equal(clock.now().getTime(), clock.nowMs());
});

test("helper:clock-02 createClock accepts custom initial ISO or ms timestamp", () => {
  const iso = "2026-06-15T12:30:00.000Z";
  const clockFromIso = createClock(iso);
  assert.equal(clockFromIso.toISOString(), iso);

  const ms = 1767225600000;
  const clockFromMs = createClock(ms);
  assert.equal(clockFromMs.nowMs(), ms);
});

test("helper:clock-03 nowMs returns integer ms and now returns equivalent Date", () => {
  const clock = createClock("2026-03-10T08:00:00.000Z");
  const ms = clock.nowMs();
  const date = clock.now();
  assert.equal(Number.isInteger(ms), true);
  assert.equal(date instanceof Date, true);
  assert.equal(date.getTime(), ms);
});

test("helper:clock-04 toISOString returns ISO 8601 string matching current time", () => {
  const clock = createClock("2026-11-29T10:00:00.000Z");
  assert.equal(clock.toISOString(), "2026-11-29T10:00:00.000Z");
});

test("helper:clock-05 advance advances clock deterministically", () => {
  const clock = createClock("2026-01-01T00:00:00.000Z");
  clock.advance(5000);
  assert.equal(clock.toISOString(), "2026-01-01T00:00:05.000Z");
  clock.advance(1500);
  assert.equal(clock.toISOString(), "2026-01-01T00:00:06.500Z");
});

test("helper:clock-06 set updates clock to specified ISO or ms", () => {
  const clock = createClock("2026-01-01T00:00:00.000Z");
  clock.set("2026-02-01T00:00:00.000Z");
  assert.equal(clock.toISOString(), "2026-02-01T00:00:00.000Z");
  clock.set(1772000000000);
  assert.equal(clock.nowMs(), 1772000000000);
});

test("helper:ids-01 createIdGenerator produces 26-char Crockford Base32 ULID matching schema", () => {
  const gen = createIdGenerator();
  const id = gen.next();
  assert.equal(id.length, 26);
  assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
});

test("helper:ids-02 generated IDs are monotonically increasing", () => {
  const gen = createIdGenerator();
  const id1 = gen.next();
  const id2 = gen.next();
  const id3 = gen.next();
  assert.equal(id1 < id2, true);
  assert.equal(id2 < id3, true);
});

test("helper:ids-03 peek returns next ID without consuming it", () => {
  const gen = createIdGenerator();
  const peeked = gen.peek();
  const next = gen.next();
  assert.equal(peeked, next);
});

test("helper:ids-04 reset resets generator counter to initial state", () => {
  const gen = createIdGenerator();
  const first = gen.next();
  gen.next();
  gen.reset();
  const afterReset = gen.next();
  assert.equal(first, afterReset);
});

test("helper:ids-05 generator works deterministically with injected clock", () => {
  const clock = createClock("2026-01-01T00:00:00.000Z");
  const gen = createIdGenerator({ clock });
  const id1 = gen.next();
  clock.advance(1000);
  const id2 = gen.next();
  assert.equal(id1 < id2, true);
});

test("helper:ids-06 generator produces zero excluded Crockford chars", () => {
  const gen = createIdGenerator();
  for (let i = 0; i < 50; i++) {
    const id = gen.next();
    assert.doesNotMatch(id, /[ILOUilou]/);
  }
});

test("helper:folders-01 createTempFolders creates rootDir, dataDir, configDir under os.tmpdir", async (t) => {
  const folders = await createTempFolders(t);
  assert.ok(folders.rootDir.startsWith(os.tmpdir()));
  assert.equal(folders.dataDir, path.join(folders.rootDir, "data"));
  assert.equal(folders.configDir, path.join(folders.rootDir, "config"));

  const dataStat = await fs.stat(folders.dataDir);
  const configStat = await fs.stat(folders.configDir);
  assert.equal(dataStat.isDirectory(), true);
  assert.equal(configStat.isDirectory(), true);
});

test("helper:folders-02 cleanup removes rootDir and contents recursively", async () => {
  const folders = await createTempFolders();
  await fs.writeFile(path.join(folders.dataDir, "test.txt"), "hello");
  await folders.cleanup();
  await assert.rejects(async () => {
    await fs.stat(folders.rootDir);
  });
});

test("helper:folders-03 auto-registers t.after when t is passed", async () => {
  let cleaned = false;
  let registeredAfter = false;
  const fakeT = {
    after(fn) {
      registeredAfter = true;
      fn().then(() => {
        cleaned = true;
      });
    },
  };
  const folders = await createTempFolders(fakeT);
  assert.equal(registeredAfter, true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(cleaned, true);
  await assert.rejects(async () => {
    await fs.stat(folders.rootDir);
  });
});

test("helper:retry-01 withWindowsRetry succeeds on first attempt when no error", async () => {
  let calls = 0;
  const result = await withWindowsRetry(async () => {
    calls++;
    return "ok";
  });
  assert.equal(result, "ok");
  assert.equal(calls, 1);
});

test("helper:retry-02 withWindowsRetry retries on EPERM, EBUSY, EACCES and succeeds", async () => {
  const codes = ["EPERM", "EBUSY", "EACCES"];
  for (const code of codes) {
    let calls = 0;
    const result = await withWindowsRetry(
      async () => {
        calls++;
        if (calls < 3) {
          const err = new Error(`Mock ${code}`);
          /** @type {any} */ (err).code = code;
          throw err;
        }
        return "recovered";
      },
      { maxTries: 5, initialDelayMs: 2, backoffMultiplier: 2 },
    );
    assert.equal(result, "recovered");
    assert.equal(calls, 3);
  }
});

test("helper:retry-03 withWindowsRetry throws last error when maxTries is exhausted", async () => {
  let calls = 0;
  await assert.rejects(
    async () => {
      await withWindowsRetry(
        async () => {
          calls++;
          const err = new Error("Persistent EBUSY");
          /** @type {any} */ (err).code = "EBUSY";
          throw err;
        },
        { maxTries: 3, initialDelayMs: 2, backoffMultiplier: 2 },
      );
    },
    { code: "EBUSY" },
  );
  assert.equal(calls, 3);
});

test("helper:retry-04 withWindowsRetry does not retry non-retryable errors", async () => {
  let calls = 0;
  await assert.rejects(
    async () => {
      await withWindowsRetry(
        async () => {
          calls++;
          const err = new Error("Not found");
          /** @type {any} */ (err).code = "ENOENT";
          throw err;
        },
        { maxTries: 5, initialDelayMs: 2 },
      );
    },
    { code: "ENOENT" },
  );
  assert.equal(calls, 1);
});

test("helper:secrets-01 createMemorySecretStore gets and sets secrets", () => {
  const store = createMemorySecretStore();
  assert.equal(store.get("API_KEY"), undefined);
  store.set("API_KEY", "token-12345");
  assert.equal(store.get("API_KEY"), "token-12345");
});

test("helper:secrets-02 createMemorySecretStore has and delete work as expected", () => {
  const store = createMemorySecretStore();
  store.set("PASS", "secret");
  assert.equal(store.has("PASS"), true);
  assert.equal(store.delete("PASS"), true);
  assert.equal(store.has("PASS"), false);
  assert.equal(store.delete("PASS"), false);
});

test("helper:secrets-03 createMemorySecretStore list returns all stored keys", () => {
  const store = createMemorySecretStore({ A: "1", B: "2" });
  const keys = store.list();
  assert.deepEqual(keys.sort(), ["A", "B"]);
});

test("helper:secrets-04 createMemorySecretStore snapshot returns plain object copy", () => {
  const store = createMemorySecretStore({ X: "10" });
  const snap = store.snapshot();
  assert.deepEqual(snap, { X: "10" });
  snap.X = "mutated";
  assert.equal(store.get("X"), "10");
});

test("helper:secrets-05 createMemorySecretStore initializes with initial secrets object", () => {
  const store = createMemorySecretStore({ GITHUB_TOKEN: "ghp_abc" });
  assert.equal(store.get("GITHUB_TOKEN"), "ghp_abc");
});

test("helper:git-01 initGitRepo initializes a clean git repository", async (t) => {
  const folders = await createTempFolders(t);
  await initGitRepo(folders.dataDir);
  const status = await gitStatus(folders.dataDir);
  assert.equal(Array.isArray(status), true);
});

test("helper:git-02 runGit executes git commands with isolated environment", async (t) => {
  const folders = await createTempFolders(t);
  await initGitRepo(folders.dataDir);
  const result = await runGit(folders.dataDir, ["status", "--porcelain"]);
  assert.equal(typeof result.stdout, "string");
});

test("helper:git-03 commitFile writes, stages, and commits file with deterministic metadata", async (t) => {
  const folders = await createTempFolders(t);
  await initGitRepo(folders.dataDir);
  await commitFile(folders.dataDir, "job.md", "# Job Title\n", "Add job card");
  const log = await gitLog(folders.dataDir);
  assert.equal(log.length, 1);
  assert.equal(log[0].subject, "Add job card");
  assert.equal(log[0].authorName, "Plexus Test");
  assert.equal(log[0].authorEmail, "test@plexus.local");
});

test("helper:git-04 gitStatus returns status array of modified or untracked files", async (t) => {
  const folders = await createTempFolders(t);
  await initGitRepo(folders.dataDir);
  await fs.writeFile(path.join(folders.dataDir, "untracked.txt"), "hello");
  const status = await gitStatus(folders.dataDir);
  assert.equal(status.length > 0, true);
  assert.ok(status.some((entry) => entry.path.includes("untracked.txt")));
});

test("helper:git-05 gitLog returns commit history in chronological order", async (t) => {
  const folders = await createTempFolders(t);
  await initGitRepo(folders.dataDir);
  await commitFile(folders.dataDir, "file1.txt", "1", "first commit");
  await commitFile(folders.dataDir, "file2.txt", "2", "second commit");
  const log = await gitLog(folders.dataDir);
  assert.equal(log.length, 2);
  assert.equal(log[0].subject, "second commit");
  assert.equal(log[1].subject, "first commit");
});

test("helper:server-01 startTestServer binds strictly to 127.0.0.1 on port 0", async (t) => {
  const testServer = await startTestServer(
    (_req, res) => {
      res.end("ok");
    },
    { t },
  );
  assert.equal(testServer.host, "127.0.0.1");
  assert.equal(typeof testServer.port, "number");
  assert.ok(testServer.port > 0);
  assert.equal(testServer.baseUrl, `http://127.0.0.1:${testServer.port}`);
  await testServer.close();
});

test("helper:server-02 startTestServer serves HTTP requests correctly", async (t) => {
  const testServer = await startTestServer(
    (_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "healthy" }));
    },
    { t },
  );

  const res = await fetch(`${testServer.baseUrl}/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body, { status: "healthy" });
  await testServer.close();
});

test("helper:server-03 close destroys open sockets and closes listener cleanly", async (t) => {
  const testServer = await startTestServer(
    (_req, res) => {
      res.end("done");
    },
    { t },
  );

  const agent = new http.Agent({ keepAlive: true });
  await fetch(`${testServer.baseUrl}/`, /** @type {any} */ ({ agent }));
  await testServer.close();
  agent.destroy();

  await assert.rejects(async () => {
    await fetch(`${testServer.baseUrl}/`, { signal: AbortSignal.timeout(100) });
  });
});

test("helper:server-04 auto-registers t.after when t is provided", async () => {
  let registeredAfter = false;
  const fakeT = {
    after(fn) {
      registeredAfter = true;
      fn();
    },
  };
  const testServer = await startTestServer((_req, res) => {
    res.end("ok");
  }, fakeT);
  assert.equal(registeredAfter, true);
  await testServer.close();
});
