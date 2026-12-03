import assert from "node:assert/strict";
import test from "node:test";
import { withLoginPath } from "../../../../../src/front/cli/client/start/login-path.js";

const sh = (/** @type {string} */ p) => async () => `noise\n__PX__${p}__PX__\n`;

test("fix:server-path a GUI or login-item start takes the user's login-shell PATH, which wins over the minimal one", async () => {
  const env = await withLoginPath(
    { PATH: "/usr/bin:/bin", SHELL: "/bin/zsh", HOME: "/h" },
    "darwin",
    sh("/opt/homebrew/bin:/usr/bin:/home/u/.local/bin"),
  );
  assert.equal(env.PATH, "/opt/homebrew/bin:/usr/bin:/home/u/.local/bin:/bin");
  assert.equal(env.HOME, "/h");
});

test("fix:server-path Windows, a missing shell, a failing shell and empty output leave the environment as it was", async () => {
  const base = { PATH: "/usr/bin", SHELL: "/bin/zsh" };
  assert.deepEqual(await withLoginPath(base, "win32", sh("/x")), base);
  assert.deepEqual(
    await withLoginPath({ PATH: "/usr/bin" }, "darwin", sh("/x")),
    { PATH: "/usr/bin" },
  );
  assert.deepEqual(
    await withLoginPath(base, "darwin", async () => {
      throw new Error("boom");
    }),
    base,
  );
  assert.deepEqual(
    await withLoginPath(base, "linux", async () => "none"),
    base,
  );
});
