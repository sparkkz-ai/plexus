// runtime-claude-code: model, launch, permissions and installSkills
// (plugin/runtime.md 1 to 6).

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_MODELS = Object.freeze({
  cheap: "haiku",
  default: "sonnet",
  deep: "opus",
});
const ROLES = Object.freeze([
  "orchestrator",
  "job_orchestrator",
  "worker",
  "poll",
  "quick",
]);
const EFFECTS = Object.freeze(["deny", "ask", "allow"]);
const FOLDERS = Object.freeze(["data", "config", "cache"]);
const LONG_PROMPT = 8000;
const SETTINGS_FILE = "settings.json";
const MCP_FILE = "mcp.json";
const FOLDER_SETTINGS = ".claude/settings.local.json";
const PLEXUS_MCP = Object.freeze(["mcp__plexus", "mcp__plugin_plexus_plexus"]);
const READ_TOOLS = Object.freeze(["Read", "Glob", "Grep"]);
const SECRET_STORE = Object.freeze([
  "Bash(security find-generic-password:*)",
  "Bash(security find-internet-password:*)",
  "Bash(security dump-keychain:*)",
  "Bash(secret-tool lookup:*)",
  "Bash(cmdkey:*)",
]);
const NOTE = Object.freeze({
  prefix: "prefix only",
  file: "file tools only",
  mcpFolder:
    "folder form denies only servers named in ~/.claude.json and enabled plugins; claude.ai connector servers and servers Claude Code adds itself are not covered",
  mcpAllow: "an allow for every MCP server is not written",
});

/**
 * @typedef {{ok: false, code: string, reason: string, field?: string}} Fail
 * @typedef {{action: any, effect: "deny" | "ask" | "allow"}} Rule
 * @typedef {{allow: string[], deny: string[], ask: string[]}} Lists
 */

/** @param {string} field @param {string} reason @returns {Fail} */
const invalid = (field, reason) => ({
  ok: false,
  code: "invalid",
  reason,
  field,
});

/** @param {unknown} v @returns {v is string} */
const isString = (v) => typeof v === "string";

/** @param {unknown} v @returns {v is string[]} */
const isStrings = (v) => Array.isArray(v) && v.every(isString);

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The root-anchored form Claude Code gives an absolute folder in a path rule
 * (runtime.md 6): `/Users/a` becomes `//Users/a` and `C:\Users\a` becomes
 * `//c/Users/a`. Claude Code strips one leading `/`, so `//C:/…` and `///…`
 * would not match. Null for a path that is neither.
 * @param {string} dir
 * @returns {string | null}
 */
export function claudeRoot(dir) {
  const drive = /^([A-Za-z]):(?:[\\/]|$)/.exec(dir);
  if (drive) {
    const rest = dir
      .slice(2)
      .replace(/[\\/]+/g, "/")
      .replace(/\/+$/, "");
    return `//${drive[1].toLowerCase()}${rest}`;
  }
  if (dir.startsWith("/") && !dir.startsWith("//")) {
    return `/${dir.replace(/\/+/g, "/").replace(/\/+$/, "")}`;
  }
  return null;
}

/**
 * The field of the first problem in a policy rule, or null.
 * @param {unknown} rule @param {string} at
 */
function ruleProblem(rule, at) {
  if (!isObject(rule)) return at;
  const extra = Object.keys(rule).filter(
    (k) => k !== "action" && k !== "effect",
  );
  if (extra.length) return `${at}/${extra[0]}`;
  if (!EFFECTS.includes(rule.effect)) return `${at}/effect`;
  const a = rule.action;
  const bad = `${at}/action`;
  if (!isObject(a)) return bad;
  const keys = Object.keys(a);
  const only = (/** @type {string[]} */ allowed) =>
    keys.every((k) => allowed.includes(k));
  if ("shell" in a)
    return only(["shell"]) && isStrings(a.shell) && a.shell.length > 0
      ? null
      : bad;
  if ("mcp" in a) {
    if (!isString(a.mcp) || a.mcp.length === 0) return bad;
    // `except` goes only with every server, `tool` only with one.
    return a.mcp === "*"
      ? only(["mcp", "except"]) &&
        (a.except === undefined || isStrings(a.except))
        ? null
        : bad
      : only(["mcp", "tool"]) &&
          (a.tool === undefined || (isString(a.tool) && a.tool.length > 0))
        ? null
        : bad;
  }
  for (const kind of ["write", "read"]) {
    if (kind in a)
      return only([kind, "folder"]) &&
        isString(a[kind]) &&
        a[kind].length > 0 &&
        (a.folder === undefined || FOLDERS.includes(a.folder))
        ? null
        : bad;
  }
  if ("read_secret_store" in a)
    return only(["read_secret_store"]) && a.read_secret_store === true
      ? null
      : bad;
  return bad;
}

/** @param {any} p @returns {Fail | null} */
function checkPermissionsParams(p) {
  if (!isObject(p)) return invalid("", "params must be an object");
  if (!ROLES.includes(p.role)) return invalid("/role", "unknown role");
  if (!Array.isArray(p.policy))
    return invalid("/policy", "policy must be an array");
  for (let i = 0; i < p.policy.length; i++) {
    const field = ruleProblem(p.policy[i], `/policy/${i}`);
    if (field) return invalid(field, "not a policy rule");
  }
  if (!isStrings(p.plexus_command) || p.plexus_command.length === 0)
    return invalid(
      "/plexus_command",
      "plexus_command must be a non-empty argv",
    );
  if (p.mcp_command !== undefined && !isStrings(p.mcp_command))
    return invalid("/mcp_command", "mcp_command must be an argv");
  for (const key of ["data_dir", "config_dir", "cache_dir"]) {
    if (!isString(p[key]) || claudeRoot(p[key]) === null)
      return invalid(`/${key}`, `${key} must be an absolute path`);
  }
  return null;
}

/**
 * @template T
 * @param {() => T} f
 * @returns {() => T} `f`, called at most once
 */
function once(f) {
  /** @type {{value: T} | null} */
  let got = null;
  return () => {
    if (!got) got = { value: f() };
    return got.value;
  };
}

/** @param {string[]} list */
const unique = (list) => [...new Set(list)];

/**
 * The settings JSON for one set of rule lists. A deny wins over an ask or an
 * allow of the same rule, and an ask over an allow (runtime.md 4.1).
 * @param {Lists} lists
 * @param {Record<string, unknown>} [extra] further top-level settings
 */
function settingsJson(lists, extra = {}) {
  const deny = unique(lists.deny);
  const ask = unique(lists.ask).filter((r) => !deny.includes(r));
  const allow = unique(lists.allow).filter(
    (r) => !deny.includes(r) && !ask.includes(r),
  );
  const doc = { permissions: { allow, deny, ask }, ...extra };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/**
 * The user's `~/.claude.json`, or null when it is missing or unreadable.
 * @param {string} home
 * @returns {Record<string, any> | null}
 */
function readClaudeJson(home) {
  try {
    const doc = JSON.parse(
      fs.readFileSync(path.join(home, ".claude.json"), "utf8"),
    );
    return isObject(doc) ? doc : null;
  } catch {
    return null;
  }
}

/** @param {string} n */
const safe = (n) => n.replace(/[^A-Za-z0-9_-]/g, "_");

const PLUGIN_SERVER = /^plugin:([^:]+):([^:]+)$/;

/**
 * @typedef {{plugin: string, server: string, rule: string, definition: Record<string, any>}} PluginServer
 */

/**
 * Replaces `${CLAUDE_PLUGIN_ROOT}` in every string of a plugin server
 * definition, as Claude Code does for a plugin's own servers.
 * @param {unknown} v @param {string} root
 * @returns {any}
 */
function substituteRoot(v, root) {
  // biome-ignore lint/suspicious/noTemplateCurlyInString: Claude Code's variable
  if (isString(v)) return v.split("${CLAUDE_PLUGIN_ROOT}").join(root);
  if (Array.isArray(v)) return v.map((x) => substituteRoot(x, root));
  if (isObject(v))
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, substituteRoot(x, root)]),
    );
  return v;
}

/**
 * The MCP servers of the plugins enabled in Claude Code's `settings.json`. A
 * plugin server's tools are `mcp__plugin_<plugin>_<server>__<tool>`, so its
 * `rule` is `mcp__plugin_<plugin>_<server>`. Servers come from the plugin's
 * `.mcp.json` (wrapped in `mcpServers` or bare) and from `mcpServers` in its
 * `.claude-plugin/plugin.json`. `definition` is the server's entry with
 * `${CLAUDE_PLUGIN_ROOT}` replaced by the plugin's `installPath`; a stdio
 * server also gets `env.CLAUDE_PLUGIN_ROOT`, which Claude Code does not set
 * for a server from `--mcp-config`. Plexus's own server is left out.
 * Unreadable files give no servers.
 * @param {string} configDir Claude Code's config folder (`~/.claude`)
 * @returns {PluginServer[]}
 */
function pluginServers(configDir) {
  /** @param {string} file @returns {Record<string, any> | null} */
  const readJson = (file) => {
    try {
      const doc = JSON.parse(fs.readFileSync(file, "utf8"));
      return isObject(doc) ? doc : null;
    } catch {
      return null;
    }
  };
  const enabled = readJson(path.join(configDir, SETTINGS_FILE))?.enabledPlugins;
  const installed = readJson(
    path.join(configDir, "plugins", "installed_plugins.json"),
  )?.plugins;
  if (!isObject(enabled) || !isObject(installed)) return [];
  /** @type {Map<string, PluginServer>} */
  const found = new Map();
  for (const key of Object.keys(enabled).sort()) {
    if (enabled[key] !== true) continue;
    const entries = Array.isArray(installed[key]) ? installed[key] : [];
    for (const entry of entries) {
      const dir =
        isObject(entry) && isString(entry.installPath)
          ? entry.installPath
          : null;
      if (!dir) continue;
      const manifest = readJson(
        path.join(dir, ".claude-plugin", "plugin.json"),
      );
      const plugin = isString(manifest?.name)
        ? manifest.name
        : key.split("@")[0];
      const mcp = readJson(path.join(dir, ".mcp.json"));
      const maps = [
        isObject(mcp?.mcpServers) ? mcp.mcpServers : mcp,
        manifest?.mcpServers,
      ].filter(isObject);
      for (const map of maps) {
        for (const server of Object.keys(map)) {
          if (!isObject(map[server])) continue;
          const rule = `mcp__plugin_${safe(plugin)}_${safe(server)}`;
          if (PLEXUS_MCP.includes(rule) || found.has(rule)) continue;
          const definition = substituteRoot(map[server], dir);
          if (isString(definition.command))
            definition.env = {
              ...(isObject(definition.env) ? definition.env : {}),
              CLAUDE_PLUGIN_ROOT: dir,
            };
          found.set(rule, { plugin, server, rule, definition });
        }
      }
    }
  }
  return [...found.values()].sort((a, b) =>
    a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0,
  );
}

/**
 * The rule prefix of a server as Claude Code names it: `mcp__<name>` for a
 * user or project server, `mcp__plugin_<plugin>_<server>` for
 * `plugin:<plugin>:<server>`.
 * @param {string} name
 */
function rulePrefix(name) {
  const m = PLUGIN_SERVER.exec(name);
  return m ? `mcp__plugin_${safe(m[1])}_${safe(m[2])}` : `mcp__${name}`;
}

/**
 * Whether Claude Code treats two definitions as one server: the same `url`
 * for HTTP, the same `command` and `args` for stdio (runtime.md 6).
 * @param {unknown} a @param {unknown} b
 */
function sameServer(a, b) {
  if (!isObject(a) || !isObject(b)) return false;
  if (isString(a.url) || isString(b.url)) return a.url === b.url;
  return (
    isString(a.command) &&
    a.command === b.command &&
    JSON.stringify(a.args ?? []) === JSON.stringify(b.args ?? [])
  );
}

/**
 * Each `mcpServers` map in `~/.claude.json`: the user's, then each project's
 * in key order.
 * @param {Record<string, any> | null} doc
 * @returns {Record<string, any>[]}
 */
function serverMaps(doc) {
  if (!doc) return [];
  const projects = isObject(doc.projects) ? doc.projects : {};
  return [
    doc.mcpServers,
    ...Object.keys(projects)
      .sort()
      .map((k) => projects[k]?.mcpServers),
  ].filter(isObject);
}

/**
 * MCP server names Claude Code knows from `~/.claude.json`: user servers and
 * every project's servers, sorted.
 * @param {Record<string, any> | null} doc
 * @returns {string[]}
 */
function knownServers(doc) {
  const names = new Set();
  for (const servers of serverMaps(doc)) {
    for (const n of Object.keys(servers)) names.add(n);
  }
  return [...names].sort();
}

/**
 * A server's definition from `~/.claude.json`, the user's first, or null.
 * @param {Record<string, any> | null} doc @param {string} name
 */
function serverDefinition(doc, name) {
  const found = serverMaps(doc).find((m) => isObject(m[name]));
  return found ? found[name] : null;
}

/**
 * The launch and folder forms for one role (runtime.md 4.2 and 6).
 * @param {any} p checked permissions params
 * @param {() => Record<string, any> | null} claudeJson the user's `~/.claude.json`
 * @param {() => PluginServer[]} [plugins] enabled plugins' servers
 */
function buildPermissions(p, claudeJson, plugins = () => []) {
  const readOnly = p.role === "poll" || p.role === "quick";
  /** @type {Record<string, string>} */
  const roots = {
    data: /** @type {string} */ (claudeRoot(p.data_dir)),
    config: /** @type {string} */ (claudeRoot(p.config_dir)),
    cache: /** @type {string} */ (claudeRoot(p.cache_dir)),
  };
  /** @type {Lists} */
  const launch = { allow: [], deny: [], ask: [] };
  /** @type {Lists} */
  const folder = { allow: [], deny: [], ask: [] };
  /** @type {{rule: Rule, note: string}[]} */
  const unmapped = [];
  const both = (
    /** @type {keyof Lists} */ effect,
    /** @type {string[]} */ r,
  ) => {
    launch[effect].push(...r);
    folder[effect].push(...r);
  };

  if (readOnly) both("allow", [...READ_TOOLS]);
  both("allow", [`Bash(${p.plexus_command.join(" ")}:*)`, ...PLEXUS_MCP]);

  const claude = once(claudeJson);
  const pluginsNow = once(plugins);
  /** @param {string} name */
  const pluginServer = (name) => {
    const m = PLUGIN_SERVER.exec(name);
    return m
      ? pluginsNow().find((x) => x.plugin === m[1] && x.server === m[2])
      : undefined;
  };
  /**
   * A server and its twins: a plugin server with the same definition as a
   * user server loads only as the user server, so a rule for either name is
   * written for both (runtime.md 6).
   * @param {string} name
   */
  const withTwins = (name) => {
    const users = isObject(claude()?.mcpServers) ? claude()?.mcpServers : {};
    const own = pluginServer(name);
    const twins = own
      ? Object.keys(users).filter((n) => sameServer(users[n], own.definition))
      : isObject(users[name])
        ? pluginsNow()
            .filter((x) => sameServer(users[name], x.definition))
            .map((x) => `plugin:${x.plugin}:${x.server}`)
        : [];
    return [name, ...twins];
  };
  /** @param {string} name */
  const definition = (name) =>
    PLUGIN_SERVER.test(name)
      ? (pluginServer(name)?.definition ?? null)
      : serverDefinition(claude(), name);

  /** @type {Record<string, any>} */
  const loaded = {};
  let mcpDenied = false;
  for (const rule of /** @type {Rule[]} */ (p.policy)) {
    const a = rule.action;
    // Read-only roles take an allow only for one MCP server or tool.
    const oneServer = isString(a.mcp) && a.mcp !== "*";
    if (readOnly && rule.effect === "allow" && !oneServer) {
      unmapped.push({
        rule,
        note: `role ${p.role} only reads; allow not written`,
      });
      continue;
    }
    if (a.shell) {
      both(rule.effect, [`Bash(${a.shell.join(" ")}:*)`]);
      // A quick session works in a folder of its own, so it names the
      // repository: `git -C <folder> commit`.
      if (p.role === "quick" && rule.effect === "deny" && a.shell[0] === "git")
        both("deny", [`Bash(git -C * ${a.shell.slice(1).join(" ")}*)`]);
      unmapped.push({ rule, note: NOTE.prefix });
    } else if (a.read_secret_store) {
      both(rule.effect, [...SECRET_STORE]);
      unmapped.push({ rule, note: NOTE.prefix });
    } else if (a.write !== undefined || a.read !== undefined) {
      const tool = a.write !== undefined ? "Edit" : "Read";
      const glob = a.write ?? a.read;
      both(rule.effect, [`${tool}(${roots[a.folder ?? "data"]}/${glob})`]);
      unmapped.push({ rule, note: NOTE.file });
    } else if (oneServer) {
      const tool = a.tool === undefined ? "" : `__${a.tool}`;
      both(
        rule.effect,
        unique(withTwins(a.mcp).map((n) => `${rulePrefix(n)}${tool}`)),
      );
    } else if (rule.effect === "deny") {
      mcpDenied = true;
      const granted = unique(/** @type {string[]} */ (a.except ?? [])).filter(
        (n) => n !== "plexus" && rulePrefix(n) !== PLEXUS_MCP[1],
      );
      const except = new Set(["plexus", ...granted.flatMap(withTwins)]);
      folder.deny.push(
        ...knownServers(claude())
          .filter((n) => !except.has(n))
          .map((n) => `mcp__${n}`),
        ...pluginsNow()
          .filter((x) => !except.has(`plugin:${x.plugin}:${x.server}`))
          .map((x) => x.rule),
      );
      unmapped.push({ rule, note: NOTE.mcpFolder });
      // The launch form loads each excepted server under its own name, so a
      // plugin server keeps its login key `plugin:<plugin>:<server>`.
      for (const name of granted) {
        const def = definition(name);
        if (def) loaded[name] = def;
        else
          unmapped.push({
            rule,
            note: `MCP server ${name} is not in ~/.claude.json or an enabled plugin, so it is not loaded`,
          });
      }
    } else if (rule.effect === "allow") {
      unmapped.push({ rule, note: NOTE.mcpAllow });
    }
    // An ask for every MCP server needs nothing: Claude Code asks by default.
  }
  if (readOnly) both("deny", ["Edit(//**)"]);

  const files = [{ name: SETTINGS_FILE, content: settingsJson(launch) }];
  const argv = ["--settings", `{file:${SETTINGS_FILE}}`];
  if (mcpDenied) {
    const [command, ...args] = p.mcp_command ?? [];
    const mcpServers = {
      ...(command === undefined ? {} : { plexus: { command, args } }),
      ...loaded,
    };
    files.push({
      name: MCP_FILE,
      content: `${JSON.stringify({ mcpServers }, null, 2)}\n`,
    });
    argv.push("--strict-mcp-config", "--mcp-config", `{file:${MCP_FILE}}`);
  }
  return {
    ok: /** @type {const} */ (true),
    launch: { files, argv },
    folder: [
      {
        path: FOLDER_SETTINGS,
        // Servers in the folder's .mcp.json then need the user's approval.
        content: settingsJson(
          folder,
          mcpDenied ? { enableAllProjectMcpServers: false } : {},
        ),
      },
    ],
    unmapped,
  };
}

/** @param {any} p @returns {Fail | null} */
function checkLaunchParams(p) {
  if (!isObject(p)) return invalid("", "params must be an object");
  if (!ROLES.includes(p.role)) return invalid("/role", "unknown role");
  if (!isString(p.prompt) || p.prompt.length === 0)
    return invalid("/prompt", "prompt must be a non-empty string");
  if (!isString(p.model)) return invalid("/model", "model must be a string");
  if (!isString(p.cwd)) return invalid("/cwd", "cwd must be a string");
  if (p.name !== undefined && !isString(p.name))
    return invalid("/name", "name must be a string");
  if (typeof p.interactive !== "boolean")
    return invalid("/interactive", "interactive must be a boolean");
  if (p.permission_argv !== undefined && !isStrings(p.permission_argv))
    return invalid("/permission_argv", "permission_argv must be strings");
  if (p.output !== undefined && p.output !== "text" && p.output !== "json")
    return invalid("/output", "output must be text or json");
  return null;
}

const MARKETPLACE = "plexus-local";
const PLUGIN_REF = `plexus@${MARKETPLACE}`;
const SKILL_NAME = /^[a-z0-9][a-z0-9-]*$/;

/** @param {any} p @returns {Fail | null} */
function checkSkillsParams(p) {
  if (!isObject(p)) return invalid("", "params must be an object");
  if (!Array.isArray(p.skills))
    return invalid("/skills", "skills must be an array");
  for (let i = 0; i < p.skills.length; i++) {
    const s = p.skills[i];
    if (!isObject(s) || !isString(s.name) || !SKILL_NAME.test(s.name))
      return invalid(`/skills/${i}/name`, "not a skill name");
    if (!isString(s.path) || !s.path)
      return invalid(`/skills/${i}/path`, "path must be a folder");
  }
  if (!isStrings(p.mcp_command) || p.mcp_command.length === 0)
    return invalid("/mcp_command", "mcp_command must be a non-empty argv");
  return null;
}

/**
 * Every file below `dir`, as `/`-joined relative paths in sorted order.
 * @param {string} dir
 * @returns {string[]}
 */
function filesBelow(dir, rel = "") {
  /** @type {string[]} */
  const out = [];
  const entries = fs
    .readdirSync(path.join(dir, rel), { withFileTypes: true })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...filesBelow(dir, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/** @param {unknown} doc */
const jsonFile = (doc) => `${JSON.stringify(doc, null, 2)}\n`;

/**
 * The marketplace folder's files (runtime.md 6): relative `/`-joined path to
 * content. The plugin version is the first 12 hex of a SHA-256 over every
 * skill file and the MCP registration, so any change reaches `plugin update`.
 * @param {{name: string, path: string}[]} skills
 * @param {string[]} mcpCommand
 * @returns {Map<string, Buffer | string>}
 */
function marketplaceFiles(skills, mcpCommand) {
  /** @type {Map<string, Buffer | string>} */
  const files = new Map();
  const hash = crypto.createHash("sha256");
  const sorted = [...skills].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const skill of sorted) {
    for (const rel of filesBelow(skill.path)) {
      const bytes = fs.readFileSync(path.join(skill.path, ...rel.split("/")));
      const name = `plexus/skills/${skill.name}/${rel}`;
      hash.update(`${name}\0`).update(bytes).update("\0");
      files.set(name, bytes);
    }
  }
  const [command, ...args] = mcpCommand;
  const mcp = jsonFile({ mcpServers: { plexus: { command, args } } });
  hash.update(mcp);
  files.set("plexus/.mcp.json", mcp);
  files.set(
    "plexus/.claude-plugin/plugin.json",
    jsonFile({ name: "plexus", version: hash.digest("hex").slice(0, 12) }),
  );
  files.set(
    ".claude-plugin/marketplace.json",
    jsonFile({
      name: MARKETPLACE,
      owner: { name: "Plexus" },
      plugins: [{ name: "plexus", source: "./plexus" }],
    }),
  );
  return files;
}

/** @param {string} dir */
const removeDir = (dir) =>
  fs.rmSync(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });

/**
 * The plugin implementation for `serve` (plexus-plugin-sdk).
 * @param {{homedir?: () => string, env?: Record<string, string | undefined>}} [deps]
 *   `homedir` locates `~/.claude.json` and `~/.claude`; `env` supplies
 *   `CLAUDE_CONFIG_DIR`, which replaces `~/.claude`
 */
export function createPlugin(deps = {}) {
  const homedir = deps.homedir ?? os.homedir;
  const env = deps.env ?? process.env;
  const claudeDir = () =>
    env.CLAUDE_CONFIG_DIR
      ? path.resolve(env.CLAUDE_CONFIG_DIR)
      : path.join(homedir(), ".claude");
  /** @type {any} */
  let cfg = {};
  let pluginDir = process.env.PLEXUS_PLUGIN_DIR ?? "";
  const claudeBin = () =>
    isString(cfg.claude_bin) && cfg.claude_bin ? cfg.claude_bin : "claude";

  return {
    describe: {
      id: "runtime-claude-code",
      interface: "runtime",
      protocol: 1,
      version: "0.1.0",
      capabilities: { interactive: true, agent: "claude" },
      max_concurrency: 4,
    },

    /** @param {any} params @returns {Promise<any>} */
    async init(params) {
      cfg = isObject(params?.config) ? params.config : {};
      if (isString(params?.plugin_dir) && params.plugin_dir)
        pluginDir = params.plugin_dir;
      return { ok: true };
    },

    /** @param {any} params @returns {Promise<any>} */
    async model(params) {
      const tier = params?.tier;
      if (tier !== "orchestrator" && !Object.hasOwn(DEFAULT_MODELS, tier))
        return invalid("/tier", `unknown tier ${String(tier)}`);
      const override = cfg.models?.[tier];
      // The orchestrator tier is the default tier's model unless set.
      if (tier === "orchestrator" && !(isString(override) && override)) {
        const base = cfg.models?.default;
        return {
          ok: true,
          id: isString(base) && base ? base : DEFAULT_MODELS.default,
        };
      }
      const key = /** @type {keyof typeof DEFAULT_MODELS} */ (tier);
      return {
        ok: true,
        id: isString(override) && override ? override : DEFAULT_MODELS[key],
      };
    },

    /** @param {any} params @returns {Promise<any>} */
    async launch(params) {
      const problem = checkLaunchParams(params);
      if (problem) return problem;
      const { prompt, model, name, interactive } = params;
      const permissionArgv = params.permission_argv ?? [];
      const bin = claudeBin();
      const long = prompt.length > LONG_PROMPT;
      const argv = interactive
        ? [
            bin,
            "--bg",
            ...(name === undefined ? [] : ["--name", name]),
            "--model",
            model,
            ...permissionArgv,
            ...(long ? [] : ["--", prompt]),
          ]
        : [
            bin,
            ...(long ? ["-p"] : ["-p", prompt]),
            "--model",
            model,
            "--output-format",
            params.output ?? "text",
            "--permission-prompts",
            "none",
            ...permissionArgv,
          ];
      return { ok: true, argv, env: {}, ...(long ? { stdin: prompt } : {}) };
    },

    /** @param {any} params @returns {Promise<any>} */
    async permissions(params) {
      const problem = checkPermissionsParams(params);
      if (problem) return problem;
      return buildPermissions(
        params,
        () => readClaudeJson(homedir()),
        () => pluginServers(claudeDir()),
      );
    },

    /**
     * Keeps the local marketplace plugin `plexus` in step with the resolved
     * skills (runtime.md 5 and 6).
     * @param {any} params @param {any} ctx @returns {Promise<any>}
     */
    async installSkills(params, ctx) {
      const problem = checkSkillsParams(params);
      if (problem) return problem;
      if (!pluginDir)
        return { ok: false, code: "unavailable", reason: "no plugin folder" };
      const market = path.join(pluginDir, "marketplace");
      /** @param {string[]} args @param {RegExp} [okText] */
      const claude = async (args, okText) => {
        const r = await ctx.exec([claudeBin(), "plugin", ...args]);
        if (r.exit === 0) return null;
        const out = `${r.stderr}\n${r.stdout}`;
        if (okText?.test(out)) return null;
        return {
          ok: false,
          code: "unavailable",
          reason: `claude plugin ${args.join(" ")} exited ${r.exit}: ${out.trim()}`,
        };
      };

      if (params.skills.length === 0) {
        const failed =
          (await claude(["uninstall", PLUGIN_REF], /not found/i)) ??
          (await claude(["marketplace", "remove", MARKETPLACE], /not found/i));
        if (failed) return failed;
        removeDir(market);
        return { ok: true, installed: [] };
      }

      const files = marketplaceFiles(params.skills, params.mcp_command);
      const fresh = !fs.existsSync(
        path.join(market, ".claude-plugin", "marketplace.json"),
      );
      removeDir(market);
      for (const [rel, content] of files) {
        const file = path.join(market, ...rel.split("/"));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
      }
      // The fixture placeholder {plugin_dir} is the native folder, so the
      // marketplace path joins it with "/", which Claude Code accepts on
      // every platform.
      // Added every time: another install may have pointed the name elsewhere,
      // and Claude Code would then keep updating from there.
      const failed =
        (await claude(
          ["marketplace", "add", `${pluginDir}/marketplace`],
          /already/i,
        )) ??
        (fresh
          ? await claude(["install", PLUGIN_REF])
          : ((await claude(["marketplace", "update", MARKETPLACE])) ??
            (await claude(["update", PLUGIN_REF]))));
      if (failed) {
        // Without the folder the next call takes the first-call path again.
        if (fresh) removeDir(market);
        return failed;
      }
      return {
        ok: true,
        installed: params.skills.map((/** @type {any} */ s) => s.name),
        namespace: "plexus:",
      };
    },
  };
}
