// RC-2: runtime-claude-code installSkills as a local marketplace plugin
// (plugin/runtime.md 5 and 6), called on the plugin object with a recording
// exec, so no real claude runs.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { createPlugin } from "../../../plugins/runtime-claude-code/src/plugin.js";
import { createTempFolders } from "../../helpers/folders.js";

const MCP = ["plexus", "mcp"];
const ADD = ["claude", "plugin", "marketplace", "add"];
const INSTALL = ["claude", "plugin", "install", "plexus@plexus-local"];
const M_UPDATE = ["claude", "plugin", "marketplace", "update", "plexus-local"];
const P_UPDATE = ["claude", "plugin", "update", "plexus@plexus-local"];
const UNINSTALL = ["claude", "plugin", "uninstall", "plexus@plexus-local"];
const M_REMOVE = ["claude", "plugin", "marketplace", "remove", "plexus-local"];

/**
 * A plugin with its own plugin folder, two skill folders and an exec that
 * records argv and answers from `answer` (default exit 0).
 * @param {any} t
 * @param {{config?: any, answer?: (argv: string[]) => any}} [o]
 */
async function setup(t, o = {}) {
  const { rootDir } = await createTempFolders(t);
  const pluginDir = path.join(rootDir, "plugin");
  fs.mkdirSync(pluginDir);
  const skill = (/** @type {string} */ name) => {
    const dir = path.join(rootDir, "skills", name);
    fs.mkdirSync(path.join(dir, "refs"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: test\n---\n\nBody of ${name}.\n`,
    );
    fs.writeFileSync(path.join(dir, "refs", "note.md"), `Note for ${name}.\n`);
    return { name, path: dir };
  };
  const skills = [skill("plexus-one"), skill("plexus-two")];
  /** @type {string[][]} */
  const calls = [];
  const ctx = {
    log: { info() {}, warn() {}, error() {} },
    exec: async (/** @type {string[]} */ argv) => {
      calls.push(argv);
      return { exit: 0, stdout: "", stderr: "", ...o.answer?.(argv) };
    },
  };
  const p = createPlugin({ homedir: () => path.join(rootDir, "home") });
  const init = await p.init({
    config: o.config ?? {},
    plugin_dir: pluginDir,
  });
  assert.equal(init.ok, true);
  const market = path.join(pluginDir, "marketplace");
  /** @param {any[]} list */
  const install = (list) =>
    /** @type {any} */ (p).installSkills(
      { skills: list, mcp_command: MCP },
      ctx,
    );
  return { p, ctx, calls, skills, pluginDir, market, install };
}

/** Every file below `dir` with its content, keyed by `/`-joined path. */
function tree(/** @type {string} */ dir) {
  /** @type {Record<string, string>} */
  const out = {};
  const walk = (/** @type {string} */ rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), {
      withFileTypes: true,
    })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else out[r] = fs.readFileSync(path.join(dir, r), "utf8");
    }
  };
  if (fs.existsSync(dir)) walk("");
  return out;
}

describe("runtime-claude-code installSkills", () => {
  test("plan:RC-2-1 the first call writes the local marketplace and adds and installs it", async (t) => {
    const s = await setup(t);
    const r = await s.install(s.skills);
    assert.deepEqual(r, {
      ok: true,
      installed: ["plexus-one", "plexus-two"],
      namespace: "plexus:",
    });
    assert.deepEqual(s.calls, [
      [...ADD, `${s.pluginDir}/marketplace`],
      INSTALL,
    ]);
    const files = tree(s.market);
    assert.deepEqual(Object.keys(files).sort(), [
      ".claude-plugin/marketplace.json",
      "plexus/.claude-plugin/plugin.json",
      "plexus/.mcp.json",
      "plexus/skills/plexus-one/SKILL.md",
      "plexus/skills/plexus-one/refs/note.md",
      "plexus/skills/plexus-two/SKILL.md",
      "plexus/skills/plexus-two/refs/note.md",
    ]);
    assert.deepEqual(JSON.parse(files[".claude-plugin/marketplace.json"]), {
      name: "plexus-local",
      owner: { name: "Plexus" },
      plugins: [{ name: "plexus", source: "./plexus" }],
    });
    const manifest = JSON.parse(files["plexus/.claude-plugin/plugin.json"]);
    assert.deepEqual(Object.keys(manifest), ["name", "version"]);
    assert.equal(manifest.name, "plexus");
    assert.match(manifest.version, /^[0-9a-f]{12}$/);
    assert.deepEqual(JSON.parse(files["plexus/.mcp.json"]), {
      mcpServers: { plexus: { command: "plexus", args: ["mcp"] } },
    });
    assert.equal(
      files["plexus/skills/plexus-two/refs/note.md"],
      "Note for plexus-two.\n",
    );
    for (const [name, content] of Object.entries(files)) {
      if (name.endsWith(".json")) assert.ok(!content.includes("\r"), name);
    }
  });

  test("plan:RC-2-2 the same list again updates and leaves the folder and result unchanged", async (t) => {
    const s = await setup(t);
    const first = await s.install(s.skills);
    const before = tree(s.market);
    s.calls.length = 0;
    const second = await s.install(s.skills);
    assert.deepEqual(second, first);
    assert.deepEqual(tree(s.market), before);
    // Added again, so a name that points at another folder comes back here.
    assert.deepEqual(s.calls, [
      [...ADD, `${s.pluginDir}/marketplace`],
      M_UPDATE,
      P_UPDATE,
    ]);
  });

  test("plan:RC-2-3 the version follows the skill content", async (t) => {
    const s = await setup(t);
    const version = () =>
      JSON.parse(
        fs.readFileSync(
          path.join(s.market, "plexus", ".claude-plugin", "plugin.json"),
          "utf8",
        ),
      ).version;
    await s.install(s.skills);
    const v1 = version();
    fs.appendFileSync(path.join(s.skills[0].path, "SKILL.md"), "More.\n");
    await s.install(s.skills);
    const v2 = version();
    assert.notEqual(v2, v1);
    await s.install(s.skills.slice(0, 1));
    assert.notEqual(version(), v2);
  });

  test("plan:RC-2-4 a subset removes the omitted skills from the plugin", async (t) => {
    const s = await setup(t);
    await s.install(s.skills);
    const r = await s.install(s.skills.slice(1));
    assert.deepEqual(r, {
      ok: true,
      installed: ["plexus-two"],
      namespace: "plexus:",
    });
    const names = Object.keys(tree(s.market));
    assert.ok(names.some((n) => n.startsWith("plexus/skills/plexus-two/")));
    assert.ok(!names.some((n) => n.includes("plexus-one")), names.join());
  });

  test("plan:RC-2-5 an empty list uninstalls, removes the marketplace and its folder", async (t) => {
    const s = await setup(t);
    await s.install(s.skills);
    s.calls.length = 0;
    const r = await s.install([]);
    assert.deepEqual(r, { ok: true, installed: [] });
    assert.deepEqual(s.calls, [UNINSTALL, M_REMOVE]);
    assert.equal(fs.existsSync(s.market), false);
    // Nothing installed is still a success; a later list starts afresh.
    const again = await setup(t, {
      answer: (argv) =>
        argv[2] === "uninstall" || argv[3] === "remove"
          ? {
              exit: 1,
              stderr:
                'Plugin "plexus@plexus-local" not found in installed plugins',
            }
          : {},
    });
    assert.deepEqual(await again.install([]), { ok: true, installed: [] });
    s.calls.length = 0;
    await s.install(s.skills);
    assert.deepEqual(s.calls, [
      [...ADD, `${s.pluginDir}/marketplace`],
      INSTALL,
    ]);
  });

  test("plan:RC-2-6 a failing claude command gives unavailable", async (t) => {
    const s = await setup(t, {
      answer: (argv) =>
        argv[2] === "install" ? { exit: 1, stderr: "network down" } : {},
    });
    const r = await s.install(s.skills);
    assert.equal(r.ok, false);
    assert.equal(r.code, "unavailable");
    assert.match(r.reason, /network down/);
    const u = await setup(t, {
      answer: (argv) =>
        argv[2] === "uninstall" ? { exit: 1, stderr: "permission denied" } : {},
    });
    const none = await u.install([]);
    assert.equal(none.code, "unavailable");
  });

  test("plan:RC-2-14 a failed first call is retried as a first call", async (t) => {
    /** @type {(argv: string[]) => any} */
    let answer = (argv) =>
      argv[3] === "add" ? { exit: 1, stderr: "spawn claude ENOENT" } : {};
    const s = await setup(t, { answer: (argv) => answer(argv) });
    const ADD_DIR = [...ADD, `${s.pluginDir}/marketplace`];
    const failed = await s.install(s.skills);
    assert.equal(failed.code, "unavailable");
    assert.equal(fs.existsSync(s.market), false);
    s.calls.length = 0;
    answer = () => ({});
    const r = await s.install(s.skills);
    assert.deepEqual(r, {
      ok: true,
      installed: ["plexus-one", "plexus-two"],
      namespace: "plexus:",
    });
    assert.deepEqual(s.calls, [ADD_DIR, INSTALL]);

    // Add succeeded but install failed: the retry's add answers "already".
    const u = await setup(t, {
      answer: (argv) => answer(argv),
    });
    answer = (argv) =>
      argv[2] === "install" ? { exit: 1, stderr: "network down" } : {};
    assert.equal((await u.install(u.skills)).code, "unavailable");
    u.calls.length = 0;
    answer = (argv) =>
      argv[3] === "add"
        ? {
            exit: 1,
            stderr: "Marketplace 'plexus-local' is already installed",
          }
        : {};
    const again = await u.install(u.skills);
    assert.equal(again.ok, true);
    assert.deepEqual(u.calls, [
      [...ADD, `${u.pluginDir}/marketplace`],
      INSTALL,
    ]);
  });

  test("plan:RC-2-7 claude_bin is the command the plugin runs", async (t) => {
    const s = await setup(t, { config: { claude_bin: "/opt/claude" } });
    await s.install(s.skills);
    assert.deepEqual(
      s.calls.map((c) => c[0]),
      ["/opt/claude", "/opt/claude"],
    );
  });

  test("plan:RC-2-8 installSkills params of the wrong shape are invalid and run nothing", async (t) => {
    const s = await setup(t);
    for (const [params, field] of /** @type {[any, string][]} */ ([
      [{ skills: "all", mcp_command: MCP }, "/skills"],
      [
        { skills: [{ name: "Bad Name", path: "/x" }], mcp_command: MCP },
        "/skills/0/name",
      ],
      [
        { skills: [{ name: "ok", path: 3 }], mcp_command: MCP },
        "/skills/0/path",
      ],
      [{ skills: [], mcp_command: [] }, "/mcp_command"],
      [{ skills: [] }, "/mcp_command"],
    ])) {
      const r = await /** @type {any} */ (s.p).installSkills(params, s.ctx);
      assert.equal(r.code, "invalid", JSON.stringify(params));
      assert.equal(r.field, field, JSON.stringify(params));
    }
    assert.deepEqual(s.calls, []);
  });
});
