// NAMED-SECRETS: secrets the user names (`named` in a manifest), through a
// running server: stored, listed, given to the plugin, and refused.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { createMemorySecretStore } from "../../helpers/index.js";
import {
  FIXTURES,
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
  waitFor,
} from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const ID = "integration-oauthfake";
const OTHER = "integration-other";

const def = (id: string, secrets: unknown[]) => ({
  id,
  interface: "integration" as const,
  dir: FIXTURES,
  entry: { node: "oauth-plugin.js" },
  secrets: secrets as any[],
});
const NAMED = {
  name: "code_token",
  required: false,
  named: {
    settings: ["token", "accounts.*.token", "accounts.*.token_secret"],
    reserved: ["cli"],
  },
};

async function open(t: any, settings: Record<string, unknown>) {
  const h = await openServerHarness(t);
  const memory = createMemorySecretStore();
  const store: any = {
    ...memory,
    status: async (account: string) => ({
      present: memory.has(account),
      backend: "env",
    }),
  };
  await store.set("secret:other_token", "fake-other");
  const { port, supervisor } = await h.start({
    secrets: store,
    plugins: [def(ID, [NAMED]), def(OTHER, ["other_token"])],
    settings: { plugins: { [ID]: settings, [OTHER]: {} } },
  });
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/cmd/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${USER_TOKEN}`,
        "X-Plexus-Client": "other",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
    return (await res.json()) as any;
  };
  const inits = async (id: string) =>
    (
      await fs.readFile(
        path.join(h.rootDir, "cache", "plexus", "plugins", id, "inits.jsonl"),
        "utf8",
      )
    )
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l).secrets);
  const listed = async () =>
    (await call("plugin.list")).result.plugins.find((p: any) => p.id === ID)
      .secrets;
  await waitFor(() => supervisor.state(ID).state === "ready", "the plugin");
  return { call, inits, listed };
}

test(
  "NAMED-SECRETS-01 a secret the user names is listed and given to its plugin alone, and can be removed",
  OPTS,
  async (t) => {
    const h = await open(t, {});
    const set = await h.call("secret.set", {
      name: "code_token_work",
      value: "fake-work",
    });
    assert.equal(set.ok, true, JSON.stringify(set));
    assert.deepEqual((await h.inits(ID)).at(-1), {
      code_token_work: "fake-work",
    });
    assert.deepEqual(await h.inits(OTHER), [{ other_token: "fake-other" }]);
    assert.deepEqual(await h.listed(), [
      { name: "code_token", required: false, named: true },
      { name: "code_token_work", label: "work", required: false },
    ]);
    const names = async () =>
      (await h.call("secret.list")).result.secrets.map((s: any) => s.name);
    assert.deepEqual(await names(), [
      "code_token",
      "code_token_work",
      "other_token",
    ]);

    const gone = await h.call("secret.delete", { name: "code_token_work" });
    assert.equal(gone.result.present, false);
    assert.deepEqual(await names(), ["code_token", "other_token"]);
  },
);

test(
  "NAMED-SECRETS-02 a name the settings use is listed before it has a value, and cannot be removed",
  OPTS,
  async (t) => {
    const h = await open(t, {
      accounts: [
        { token: "cli" },
        { token: "work" },
        { token_secret: "code_token_2" },
        { token_secret: "code_token" },
      ],
    });
    assert.deepEqual(
      (await h.listed()).map((s: any) => s.label),
      [undefined, "2", "work"],
    );
    await h.call("secret.set", { name: "code_token_work", value: "fake-work" });
    const r = await h.call("secret.delete", { name: "code_token_work" });
    assert.equal(r.error.code, "conflict");
    assert.match(r.error.message, /integration-oauthfake use code_token_work/);
  },
);

test(
  "NAMED-SECRETS-03 a setting cannot reach another plugin's secret, and a reserved name is refused",
  OPTS,
  async (t) => {
    const h = await open(t, {
      token: "other_token",
      accounts: [{ token_secret: "other_token" }],
    });
    assert.deepEqual(await h.inits(ID), [{}]);
    const r = await h.call("secret.set", {
      name: "code_token_cli",
      value: "x",
    });
    assert.equal(r.error.code, "invalid");
    assert.match(r.error.message, /choose another name/);
  },
);
