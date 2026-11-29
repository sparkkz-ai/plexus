// FU-17: the plugin definitions `package.add` hands to the supervisor carry
// a host plugin's manifest `whoami_env` (plugin README 2.3).

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { setup, writeFiles } from "./helpers.js";

test("plan:FU-17-6 package.add passes the manifest whoami_env in the plugin definitions", async (t) => {
  const s = await setup(t);
  const dir = path.join(s.rootDir, "src", "host-pack");
  await writeFiles(dir, {
    "plexus-extension.yaml": [
      "id: host-pack",
      "version: 1.0.0",
      "requires:",
      '  plexus: ">=0.1.0"',
      "plugins:",
      "  - id: host-pack",
      "    interface: host",
      "    entry:",
      "      node: plugin.js",
      "    whoami_env: [PACK_SESSION_ID]",
      "  - id: integration-pack",
      "    interface: integration",
      "    entry:",
      "      node: plugin.js",
      "",
    ].join("\n"),
    "plugin.js": "\n",
  });
  const plan = await s.commands["package.inspect"]({ source: dir });
  await s.commands["package.add"]({ source: dir, confirm: plan.plan_sha256 });
  assert.equal(s.started.length, 1);
  const byId = Object.fromEntries(
    s.started[0].map((/** @type {any} */ d) => [d.id, d]),
  );
  assert.deepEqual(byId["host-pack"].whoami_env, ["PACK_SESSION_ID"]);
  assert.deepEqual(byId["integration-pack"].whoami_env, []);
});
