// IG-3: the integration-github package's `agent_policy` (plugin runtime.md
// 4.1, README SD20). The code-host CLI write commands join the core policy,
// so the generated worker settings deny them.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  loadTestInputs,
  runPlugin,
  scenarioParams,
  validateManifest,
} from "plexus-plugin-testkit";
import { parse } from "yaml";
import { createPlugin } from "../../../plugins/runtime-claude-code/src/plugin.js";
import { corePolicy, ROLES } from "../../../src/core/permissions/index.js";
import { createTempFolders } from "../../helpers/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, "../../../plugins/integration-github");
const RUNTIME = path.resolve(HERE, "../../../plugins/runtime-claude-code");
const SPEC_EXAMPLE = path.resolve(
  HERE,
  "../../../../../spec/plugin/examples/integration-github/plexus-extension.yaml",
);
const OPTS = { timeout: 120000 };

/** The code-host CLI write commands the package denies. */
const DENIED = [
  ["gh", "pr", "create"],
  ["gh", "pr", "merge"],
  ["gh", "pr", "comment"],
  ["gh", "pr", "review"],
  ["gh", "pr", "edit"],
  ["gh", "pr", "close"],
  ["gh", "issue", "create"],
  ["gh", "issue", "comment"],
  ["gh", "issue", "edit"],
  ["gh", "issue", "close"],
  ["gh", "release", "create"],
  ["gh", "repo", "create"],
];
const DENIED_BASH = DENIED.map((s) => `Bash(${s.join(" ")}:*)`);
const ASKED_BASH = ["Bash(gh api:*)"];

/** The package as the server holds it once installed. */
function installed() {
  const r = validateManifest(PKG);
  assert.ok(r.ok, JSON.stringify(r.problems));
  return /** @type {any} */ (r.manifest);
}

test(
  "plan:IG-3-1 the manifest declares the code-host agent_policy of the spec example",
  OPTS,
  () => {
    const pkg = installed();
    const example = parse(fs.readFileSync(SPEC_EXAMPLE, "utf8"));
    assert.deepEqual(pkg.agent_policy, example.agent_policy);
    assert.deepEqual(
      pkg.agent_policy
        .filter((/** @type {any} */ r) => r.effect === "deny" && r.action.shell)
        .map((/** @type {any} */ r) => r.action.shell),
      DENIED,
    );
    // Rules apply to every role: none names `roles`.
    assert.ok(pkg.agent_policy.every((/** @type {any} */ r) => !r.roles));
  },
);

test(
  "plan:IG-3-2 generated worker settings deny the listed write commands and git push",
  OPTS,
  async (t) => {
    const pkg = installed();
    const home = await createTempFolders(t);
    const plugin = /** @type {any} */ (
      createPlugin({ homedir: () => home.rootDir })
    );
    await plugin.init({
      config: {},
      plugin_dir: path.join(home.rootDir, "pd"),
    });
    for (const role of ROLES) {
      const res = await plugin.permissions({
        role,
        policy: corePolicy(role, [pkg]),
        plexus_command: ["plexus"],
        mcp_command: ["plexus", "mcp"],
        data_dir: home.dataDir,
        config_dir: home.configDir,
        cache_dir: path.join(home.rootDir, "cache"),
      });
      assert.equal(res.ok, true, `${role}: ${JSON.stringify(res)}`);
      const settings = JSON.parse(
        res.launch.files.find(
          (/** @type {any} */ f) => f.name === "settings.json",
        ).content,
      );
      const { allow, deny, ask } = settings.permissions;
      for (const rule of [...DENIED_BASH, "Bash(git push:*)"]) {
        assert.ok(deny.includes(rule), `${role} denies ${rule}`);
        assert.ok(!allow.includes(rule), `${role} allows ${rule}`);
      }
      assert.deepEqual(ask, ASKED_BASH, role);
    }
  },
);

test(
  "kit:R5 runtime-claude-code passes R5 with integration-github installed",
  OPTS,
  async (t) => {
    const pkg = installed();
    const home = await createTempFolders(t);
    const runtime = validateManifest(RUNTIME);
    assert.ok(runtime.ok, JSON.stringify(runtime.problems));
    const manifest = /** @type {any} */ (runtime.manifest);
    const inputs = loadTestInputs(RUNTIME);
    const entries = inputs.scenarios["runtime-claude-code"].permissions;
    const base = entries.find(
      (/** @type {any} */ e) =>
        e.role === "worker" && e.data_dir === "/kit/data",
    );
    const settings = JSON.parse(
      base.launch.files.find(
        (/** @type {any} */ f) => f.name === "settings.json",
      ).content,
    );
    settings.permissions.deny.push(
      ...DENIED_BASH,
      ...pkg.agent_policy
        .filter((/** @type {any} */ r) => r.action.mcp)
        .map(
          (/** @type {any} */ r) => `mcp__${r.action.mcp}__${r.action.tool}`,
        ),
    );
    settings.permissions.ask.push(...ASKED_BASH);
    const entry = {
      ...scenarioParams("permissions", base),
      policy: corePolicy("worker", [pkg]),
      launch: {
        ...base.launch,
        files: base.launch.files.map((/** @type {any} */ f) =>
          f.name === "settings.json"
            ? { ...f, content: `${JSON.stringify(settings, null, 2)}\n` }
            : f,
        ),
      },
    };
    inputs.scenarios["runtime-claude-code"] = {
      ...inputs.scenarios["runtime-claude-code"],
      permissions: [entry],
    };
    const run = await runPlugin({
      pkgDir: RUNTIME,
      manifest,
      plugin: manifest.plugins[0],
      inputs,
      options: {
        env: { ...process.env, HOME: home.rootDir, USERPROFILE: home.rootDir },
      },
    });
    assert.deepEqual(run.inputErrors, []);
    const r5 = run.interfaceResults.R5;
    assert.equal(r5?.status, "pass", r5?.detail);
  },
);
