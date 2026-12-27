// The user's whole-file version of a role in a running server.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemorySecretStore } from "../../helpers/index.js";
import { openServerHarness, TEST_TIMEOUT_MS, USER_TOKEN } from "./harness.js";

const FILE = "custom/roles/worker.md";

test("iter:OVERRIDES-12 a role file takes effect at a start, and a later start reports that the built-in version changed", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openServerHarness(t);
  await h.put(FILE, "# Role: mine\n\nWork slowly.\n", h.configDir);
  const start = async () => {
    const server = await h.start({ secrets: createMemorySecretStore() });
    /** @param {string} name @param {Record<string, unknown>} args */
    const call = async (name, args) => {
      const res = await fetch(
        `http://127.0.0.1:${server.port}/api/cmd/${name}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-plexus-client": "other",
            authorization: `Bearer ${USER_TOKEN}`,
          },
          body: JSON.stringify(args),
        },
      );
      const body = /** @type {any} */ (await res.json());
      assert.equal(body.ok, true, JSON.stringify(body));
      return body.result;
    };
    const state = async () => ({
      flagged: (await call("config.files", {})).files.some(
        (/** @type {any} */ f) => f.path === FILE && f.built_in_changed,
      ),
      listed: (await call("custom.list", { name: "worker" })).resources[0]
        .built_in_changed,
      warned: (await call("doctor.run", { only: ["overrides"] })).findings.map(
        (/** @type {any} */ f) => f.severity,
      ),
    });
    return { server, call, state };
  };

  const first = await start();
  const role = await first.call("role.show", { role: "worker" });
  assert.match(role.text, /# Role: mine\n\nWork slowly\./);
  assert.match(role.text, /^## Rules\n/);
  assert.deepEqual(await first.state(), {
    flagged: false,
    listed: false,
    warned: [],
  });
  await first.server.close();

  // As after an update of Plexus: the text it replaced was another one.
  await h.db((db) =>
    db
      .prepare(
        "UPDATE meta SET value = json_set(value, ?, ?) WHERE key = 'override_bases'",
      )
      .run(`$."${FILE}".base`, "0".repeat(64)),
  );
  const second = await start();
  assert.deepEqual(await second.state(), {
    flagged: true,
    listed: true,
    warned: ["warn"],
  });
});
