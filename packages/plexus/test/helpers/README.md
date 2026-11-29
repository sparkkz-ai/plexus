# Plexus Test Helpers

Deterministic test helpers for Plexus test suites under `packages/plexus/test/helpers/`.

All helpers use only Node 22 built-ins, enforce deterministic execution (no unseeded randomness, no real-time clock dependencies, no home directory access, no OS keychain calls), and support Windows-safe child process spawning and file cleanup.

## Exports

Re-exported from `index.js`:

```javascript
import {
  onlyOn,
  skipOn,
  isPlatformMatch,
  createClock,
  createIdGenerator,
  createTempFolders,
  withWindowsRetry,
  createMemorySecretStore,
  initGitRepo,
  runGit,
  commitFile,
  gitStatus,
  gitLog,
  startTestServer,
} from "../helpers/index.js";
```

---

### 1. Platform Helpers (`platform.js`)

Per `spec/plan/execution.md` §4.3 (`tests-frozen`), `platform.js` is the **only** file in the repository permitted to pass `{ skip: ... }` to `node:test`.

- `onlyOn(platforms, name, fn, [currentPlatform])`: Runs a test only on matching platform(s); skips on all others.
- `skipOn(platforms, name, fn, [currentPlatform])`: Skips a test on matching platform(s); runs on all others.
- `isPlatformMatch(platforms, [currentPlatform])`: Evaluator testing whether a platform string or array of platform strings matches `currentPlatform` (defaults to `process.platform`).

```javascript
import { onlyOn, skipOn } from "./helpers/index.js";

onlyOn("win32", "windows-only feature test", async (t) => {
  // runs only on Windows
});

skipOn(["darwin", "linux"], "non-posix test", async (t) => {
  // skipped on macOS and Linux
});
```

---

### 2. Injected Clock (`clock.js`)

- `createClock(initialIso = '2026-01-01T00:00:00.000Z')`: Creates a purely deterministic clock. Never calls `Date.now()` or `new Date()` without an explicit argument.
  - `now()`: Returns a `Date` instance representing the current clock time.
  - `nowMs()`: Returns current epoch milliseconds.
  - `toISOString()`: Returns current time formatted as an ISO 8601 string.
  - `advance(ms)`: Advances the clock by `ms` milliseconds.
  - `set(isoOrMs)`: Sets the clock to a specific ISO string or epoch ms.

```javascript
import { createClock } from "./helpers/index.js";

const clock = createClock("2026-01-01T00:00:00.000Z");
clock.advance(1000);
console.log(clock.toISOString()); // '2026-01-01T00:00:01.000Z'
```

---

### 3. Injected ULID Generator (`ids.js`)

- `createIdGenerator(options)`: Produces deterministic, monotonically increasing 26-character Crockford Base32 ULID strings (`[0-9A-HJKMNP-TV-Z]{26}`) matching `spec/data/schemas/common.schema.json`. Zero `crypto.randomBytes` or `Math.random()`.
  - `next()`: Returns the next ULID string and advances the counter.
  - `peek()`: Returns the next ULID string without advancing the counter.
  - `reset(seed)`: Resets generator state.

```javascript
import { createIdGenerator, createClock } from "./helpers/index.js";

const clock = createClock();
const ids = createIdGenerator({ clock });
const id = ids.next(); // e.g. '01JH...0000000000000001'
```

---

### 4. Temporary Folders & Windows Retry (`folders.js`)

- `createTempFolders(tOrOptions)`: Creates isolated `rootDir`, `dataDir` (`path.join(rootDir, 'data')`), and `configDir` (`path.join(rootDir, 'config')`) inside `os.tmpdir()` with `px-` prefix (never touches `os.homedir()`).
  - Returns `{ rootDir, dataDir, configDir, cleanup }`.
  - Automatically registers `t.after` cleanup hook when `node:test` context `t` is passed.
  - `cleanup()` uses `fs.rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })` wrapped with `withWindowsRetry`.
- `withWindowsRetry(fn, options)`: Retries file operations on `EPERM`, `EBUSY`, and `EACCES` with verified `SP-1` retry parameters (`maxTries: 6`, `initialDelayMs: 25`, `backoffMultiplier: 2`).

```javascript
import test from "node:test";
import { createTempFolders } from "./helpers/index.js";

test("my test", async (t) => {
  const { rootDir, dataDir, configDir } = await createTempFolders(t);
  // cleanup is automatic at end of test via t.after
});
```

---

### 5. In-Memory Secret Store (`secrets.js`)

- `createMemorySecretStore(initial = {})`: Provides an isolated in-memory secret store with zero OS keychain calls.
  - `get(name)`: Retrieves secret value or `undefined`.
  - `set(name, value)`: Stores secret value.
  - `delete(name)`: Removes secret.
  - `list()`: Returns all secret names.
  - `has(name)`: Checks if secret exists.
  - `snapshot()`: Returns a plain object copy of all secrets.

```javascript
import { createMemorySecretStore } from "./helpers/index.js";

const secrets = createMemorySecretStore({ API_TOKEN: "token-abc" });
secrets.set("OTHER", "val");
```

---

### 6. Git Fixture Helpers (`git.js`)

- `initGitRepo(dir, options)`: Initializes a clean git repository.
- `runGit(dir, args, env)`: Executes git commands via `execFile` (never a shell string!) with:
  - `GIT_CONFIG_NOSYSTEM=1`
  - Isolated `GIT_CONFIG_GLOBAL` pointing to an empty file inside repo/temp (host user `~/.gitconfig` is never read or mutated).
  - `-c core.autocrlf=false`
  - `-c commit.gpgsign=false`
  - Deterministic author and committer env vars (`Plexus Test <test@plexus.local>`, fixed date).
- `commitFile(dir, relativePath, content, message, options)`: Writes, stages, and commits a file with deterministic metadata.
- `gitStatus(dir)`: Returns parsed `git status --porcelain` entries.
- `gitLog(dir, extraArgs)`: Returns structured commit entries (`{ hash, subject, authorName, authorEmail, date }`).

```javascript
import { initGitRepo, commitFile, gitLog } from "./helpers/index.js";

await initGitRepo(dataDir);
await commitFile(dataDir, "job.md", "# Job\n", "Add job");
const entries = await gitLog(dataDir);
```

---

### 7. Test Server Helper (`server.js`)

- `startTestServer(handlerOrServer, options)`: Binds an `http.Server` strictly to `'127.0.0.1'` on port `0` (OS-assigned free port).
  - Returns `{ server, host: '127.0.0.1', port, baseUrl: 'http://127.0.0.1:${port}', close }`.
  - `close()` destroys active keep-alive sockets immediately and closes the listener cleanly.
  - Automatically registers `t.after` cleanup hook when `t` is passed.

```javascript
import test from "node:test";
import { startTestServer } from "./helpers/index.js";

test("server test", async (t) => {
  const { baseUrl, close } = await startTestServer(
    (req, res) => {
      res.end("ok");
    },
    { t },
  );

  const res = await fetch(`${baseUrl}/`);
  // close() runs automatically via t.after
});
```
