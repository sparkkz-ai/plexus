// `plugin.list` carries each plugin's config schema and declared secrets;
// `secret.list` includes the secrets of the first-party plugins.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createSecretCommands } from "../../../src/core/secrets/index.js";
import { createPluginCommands } from "../../../src/core/supervisor/commands.js";
import { createSchemaReader } from "../../../src/core/supervisor/config-schema.js";

/** @param {import("node:test").TestContext} t */
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "px-schema-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(dir, "config.schema.json"),
    JSON.stringify({ type: "object", properties: { me: { type: "string" } } }),
  );
  const defs = new Map([
    [
      "integration-fake",
      {
        id: "integration-fake",
        interface: "integration",
        dir,
        entry: {},
        config_schema: "config.schema.json",
        secrets: ["fake_token", { name: "extra", required: false }],
      },
    ],
    [
      "runtime-plain",
      { id: "runtime-plain", interface: "runtime", dir, entry: {} },
    ],
    [
      "host-broken",
      {
        id: "host-broken",
        interface: "host",
        dir,
        entry: {},
        config_schema: "missing.json",
      },
    ],
  ]);
  const supervisor = {
    has: (/** @type {string} */ id) => defs.has(id),
    ids: () => [...defs.keys()],
    def: (/** @type {string} */ id) => /** @type {any} */ (defs.get(id)),
    info: (/** @type {string} */ id) => ({
      id,
      interface: "integration",
      package: id,
      version: "1",
      protocol: 1,
      state: "ready",
      crashes_10m: 0,
      last_error: null,
    }),
  };
  return { supervisor, schemas: createSchemaReader(supervisor) };
}

test("plan:UI3-3 plugin.list adds the config schema (null when absent or unreadable) and the declared secrets", async (t) => {
  const { supervisor, schemas } = await fixture(t);
  const list = createPluginCommands({
    supervisor: /** @type {any} */ (supervisor),
    schemas,
  });
  const { plugins } = await list["plugin.list"]({});
  const by = Object.fromEntries(
    plugins.map((/** @type {any} */ p) => [p.id, p]),
  );
  assert.deepEqual(by["integration-fake"].config_schema, {
    type: "object",
    properties: { me: { type: "string" } },
  });
  assert.deepEqual(by["integration-fake"].secrets, [
    { name: "fake_token", required: true },
    { name: "extra", required: false },
  ]);
  assert.equal(by["runtime-plain"].config_schema, null);
  assert.deepEqual(by["runtime-plain"].secrets, []);
  assert.equal(by["host-broken"].config_schema, null);
});

test("plan:UI3-3 secret.list also lists the secrets that running plugins declare", async (t) => {
  const { schemas, supervisor } = await fixture(t);
  const commands = createSecretCommands({
    store: /** @type {any} */ ({
      status: async (/** @type {string} */ account) => ({
        present: account.endsWith("fake_token"),
        backend: "os",
      }),
    }),
    listPackages: () => ({ packages: [{ id: "pack", secrets: ["extra"] }] }),
    pluginSecrets: () =>
      supervisor.ids().map((id) => ({
        package: supervisor.info(id).package,
        secrets: schemas.secrets(id).map((d) => d.name),
      })),
  });
  const { secrets } = await commands["secret.list"]();
  assert.deepEqual(secrets, [
    {
      name: "extra",
      declared_by: ["integration-fake", "pack"],
      present: false,
      backend: "os",
    },
    {
      name: "fake_token",
      declared_by: ["integration-fake"],
      present: true,
      backend: "os",
    },
  ]);
});
