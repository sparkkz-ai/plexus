import assert from "node:assert/strict";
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
  skipOn,
  startTestServer,
  withWindowsRetry,
} from "./index.js";

test("sample:all-helpers-01 comprehensive integration test exercising all helpers", async (t) => {
  // 1. Platform helpers
  assert.equal(isPlatformMatch(process.platform, process.platform), true);
  let platformRan = false;
  await onlyOn(process.platform, "sample platform check", () => {
    platformRan = true;
  });
  assert.equal(platformRan, true);

  let skippedRan = false;
  await skipOn(process.platform, "sample skipped platform check", () => {
    skippedRan = true;
  });
  assert.equal(skippedRan, false);

  // 2. Temp folders
  const folders = await createTempFolders(t);
  assert.ok(folders.rootDir.length > 0);
  assert.equal(folders.dataDir, path.join(folders.rootDir, "data"));
  assert.equal(folders.configDir, path.join(folders.rootDir, "config"));

  // 3. Deterministic clock
  const clock = createClock("2026-06-01T12:00:00.000Z");
  assert.equal(clock.toISOString(), "2026-06-01T12:00:00.000Z");

  // 4. Deterministic ULID generator linked to clock
  const ids = createIdGenerator({ clock });
  const sessionId = ids.next();
  assert.match(sessionId, /^[0-9A-HJKMNP-TV-Z]{26}$/);

  // 5. In-memory secret store
  const secrets = createMemorySecretStore({
    PLEXUS_TOKEN: "secret-token-value",
  });
  assert.equal(secrets.get("PLEXUS_TOKEN"), "secret-token-value");

  // 6. Git repo in data folder
  await initGitRepo(folders.dataDir);
  await commitFile(
    folders.dataDir,
    "session.json",
    JSON.stringify({ sessionId, createdAt: clock.toISOString() }, null, 2),
    `Add session ${sessionId}`,
  );

  const status = await gitStatus(folders.dataDir);
  assert.equal(status.length, 0);

  const log = await gitLog(folders.dataDir);
  assert.equal(log.length, 1);
  assert.ok(log[0].subject.includes(sessionId));

  // 7. HTTP Test server on 127.0.0.1:0
  const server = await startTestServer(
    async (req, res) => {
      const authHeader = req.headers.authorization;
      if (authHeader !== `Bearer ${secrets.get("PLEXUS_TOKEN")}`) {
        res.writeHead(401);
        res.end("Unauthorized");
        return;
      }

      // 8. withWindowsRetry inside server handler
      await withWindowsRetry(async () => {
        clock.advance(1000);
      });

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          time: clock.toISOString(),
        }),
      );
    },
    { t },
  );

  assert.equal(server.host, "127.0.0.1");

  // Request to server
  const response = await fetch(`${server.baseUrl}/sync`, {
    headers: {
      Authorization: `Bearer ${secrets.get("PLEXUS_TOKEN")}`,
    },
  });

  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.status, "ok");
  assert.equal(data.time, "2026-06-01T12:00:01.000Z");

  await server.close();
});
