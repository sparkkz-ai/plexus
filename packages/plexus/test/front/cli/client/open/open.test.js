import assert from "node:assert/strict";
import test from "node:test";
import { USER_TOKEN } from "../../../../../src/core/secrets/index.js";
import { createMemorySecretStore } from "../../../../helpers/index.js";
import { okReply, setup } from "../../harness.js";

const USER = `pxu_${"U".repeat(43)}`;

/** @param {Record<string, string>} [values] */
function secrets(values = {}) {
  const store = createMemorySecretStore(values);
  return { get: async (/** @type {string} */ name) => store.get(name) ?? null };
}

test("api:X14 plexus open opens a pairing link and never prints it", async (t) => {
  /** @type {any[]} */
  let calls = [];
  const s = await setup(t, {
    routes: {
      "auth.pairingLink": (_body, req) => {
        calls.push(req.headers.authorization);
        return okReply({
          url: `http://127.0.0.1:${s.port}/pair?code=k3J9xQ2mP8wR4tY7`,
          expires_at: "2027-03-03T10:03:00+00:00",
        });
      },
    },
  });
  /** @type {string[][]} */
  const opened = [];
  const execFile = async (
    /** @type {string} */ file,
    /** @type {string[]} */ args,
  ) => {
    opened.push([file, ...args]);
    return { stdout: "" };
  };

  let r = await s.run(["open"], {
    secrets: secrets({ [USER_TOKEN]: USER }),
    execFile,
  });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(calls, [`Bearer ${USER}`]);
  assert.equal(opened.length, 1);
  assert.equal(opened[0][0], "xdg-open");
  assert.equal(opened[0].length, 2);
  assert.match(opened[0][1], /^http:\/\/127\.0\.0\.1:\d+\/pair\?code=/);
  assert.doesNotMatch(r.stdout + r.stderr, /http|pair|code=|pxu_/);

  r = await s.run(["open", "--print"], {
    secrets: secrets({ [USER_TOKEN]: USER }),
    execFile,
  });
  assert.equal(r.code, 2);
  assert.equal(opened.length, 1);

  // No user token: exit 6, no request, nothing opened.
  calls = [];
  r = await s.run(["open"], { secrets: secrets(), execFile });
  assert.equal(r.code, 6);
  assert.deepEqual(calls, []);
  assert.equal(opened.length, 1);
});

test("plan:SV-6-10 plexus open with the server down exits 8", async (t) => {
  const s = await setup(t, { server: false });
  /** @type {string[][]} */
  const opened = [];
  const r = await s.run(["open"], {
    secrets: secrets({ [USER_TOKEN]: USER }),
    execFile: async (
      /** @type {string} */ file,
      /** @type {string[]} */ args,
    ) => {
      opened.push([file, ...args]);
      return { stdout: "" };
    },
  });
  assert.equal(r.code, 8);
  assert.match(r.stderr, /Plexus server is not running/);
  assert.deepEqual(opened, []);
});
