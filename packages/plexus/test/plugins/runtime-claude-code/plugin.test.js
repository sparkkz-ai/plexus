// RC-1: runtime-claude-code model, launch and permissions (plugin/runtime.md
// 1 to 4 and 6), called on the plugin object without a process.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { v1Policy } from "plexus-plugin-testkit";
import {
  claudeRoot,
  createPlugin,
} from "../../../plugins/runtime-claude-code/src/plugin.js";
import { createTempFolders } from "../../helpers/folders.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = path.join(HERE, "home");
const NO_HOME = path.join(HERE, "no-such-home");
const ROLES = ["orchestrator", "job_orchestrator", "worker", "poll"];
const POSIX = {
  data_dir: "/Users/alice/plexus-data",
  config_dir: "/Users/alice/.config/plexus",
  cache_dir: "/Users/alice/Library/Caches/plexus",
};
const WINDOWS = {
  data_dir: "C:\\Users\\alice\\plexus-data",
  config_dir: "C:\\Users\\alice\\AppData\\Roaming\\plexus",
  cache_dir: "C:\\Users\\alice\\AppData\\Local\\plexus",
};

/** @param {{config?: any, home?: string}} [o] */
async function plugin(o = {}) {
  const p = createPlugin({ homedir: () => o.home ?? NO_HOME, env: {} });
  const init = await p.init({ config: o.config ?? {} });
  assert.equal(init.ok, true);
  return p;
}

/** @param {string} role @param {Record<string, unknown>} [extra] */
function params(role, extra = {}) {
  return {
    role,
    policy: v1Policy(role),
    plexus_command: ["plexus"],
    mcp_command: ["plexus", "mcp"],
    ...POSIX,
    ...extra,
  };
}

/**
 * Role `poll`'s policy with its schedule's `mcp_read`, as the core builds it:
 * each server joins the MCP deny's `except`, each tool is an allow.
 * @param {{server: string, tools: string[]}[]} reads
 */
function pollPolicy(reads) {
  return [
    ...v1Policy("poll").map((/** @type {any} */ r) =>
      r.action.mcp === "*"
        ? {
            ...r,
            action: {
              mcp: "*",
              except: ["plexus", ...reads.map((x) => x.server)],
            },
          }
        : r,
    ),
    ...reads.flatMap(({ server, tools }) =>
      tools.map((tool) => ({ action: { mcp: server, tool }, effect: "allow" })),
    ),
  ];
}

/** @param {any} result */
function settings(result) {
  const file = result.launch.files.find(
    (/** @type {any} */ f) => f.name === "settings.json",
  );
  assert.ok(file, "no settings.json launch file");
  return JSON.parse(file.content).permissions;
}

/** @param {any} result */
function folderSettings(result) {
  const file = result.folder.find(
    (/** @type {any} */ f) => f.path === ".claude/settings.local.json",
  );
  assert.ok(file, "no .claude/settings.local.json folder file");
  return JSON.parse(file.content).permissions;
}

describe("runtime-claude-code model", () => {
  test("plan:RC-1-1 each tier gives the CLI alias, an override wins, an unknown tier is invalid", async () => {
    const p = await plugin();
    assert.deepEqual(await p.model({ tier: "cheap" }), {
      ok: true,
      id: "haiku",
    });
    assert.deepEqual(await p.model({ tier: "default" }), {
      ok: true,
      id: "sonnet",
    });
    assert.deepEqual(await p.model({ tier: "deep" }), { ok: true, id: "opus" });
    const o = await plugin({ config: { models: { deep: "claude-opus-x" } } });
    assert.deepEqual(await o.model({ tier: "deep" }), {
      ok: true,
      id: "claude-opus-x",
    });
    assert.deepEqual(await o.model({ tier: "cheap" }), {
      ok: true,
      id: "haiku",
    });
    assert.deepEqual(await p.model({ tier: "orchestrator" }), {
      ok: true,
      id: "sonnet",
    });
    const d = await plugin({ config: { models: { default: "sonnet-x" } } });
    assert.deepEqual(await d.model({ tier: "orchestrator" }), {
      ok: true,
      id: "sonnet-x",
    });
    const set = await plugin({ config: { models: { orchestrator: "haiku" } } });
    assert.deepEqual(await set.model({ tier: "orchestrator" }), {
      ok: true,
      id: "haiku",
    });
    for (const tier of ["huge", 3, undefined]) {
      const r = await p.model({ tier });
      assert.equal(r.ok, false);
      assert.equal(r.code, "invalid");
      assert.equal(r.field, "/tier");
    }
  });
});

describe("runtime-claude-code launch", () => {
  const base = {
    role: "worker",
    prompt: "- Fix the build",
    model: "sonnet",
    cwd: "/work/app",
    name: "fix-build",
    permission_argv: ["--settings", "/p/settings.json"],
  };

  test("plan:RC-1-2 interactive and unattended argv", async () => {
    const p = await plugin();
    assert.deepEqual(await p.launch({ ...base, interactive: true }), {
      ok: true,
      argv: [
        "claude",
        "--bg",
        "--name",
        "fix-build",
        "--model",
        "sonnet",
        "--settings",
        "/p/settings.json",
        "--",
        "- Fix the build",
      ],
      env: {},
    });
    assert.deepEqual(
      await p.launch({ ...base, role: "poll", interactive: false }),
      {
        ok: true,
        argv: [
          "claude",
          "-p",
          "- Fix the build",
          "--model",
          "sonnet",
          "--output-format",
          "text",
          "--permission-prompts",
          "none",
          "--settings",
          "/p/settings.json",
        ],
        env: {},
      },
    );
    const json = await p.launch({
      ...base,
      interactive: false,
      output: "json",
    });
    assert.deepEqual(json.argv.slice(5, 7), ["--output-format", "json"]);
    const bin = await plugin({ config: { claude_bin: "/opt/bin/claude" } });
    const r = await bin.launch({ ...base, interactive: true });
    assert.equal(r.argv[0], "/opt/bin/claude");
  });

  test("plan:RC-1-3 a 20 000-character prompt goes exactly on stdin", async () => {
    const p = await plugin();
    const prompt = `-${'x\u00fc"$`\n'.repeat(4000)}`.slice(0, 20000);
    assert.equal(prompt.length, 20000);
    const i = await p.launch({ ...base, prompt, interactive: true });
    assert.equal(i.stdin, prompt);
    assert.deepEqual(i.argv, [
      "claude",
      "--bg",
      "--name",
      "fix-build",
      "--model",
      "sonnet",
      "--settings",
      "/p/settings.json",
    ]);
    const u = await p.launch({ ...base, prompt, interactive: false });
    assert.equal(u.stdin, prompt);
    assert.deepEqual(u.argv.slice(0, 3), ["claude", "-p", "--model"]);
    assert.ok(!u.argv.includes(prompt));
    const edge = "y".repeat(8000);
    const e = await p.launch({ ...base, prompt: edge, interactive: true });
    assert.equal(e.stdin, undefined);
    assert.equal(e.argv.at(-1), edge);
  });

  test("plan:RC-1-9b MCP: folder form also denies the servers of enabled Claude Code plugins, not plexus's own", async (t) => {
    const { rootDir } = await createTempFolders(t);
    const cfg = path.join(rootDir, "claude-config");
    const put = (/** @type {string} */ file, /** @type {unknown} */ doc) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(doc));
    };
    const install = (/** @type {string} */ name, /** @type {string} */ dir) => {
      const root = path.join(cfg, "plugins", "cache", dir);
      put(path.join(root, ".claude-plugin", "plugin.json"), { name });
      return root;
    };
    const chat = install("chat", "chat");
    put(path.join(chat, ".mcp.json"), { mcpServers: { chat: {} } });
    const browser = install("browser", "browser");
    put(path.join(browser, ".mcp.json"), { browser: {}, "second-one": {} });
    const kit = install("kit-tools", "kit-tools");
    put(path.join(kit, ".claude-plugin", "plugin.json"), {
      name: "kit-tools",
      mcpServers: { inline: {} },
    });
    const own = install("plexus", "plexus");
    put(path.join(own, ".mcp.json"), { mcpServers: { plexus: {} } });
    const off = install("off", "off");
    put(path.join(off, ".mcp.json"), { mcpServers: { off: {} } });
    const bare = install("bare", "bare");
    put(path.join(cfg, "settings.json"), {
      enabledPlugins: {
        "chat@m": true,
        "browser@m": true,
        "kit-tools@m": true,
        "plexus@m": true,
        "off@m": false,
        "bare@m": true,
        "gone@m": true,
      },
    });
    put(path.join(cfg, "plugins", "installed_plugins.json"), {
      plugins: {
        "chat@m": [{ installPath: chat }],
        "browser@m": [{ installPath: browser }],
        "kit-tools@m": [{ installPath: kit }],
        "plexus@m": [{ installPath: own }],
        "off@m": [{ installPath: off }],
        "bare@m": [{ installPath: bare }],
      },
    });
    const run = async (/** @type {Record<string, string>} */ env) => {
      const p = createPlugin({ homedir: () => HOME, env });
      assert.equal((await p.init({ config: {} })).ok, true);
      return p.permissions(params("worker"));
    };
    const mcpDeny = (/** @type {any} */ r) =>
      folderSettings(r).deny.filter((/** @type {string} */ x) =>
        x.startsWith("mcp__"),
      );
    const w = await run({ CLAUDE_CONFIG_DIR: cfg });
    assert.deepEqual(mcpDeny(w), [
      "mcp__kit-home",
      "mcp__kit-project",
      "mcp__plugin_browser_browser",
      "mcp__plugin_browser_second-one",
      "mcp__plugin_chat_chat",
      "mcp__plugin_kit-tools_inline",
    ]);
    assert.ok(folderSettings(w).allow.includes("mcp__plugin_plexus_plexus"));
    assert.ok(
      w.unmapped.some((/** @type {any} */ u) =>
        /enabled plugins; claude\.ai connector/.test(u.note),
      ),
    );
    // Without CLAUDE_CONFIG_DIR the folder is ~/.claude under the home.
    assert.deepEqual(mcpDeny(await run({})), [
      "mcp__kit-home",
      "mcp__kit-project",
    ]);
  });

  test("plan:RC-1-10 launch params of the wrong shape are invalid", async () => {
    const p = await plugin();
    for (const [bad, field] of /** @type {[any, string][]} */ ([
      [{ ...base, interactive: "yes" }, "/interactive"],
      [{ ...base, interactive: true, prompt: "" }, "/prompt"],
      [{ ...base, interactive: true, role: "boss" }, "/role"],
      [
        { ...base, interactive: true, permission_argv: [1] },
        "/permission_argv",
      ],
      [{ ...base, interactive: false, output: "xml" }, "/output"],
      [{ ...base, interactive: true, model: 7 }, "/model"],
    ])) {
      const r = await p.launch(bad);
      assert.equal(r.code, "invalid", JSON.stringify(bad));
      assert.equal(r.field, field);
    }
  });
});

describe("runtime-claude-code permissions", () => {
  test("behaviour:ZN-07 worker files deny the config folder, job.md, actions/ and .plexus/ and allow notes/, work/ and attachments/", async () => {
    const p = await plugin({ home: HOME });
    const r = await p.permissions(params("worker"));
    assert.equal(r.ok, true);
    for (const s of [settings(r), folderSettings(r)]) {
      const edits = (/** @type {string[]} */ l) =>
        l.filter((x) => x.startsWith("Edit("));
      assert.deepEqual(edits(s.allow), [
        "Edit(//Users/alice/plexus-data/jobs/*/notes/**)",
        "Edit(//Users/alice/plexus-data/jobs/*/runs/*/work/**)",
        "Edit(//Users/alice/plexus-data/jobs/*/runs/*/attachments/**)",
      ]);
      for (const deny of [
        "Edit(//Users/alice/.config/plexus/**)",
        "Edit(//Users/alice/plexus-data/jobs/*/job.md)",
        "Edit(//Users/alice/plexus-data/actions/**)",
        "Edit(//Users/alice/plexus-data/.plexus/**)",
      ]) {
        assert.ok(s.deny.includes(deny), deny);
      }
      for (const a of edits(s.allow)) {
        assert.ok(!s.deny.includes(a), a);
      }
    }
  });

  test("plan:RC-1-4 path rules are root-anchored with // on POSIX and Windows", async () => {
    assert.equal(claudeRoot("/Users/alice/data"), "//Users/alice/data");
    assert.equal(claudeRoot("/Users/alice/data/"), "//Users/alice/data");
    assert.equal(claudeRoot("/"), "/");
    assert.equal(claudeRoot("C:\\Users\\alice\\data"), "//c/Users/alice/data");
    assert.equal(claudeRoot("D:/Cache/plexus\\"), "//d/Cache/plexus");
    assert.equal(claudeRoot("C:\\"), "//c");
    assert.equal(claudeRoot("relative/data"), null);
    assert.equal(claudeRoot("\\\\server\\share"), null);
    const p = await plugin();
    const win = settings(await p.permissions(params("worker", WINDOWS)));
    assert.ok(
      win.deny.includes("Edit(//c/Users/alice/AppData/Roaming/plexus/**)"),
    );
    assert.ok(
      win.deny.includes(
        "Read(//c/Users/alice/plexus-data/.plexus/agent.token)",
      ),
    );
    assert.ok(
      win.deny.includes(
        "Read(//c/Users/alice/AppData/Local/plexus/sessions/**)",
      ),
    );
    assert.ok(
      win.allow.includes("Edit(//c/Users/alice/plexus-data/jobs/*/notes/**)"),
    );
    const posix = settings(await p.permissions(params("worker")));
    assert.ok(
      posix.deny.includes(
        "Read(//Users/alice/Library/Caches/plexus/sessions/**)",
      ),
    );
    for (const rule of [
      ...win.allow,
      ...win.deny,
      ...posix.allow,
      ...posix.deny,
    ]) {
      assert.ok(!rule.includes("\\"), rule);
      assert.ok(!rule.includes("///"), rule);
      assert.ok(!/\/\/[A-Za-z]:/.test(rule), rule);
      assert.ok(!rule.startsWith("Write("), rule);
    }
    const bad = await p.permissions(params("worker", { data_dir: "data" }));
    assert.equal(bad.code, "invalid");
    assert.equal(bad.field, "/data_dir");
  });

  test("plan:RC-1-5 shell rules and the secret store become Bash(<prefix>:*) rules", async () => {
    const p = await plugin();
    const s = settings(
      await p.permissions(
        params("worker", {
          plexus_command: ["node", "/opt/plexus/bin/plexus.js"],
          policy: [
            ...v1Policy("worker"),
            { action: { shell: ["gh", "pr", "create"] }, effect: "deny" },
            { action: { shell: ["gh", "pr", "merge"] }, effect: "ask" },
          ],
        }),
      ),
    );
    assert.deepEqual(s.allow.slice(0, 3), [
      "Bash(node /opt/plexus/bin/plexus.js:*)",
      "mcp__plexus",
      "mcp__plugin_plexus_plexus",
    ]);
    for (const deny of [
      "Bash(git push:*)",
      "Bash(plexus open:*)",
      "Bash(plexus init:*)",
      "Bash(plexus restore:*)",
      "Bash(plexus uninstall:*)",
      "Bash(plexus start --break-lock:*)",
      "Bash(security find-generic-password:*)",
      "Bash(security find-internet-password:*)",
      "Bash(security dump-keychain:*)",
      "Bash(secret-tool lookup:*)",
      "Bash(cmdkey:*)",
      "Bash(gh pr create:*)",
    ]) {
      assert.ok(s.deny.includes(deny), deny);
    }
    assert.deepEqual(s.ask, ["Bash(gh pr merge:*)"]);
  });

  test("iter:ASK-7 role quick reads and edits nothing; a git deny also covers `git -C <folder>`", async () => {
    const p = await plugin({ home: HOME });
    const policy = [
      { action: { shell: ["git", "commit"] }, effect: "deny" },
      { action: { shell: ["rm"] }, effect: "deny" },
    ];
    const quick = await p.permissions(params("quick", { policy }));
    assert.equal(quick.ok, true, JSON.stringify(quick));
    for (const s of [settings(quick), folderSettings(quick)]) {
      assert.deepEqual(s.allow.slice(0, 3), ["Read", "Glob", "Grep"]);
      assert.deepEqual(s.deny, [
        "Bash(git commit:*)",
        "Bash(git -C * commit*)",
        "Bash(rm:*)",
        "Edit(//**)",
      ]);
    }
    const worker = await p.permissions(params("worker", { policy }));
    assert.ok(!settings(worker).deny.includes("Edit(//**)"));
  });

  test("plan:RC-1-6 only allows for one MCP server or tool reach role poll", async () => {
    const p = await plugin({ home: HOME });
    for (const role of ["poll"]) {
      const leaky = [
        ...v1Policy(role),
        { action: { mcp: "linear", tool: "get_issue" }, effect: "allow" },
        { action: { mcp: "linear", tool: "list_issues" }, effect: "allow" },
        { action: { write: "jobs/*/notes/**" }, effect: "allow" },
        { action: { shell: ["rm"] }, effect: "allow" },
        { action: { mcp: "*" }, effect: "allow" },
      ];
      const r = await p.permissions(params(role, { policy: leaky }));
      assert.equal(r.ok, true);
      const extra = ["mcp__linear__get_issue", "mcp__linear__list_issues"];
      for (const s of [settings(r), folderSettings(r)]) {
        assert.deepEqual(s.allow, [
          "Read",
          "Glob",
          "Grep",
          "Bash(plexus:*)",
          "mcp__plexus",
          "mcp__plugin_plexus_plexus",
          ...extra,
        ]);
        assert.ok(s.deny.includes("Edit(//**)"));
      }
      for (const rule of leaky.slice(-3)) {
        assert.ok(
          r.unmapped.some(
            (/** @type {any} */ u) =>
              JSON.stringify(u.rule) === JSON.stringify(rule),
          ),
          JSON.stringify(rule),
        );
      }
    }
  });

  test("plan:RC-1-7 deny wins over allow and ask for the same call", async () => {
    const p = await plugin();
    const s = settings(
      await p.permissions(
        params("worker", {
          policy: [
            { action: { write: "jobs/*/notes/**" }, effect: "allow" },
            { action: { write: "jobs/*/notes/**" }, effect: "deny" },
            { action: { shell: ["gh", "pr", "create"] }, effect: "ask" },
            { action: { shell: ["gh", "pr", "create"] }, effect: "deny" },
            { action: { write: "jobs/*/runs/*/work/**" }, effect: "allow" },
            { action: { write: "jobs/**" }, effect: "deny" },
          ],
        }),
      ),
    );
    const notes = "Edit(//Users/alice/plexus-data/jobs/*/notes/**)";
    assert.ok(s.deny.includes(notes));
    assert.ok(!s.allow.includes(notes));
    assert.ok(s.deny.includes("Bash(gh pr create:*)"));
    assert.deepEqual(s.ask, []);
    // A narrower allow under a wider deny stays; Claude Code checks deny first.
    assert.ok(s.deny.includes("Edit(//Users/alice/plexus-data/jobs/**)"));
  });

  test("plan:RC-1-8 the same input gives byte-identical output", async () => {
    const p = await plugin({ home: HOME });
    for (const role of ROLES) {
      for (const dirs of [POSIX, WINDOWS]) {
        const a = await p.permissions(params(role, dirs));
        const b = await (await plugin({ home: HOME })).permissions(
          params(role, dirs),
        );
        assert.equal(JSON.stringify(a), JSON.stringify(b), role);
      }
    }
  });

  test("plan:RC-1-9 MCP: launch form allows only the plexus server; folder form denies the servers in ~/.claude.json", async () => {
    const p = await plugin({ home: HOME });
    const w = await p.permissions(params("worker"));
    assert.deepEqual(w.launch.argv, [
      "--settings",
      "{file:settings.json}",
      "--strict-mcp-config",
      "--mcp-config",
      "{file:mcp.json}",
    ]);
    const mcp = w.launch.files.find(
      (/** @type {any} */ f) => f.name === "mcp.json",
    );
    assert.deepEqual(JSON.parse(mcp.content), {
      mcpServers: { plexus: { command: "plexus", args: ["mcp"] } },
    });
    assert.ok(
      !settings(w).deny.some((/** @type {string} */ x) =>
        x.startsWith("mcp__"),
      ),
    );
    const f = folderSettings(w);
    assert.deepEqual(
      f.deny.filter((/** @type {string} */ x) => x.startsWith("mcp__")),
      ["mcp__kit-home", "mcp__kit-project"],
    );
    assert.deepEqual(
      w.folder.map((/** @type {any} */ x) => x.path),
      [".claude/settings.local.json"],
    );
    const o = await p.permissions(params("orchestrator"));
    assert.deepEqual(o.launch.argv, ["--settings", "{file:settings.json}"]);
    assert.deepEqual(
      o.launch.files.map((/** @type {any} */ x) => x.name),
      ["settings.json"],
    );
    assert.equal(o.folder[0].content, o.launch.files[0].content);
    const none = await (await plugin()).permissions(params("worker"));
    assert.ok(
      !folderSettings(none).deny.some((/** @type {string} */ x) =>
        x.startsWith("mcp__"),
      ),
    );
  });

  test("plan:RC-1-10 permissions params of the wrong shape are invalid", async () => {
    const p = await plugin();
    for (const [extra, field] of /** @type {[any, string][]} */ ([
      [{ role: "boss" }, "/role"],
      [{ policy: "all" }, "/policy"],
      [
        { policy: [{ action: { shell: [] }, effect: "deny" }] },
        "/policy/0/action",
      ],
      [
        { policy: [{ action: { write: "x" }, effect: "maybe" }] },
        "/policy/0/effect",
      ],
      [{ plexus_command: [] }, "/plexus_command"],
      [{ mcp_command: "plexus mcp" }, "/mcp_command"],
      [{ config_dir: 5 }, "/config_dir"],
      [{ cache_dir: "cache" }, "/cache_dir"],
      [
        { policy: [{ action: { mcp: "x", except: ["y"] }, effect: "deny" }] },
        "/policy/0/action",
      ],
      [
        { policy: [{ action: { mcp: "*", tool: "t" }, effect: "deny" }] },
        "/policy/0/action",
      ],
      [
        { policy: [{ action: { mcp: "x", tool: "" }, effect: "deny" }] },
        "/policy/0/action",
      ],
      [
        { policy: [{ action: { mcp: "" }, effect: "deny" }] },
        "/policy/0/action",
      ],
    ])) {
      const r = await p.permissions({ ...params("worker"), ...extra });
      assert.equal(r.code, "invalid", JSON.stringify(extra));
      assert.equal(r.field, field, JSON.stringify(extra));
    }
  });

  test("plan:RC-1-11 every shell, read and write rule is listed in unmapped with its note", async () => {
    const p = await plugin();
    for (const role of ROLES) {
      const policy = v1Policy(role);
      const r = await p.permissions(params(role));
      for (const rule of policy) {
        const u = r.unmapped.find(
          (/** @type {any} */ x) =>
            JSON.stringify(x.rule) === JSON.stringify(rule),
        );
        const a = rule.action;
        if (a.shell || a.read_secret_store)
          assert.equal(u?.note, "prefix only");
        else if (a.write || a.read) assert.equal(u?.note, "file tools only");
        else if (rule.effect === "deny") assert.ok(u?.note);
        else assert.equal(u, undefined);
      }
    }
  });
});

// RC-2: SCR-036 (1) and (3), SCR-037 and the permission-file drift check
// (plugin/runtime.md 4.2, 4.3 and 6).
describe("runtime-claude-code permissions, MCP sources and drift", () => {
  /** @param {any} result */
  const folderJson = (result) => JSON.parse(result.folder[0].content);

  test("plan:RC-2-9 the folder form with an MCP deny turns off project MCP servers", async () => {
    const p = await plugin({ home: HOME });
    for (const role of ROLES) {
      const r = await p.permissions(params(role));
      const doc = folderJson(r);
      const denied = !role.includes("orchestrator");
      if (denied) assert.equal(doc.enableAllProjectMcpServers, false, role);
      else assert.ok(!("enableAllProjectMcpServers" in doc), role);
      // Only the folder form carries it; the launch form uses strict MCP.
      const launch = JSON.parse(r.launch.files[0].content);
      assert.ok(!("enableAllProjectMcpServers" in launch), role);
      // Servers come from ~/.claude.json only, never from a .mcp.json.
      assert.deepEqual(
        doc.permissions.deny.filter((/** @type {string} */ x) =>
          x.startsWith("mcp__"),
        ),
        denied ? ["mcp__kit-home", "mcp__kit-project"] : [],
        role,
      );
    }
  });

  test("plan:RC-2-10 poll: servers excepted from the MCP deny are loaded in the launch form and not denied in the folder form", async () => {
    const p = await plugin({ home: HOME });
    const r = await p.permissions(
      params("poll", {
        policy: pollPolicy([
          { server: "kit-project", tools: ["get_issue"] },
          { server: "kit-home", tools: ["search"] },
        ]),
      }),
    );
    assert.equal(r.ok, true);
    const mcp = r.launch.files.find(
      (/** @type {any} */ f) => f.name === "mcp.json",
    );
    assert.deepEqual(JSON.parse(mcp.content), {
      mcpServers: {
        plexus: { command: "plexus", args: ["mcp"] },
        "kit-project": { command: "kit-project" },
        "kit-home": { command: "kit-home" },
      },
    });
    assert.ok(r.launch.argv.includes("--strict-mcp-config"));
    const doc = folderJson(r);
    assert.deepEqual(
      doc.permissions.deny.filter((/** @type {string} */ x) =>
        x.startsWith("mcp__"),
      ),
      [],
    );
    assert.equal(doc.enableAllProjectMcpServers, false);
    for (const s of [settings(r), doc.permissions]) {
      assert.ok(s.allow.includes("mcp__kit-project__get_issue"));
      assert.ok(s.allow.includes("mcp__kit-home__search"));
    }
    // A tool allow alone excepts nothing: the server stays denied.
    const w = await p.permissions(
      params("worker", {
        policy: [
          ...v1Policy("worker"),
          { action: { mcp: "kit-home", tool: "search" }, effect: "allow" },
        ],
      }),
    );
    assert.ok(folderSettings(w).deny.includes("mcp__kit-home"));
  });

  test("plan:RC-2-11 poll: an excepted server found in neither ~/.claude.json nor an enabled plugin is listed in unmapped", async () => {
    const p = await plugin({ home: HOME });
    const policy = pollPolicy([{ server: "linear", tools: ["get_issue"] }]);
    const r = await p.permissions(params("poll", { policy }));
    const mcp = r.launch.files.find(
      (/** @type {any} */ f) => f.name === "mcp.json",
    );
    assert.deepEqual(Object.keys(JSON.parse(mcp.content).mcpServers), [
      "plexus",
    ]);
    const deny = policy.find((/** @type {any} */ x) => x.action.mcp === "*");
    assert.ok(
      r.unmapped.some(
        (/** @type {any} */ u) =>
          JSON.stringify(u.rule) === JSON.stringify(deny) &&
          u.note.includes("linear"),
      ),
      JSON.stringify(r.unmapped),
    );
  });

  test("plan:RC-2-13 drift: the result changes only when its inputs or ~/.claude.json change", async (t) => {
    const { rootDir } = await createTempFolders(t);
    const home = path.join(rootDir, "home");
    fs.mkdirSync(home);
    const write = (/** @type {any} */ doc) =>
      fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify(doc));
    write({ mcpServers: { one: { command: "one" } } });
    const p = await plugin({ home });
    const written = JSON.stringify(await p.permissions(params("worker")));
    assert.equal(
      JSON.stringify(await p.permissions(params("worker"))),
      written,
    );
    write({ mcpServers: { one: { command: "one" }, two: { command: "two" } } });
    const now = await p.permissions(params("worker"));
    assert.notEqual(JSON.stringify(now), written);
    assert.ok(folderSettings(now).deny.includes("mcp__two"));
  });
});

// Per-server and per-tool MCP rules, plugin servers and twins (runtime.md 4.1
// and 6).
describe("runtime-claude-code per-server and per-tool MCP rules", () => {
  /**
   * A fake home with `~/.claude.json` user servers and enabled plugins, each
   * `{name: {server: definition}}`.
   * @param {any} t
   * @param {Record<string, any>} users
   * @param {Record<string, Record<string, any>>} plugins
   */
  async function fakeHome(t, users, plugins) {
    const { rootDir } = await createTempFolders(t);
    const home = path.join(rootDir, "home");
    const cfg = path.join(home, ".claude");
    const put = (/** @type {string} */ file, /** @type {unknown} */ doc) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(doc));
    };
    put(path.join(home, ".claude.json"), { mcpServers: users });
    /** @type {Record<string, boolean>} */
    const enabledPlugins = {};
    /** @type {Record<string, any>} */
    const installed = {};
    /** @type {Record<string, string>} */
    const roots = {};
    for (const [name, servers] of Object.entries(plugins)) {
      const root = path.join(cfg, "plugins", "cache", "m", name, "1.0.0");
      put(path.join(root, ".claude-plugin", "plugin.json"), { name });
      put(path.join(root, ".mcp.json"), { mcpServers: servers });
      enabledPlugins[`${name}@m`] = true;
      installed[`${name}@m`] = [{ installPath: root }];
      roots[name] = root;
    }
    put(path.join(cfg, "settings.json"), { enabledPlugins });
    put(path.join(cfg, "plugins", "installed_plugins.json"), {
      plugins: installed,
    });
    const p = createPlugin({ homedir: () => home, env: {} });
    assert.equal((await p.init({ config: {} })).ok, true);
    return { p, roots };
  }

  /**
   * Role `role`'s v1 policy with `granted` excepted from the MCP deny, plus
   * `extra` rules.
   * @param {string} role @param {string[]} granted @param {any[]} [extra]
   */
  const grant = (role, granted, extra = []) => [
    ...v1Policy(role).map((/** @type {any} */ r) =>
      r.action.mcp === "*"
        ? { ...r, action: { mcp: "*", except: ["plexus", ...granted] } }
        : r,
    ),
    ...extra,
  ];
  /** @param {any} r */
  const mcpJson = (r) =>
    JSON.parse(
      r.launch.files.find((/** @type {any} */ f) => f.name === "mcp.json")
        .content,
    ).mcpServers;
  /** @param {string[]} list */
  const mcpOnly = (list) => list.filter((x) => x.startsWith("mcp__")).sort();

  test("plan:MCP-RULES-1 {mcp, tool} allow, deny and ask map to mcp__<server>__<tool> in both forms", async () => {
    const p = await plugin({ home: HOME });
    const w = await p.permissions(
      params("worker", {
        policy: grant(
          "worker",
          ["kit-home"],
          [
            { action: { mcp: "kit-home", tool: "write" }, effect: "deny" },
            { action: { mcp: "kit-home", tool: "search" }, effect: "allow" },
          ],
        ),
      }),
    );
    for (const s of [settings(w), folderSettings(w)]) {
      assert.ok(s.allow.includes("mcp__kit-home__search"));
      assert.ok(s.deny.includes("mcp__kit-home__write"));
      assert.ok(!s.allow.includes("mcp__kit-home"));
    }
    assert.deepEqual(mcpOnly(folderSettings(w).deny), [
      "mcp__kit-home__write",
      "mcp__kit-project",
    ]);
    assert.deepEqual(mcpJson(w), {
      plexus: { command: "plexus", args: ["mcp"] },
      "kit-home": { command: "kit-home" },
    });
    // A whole-server allow, and a coordinator's tool ask.
    const o = await p.permissions(
      params("orchestrator", {
        policy: [
          ...v1Policy("orchestrator"),
          { action: { mcp: "kit-home", tool: "write" }, effect: "ask" },
          { action: { mcp: "kit-home" }, effect: "allow" },
        ],
      }),
    );
    for (const s of [settings(o), folderSettings(o)]) {
      assert.deepEqual(s.ask, ["mcp__kit-home__write"]);
      assert.ok(s.allow.includes("mcp__kit-home"));
    }
  });

  test("plan:MCP-RULES-2 a plugin-form rule maps to mcp__plugin_<plugin>_<server> and excepts the plugin server", async (t) => {
    const chat = { type: "http", url: "https://chat.example.com/mcp" };
    const { p } = await fakeHome(
      t,
      {},
      {
        chat: { chat },
        other: {
          other: { type: "http", url: "https://other.example.com/mcp" },
        },
      },
    );
    const r = await p.permissions(
      params("worker", {
        policy: grant(
          "worker",
          ["plugin:chat:chat"],
          [
            {
              action: { mcp: "plugin:chat:chat", tool: "post" },
              effect: "deny",
            },
            { action: { mcp: "plugin:chat:chat" }, effect: "allow" },
          ],
        ),
      }),
    );
    for (const s of [settings(r), folderSettings(r)]) {
      assert.ok(s.allow.includes("mcp__plugin_chat_chat"));
      assert.ok(s.deny.includes("mcp__plugin_chat_chat__post"));
    }
    assert.deepEqual(mcpOnly(folderSettings(r).deny), [
      "mcp__plugin_chat_chat__post",
      "mcp__plugin_other_other",
    ]);
    // Launch form: the same key Claude Code stores the login under, and the
    // definition exactly as found.
    assert.deepEqual(mcpJson(r), {
      plexus: { command: "plexus", args: ["mcp"] },
      "plugin:chat:chat": chat,
    });
  });

  test("plan:MCP-RULES-3 a plugin definition is copied into mcp.json with CLAUDE_PLUGIN_ROOT replaced and env set", async (t) => {
    const tools = {
      type: "stdio",
      command: "node",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code's variable
      args: ["${CLAUDE_PLUGIN_ROOT}/server.mjs", "--flag"],
      env: { MODE: "read" },
    };
    const { p, roots } = await fakeHome(t, {}, { "kit-tools": { tools } });
    const root = roots["kit-tools"];
    const r = await p.permissions(
      params("poll", {
        policy: pollPolicy([
          { server: "plugin:kit-tools:tools", tools: ["list"] },
        ]),
      }),
    );
    assert.deepEqual(mcpJson(r)["plugin:kit-tools:tools"], {
      type: "stdio",
      command: "node",
      args: [`${root}/server.mjs`, "--flag"],
      env: { MODE: "read", CLAUDE_PLUGIN_ROOT: root },
    });
    for (const s of [settings(r), folderSettings(r)])
      assert.ok(s.allow.includes("mcp__plugin_kit-tools_tools__list"));
    assert.deepEqual(mcpOnly(folderSettings(r).deny), []);
    // Without the exception the plugin server stays denied and is not loaded.
    const w = await p.permissions(params("worker"));
    assert.deepEqual(mcpOnly(folderSettings(w).deny), [
      "mcp__plugin_kit-tools_tools",
    ]);
    assert.deepEqual(Object.keys(mcpJson(w)), ["plexus"]);
  });

  test("plan:MCP-RULES-4 a twin gets every rule under both prefixes and is excepted under both", async (t) => {
    const stash = { command: "stash-mcp", args: ["serve"] };
    const wiki = { type: "http", url: "https://wiki.example.com/mcp" };
    const { p } = await fakeHome(
      t,
      { stash, wiki, solo: { command: "solo" } },
      {
        stash: { "stash-srv": { ...stash, env: { X: "1" } } },
        wiki: { wiki: { ...wiki, headers: { A: "b" } } },
        solo: { solo: { command: "solo", args: ["--plugin"] } },
      },
    );
    const r = await p.permissions(
      params("worker", {
        policy: grant(
          "worker",
          ["stash", "plugin:wiki:wiki", "solo"],
          [
            {
              action: { mcp: "plugin:stash:stash-srv", tool: "write" },
              effect: "deny",
            },
            { action: { mcp: "wiki", tool: "edit" }, effect: "deny" },
            { action: { mcp: "stash" }, effect: "allow" },
            { action: { mcp: "plugin:wiki:wiki" }, effect: "allow" },
            { action: { mcp: "solo" }, effect: "allow" },
          ],
        ),
      }),
    );
    for (const s of [settings(r), folderSettings(r)]) {
      for (const rule of [
        "mcp__stash",
        "mcp__plugin_stash_stash-srv",
        "mcp__wiki",
        "mcp__plugin_wiki_wiki",
        "mcp__solo",
      ])
        assert.ok(s.allow.includes(rule), rule);
      for (const rule of [
        "mcp__plugin_stash_stash-srv__write",
        "mcp__stash__write",
        "mcp__wiki__edit",
        "mcp__plugin_wiki_wiki__edit",
      ])
        assert.ok(s.deny.includes(rule), rule);
      // Different args: not a twin.
      assert.ok(!s.allow.includes("mcp__plugin_solo_solo"));
    }
    assert.deepEqual(
      mcpOnly(folderSettings(r).deny).filter((x) => !x.includes("__", 5)),
      ["mcp__plugin_solo_solo"],
    );
    // The launch form loads only the granted name.
    assert.deepEqual(Object.keys(mcpJson(r)), [
      "plexus",
      "stash",
      "plugin:wiki:wiki",
      "solo",
    ]);
  });
});
