// MCP-3: the first-party integrations deny the write tools of their system's
// MCP server through `agent_policy` (plugin runtime.md 4.1), for every role.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateManifest } from "plexus-plugin-testkit";
import { parse } from "yaml";
import { createPlugin } from "../../plugins/runtime-claude-code/src/plugin.js";
import { corePolicy, ROLES } from "../../src/core/permissions/index.js";
import { createTempFolders } from "../helpers/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGINS = path.resolve(HERE, "../../plugins");
const EXAMPLES = path.resolve(HERE, "../../../../spec/plugin/examples");
const OPTS = { timeout: 120000 };

/** Per package: the Claude Code rule prefixes of its server names, one write tool and one read tool. */
const PACKAGES = [
  {
    id: "integration-github",
    servers: ["mcp__github"],
    writes: 19,
    write: "create_pull_request",
    read: "pull_request_read",
  },
  {
    id: "integration-jira",
    servers: ["mcp__atlassian", "mcp__claude_ai_Atlassian"],
    writes: 10,
    write: "createJiraIssue",
    read: "getJiraIssue",
  },
  {
    id: "integration-slack",
    servers: ["mcp__plugin_slack_slack", "mcp__slack"],
    writes: 15,
    write: "slack_send_message",
    read: "slack_read_channel",
  },
];

/** @param {string} id */
function installed(id) {
  const r = validateManifest(path.join(PLUGINS, id));
  assert.ok(r.ok, JSON.stringify(r.problems));
  return /** @type {any} */ (r.manifest);
}

/** @param {any} pkg */
const mcpRules = (pkg) =>
  pkg.agent_policy.filter((/** @type {any} */ r) => r.action.mcp);

for (const p of PACKAGES) {
  test(
    `plan:MCP-3-1 ${p.id} denies ${p.writes} write tools under each server name, as the spec example does`,
    OPTS,
    () => {
      const pkg = installed(p.id);
      const example = parse(
        fs.readFileSync(
          path.join(EXAMPLES, p.id, "plexus-extension.yaml"),
          "utf8",
        ),
      );
      const rules = mcpRules(pkg);
      assert.equal(rules.length, p.writes * p.servers.length);
      assert.ok(rules.every((/** @type {any} */ r) => r.effect === "deny"));
      assert.ok(rules.every((/** @type {any} */ r) => !r.roles));
      assert.deepEqual(mcpRules(example), rules);
      const tools = new Set(rules.map((/** @type {any} */ r) => r.action.tool));
      assert.ok(tools.has(p.write));
      assert.ok(!tools.has(p.read));
    },
  );

  test(
    `plan:MCP-3-2 ${p.id}: coordinator and worker settings deny the write tool in both forms and not the read tool`,
    OPTS,
    async (t) => {
      const pkg = installed(p.id);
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
        const launch = JSON.parse(
          res.launch.files.find(
            (/** @type {any} */ f) => f.name === "settings.json",
          ).content,
        ).permissions;
        const folder = JSON.parse(
          res.folder.find(
            (/** @type {any} */ f) => f.path === ".claude/settings.local.json",
          ).content,
        ).permissions;
        for (const [form, s] of [
          ["launch", launch],
          ["folder", folder],
        ]) {
          for (const server of p.servers) {
            assert.ok(
              s.deny.includes(`${server}__${p.write}`),
              `${role} ${form} denies ${server}__${p.write}`,
            );
            assert.ok(
              !s.allow.includes(`${server}__${p.write}`),
              `${role} ${form} allows ${server}__${p.write}`,
            );
            for (const list of [s.allow, s.deny, s.ask]) {
              assert.ok(
                !list.includes(`${server}__${p.read}`),
                `${role} ${form} has a rule for ${server}__${p.read}`,
              );
            }
          }
        }
      }
    },
  );
}
