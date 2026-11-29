// FU-19: one `pluginDefs` helper in `core/packages/` turns a package manifest
// into supervisor plugin definitions (plugin README 2.3); the server's
// start-up plugin list uses it too (review:SV-8#1 N3).

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { pluginDefs } from "../../../src/core/packages/index.js";
import { pluginDefs as serverPluginDefs } from "../../../src/core/server/plugins.js";

const MANIFEST = {
  id: "pack",
  version: "1.2.3",
  secrets: ["A_TOKEN", { name: "B_TOKEN", description: "b" }],
  plugins: [
    {
      id: "host-pack",
      interface: "host",
      entry: { node: "host.js" },
      secrets: ["B_TOKEN"],
      env_passthrough: ["HOME_X"],
      whoami_env: ["PACK_SESSION_ID"],
    },
    {
      id: "integration-pack",
      interface: "integration",
      entry: { command: ["x"] },
    },
  ],
};

test("plan:FU-19-1 pluginDefs from core/packages builds the supervisor definitions of a manifest", () => {
  const dir = path.join("some", "dir");
  assert.deepEqual(pluginDefs(MANIFEST, dir), [
    {
      id: "host-pack",
      interface: "host",
      dir,
      entry: { node: "host.js" },
      secrets: [{ name: "B_TOKEN", description: "b" }],
      env_passthrough: ["HOME_X"],
      whoami_env: ["PACK_SESSION_ID"],
      package: "pack",
      version: "1.2.3",
    },
    {
      id: "integration-pack",
      interface: "integration",
      dir,
      entry: { command: ["x"] },
      secrets: MANIFEST.secrets,
      env_passthrough: [],
      whoami_env: [],
      package: "pack",
      version: "1.2.3",
    },
  ]);
  assert.deepEqual(pluginDefs({ id: "empty", version: "0.0.1" }, dir), []);
});

test("plan:FU-19-2 the server's start-up plugin list uses the same definitions for installed packages", async () => {
  const dir = path.join("installed", "pack");
  const all = await serverPluginDefs(
    [{ id: "pack", dir, manifest: MANIFEST }],
    () => {},
  );
  const installed = all.filter((d) => d.package === "pack");
  assert.deepEqual(installed, pluginDefs(MANIFEST, dir));
  // The first-party plugins come first, built the same way.
  assert.ok(all.some((d) => d.id === "host-orca" && d.package !== "pack"));
});
