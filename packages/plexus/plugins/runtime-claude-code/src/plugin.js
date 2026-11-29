// runtime-claude-code: model, launch and permissions (plugin/runtime.md 1 to 4
// and 6). installSkills is not built yet, so the SDK answers it unsupported.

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
  "reviewer",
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
  mcpFolder: "folder form denies only servers named in ~/.claude.json",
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
  if ("mcp" in a)
    return only(["mcp", "except"]) &&
      isString(a.mcp) &&
      (a.except === undefined || isStrings(a.except))
      ? null
      : bad;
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
  if (p.allow_mcp !== undefined) {
    if (!Array.isArray(p.allow_mcp))
      return invalid("/allow_mcp", "allow_mcp must be an array");
    for (let i = 0; i < p.allow_mcp.length; i++) {
      const e = p.allow_mcp[i];
      if (!isObject(e) || !isString(e.server))
        return invalid(`/allow_mcp/${i}`, "allow_mcp entries need a server");
      if (!isStrings(e.tools) || e.tools.length === 0)
        return invalid(
          `/allow_mcp/${i}/tools`,
          "tools must be a non-empty list",
        );
    }
  }
  return null;
}

/** @param {string[]} list */
const unique = (list) => [...new Set(list)];

/**
 * The settings JSON for one set of rule lists. A deny wins over an ask or an
 * allow of the same rule, and an ask over an allow (runtime.md 4.1).
 * @param {Lists} lists
 */
function settingsJson(lists) {
  const deny = unique(lists.deny);
  const ask = unique(lists.ask).filter((r) => !deny.includes(r));
  const allow = unique(lists.allow).filter(
    (r) => !deny.includes(r) && !ask.includes(r),
  );
  return `${JSON.stringify({ permissions: { allow, deny, ask } }, null, 2)}\n`;
}

/**
 * MCP server names Claude Code knows from the user's `~/.claude.json`: user
 * servers and every project's servers, sorted. Missing or unreadable files
 * give none.
 * @param {string} home
 * @returns {string[]}
 */
function knownServers(home) {
  /** @type {any} */
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
  } catch {
    return [];
  }
  if (!isObject(doc)) return [];
  const names = new Set();
  const add = (/** @type {unknown} */ servers) => {
    if (isObject(servers)) for (const n of Object.keys(servers)) names.add(n);
  };
  add(doc.mcpServers);
  if (isObject(doc.projects)) {
    for (const project of Object.values(doc.projects)) {
      if (isObject(project)) add(project.mcpServers);
    }
  }
  return [...names].sort();
}

/**
 * The launch and folder forms for one role (runtime.md 4.2 and 6).
 * @param {any} p checked permissions params
 * @param {() => string[]} servers MCP server names for the folder form
 */
function buildPermissions(p, servers) {
  const readOnly = p.role === "poll" || p.role === "reviewer";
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
  if (p.role === "poll") {
    for (const { server, tools } of p.allow_mcp ?? []) {
      both(
        "allow",
        tools.map((/** @type {string} */ t) => `mcp__${server}__${t}`),
      );
    }
  }

  let mcpDenied = false;
  for (const rule of /** @type {Rule[]} */ (p.policy)) {
    const a = rule.action;
    if (readOnly && rule.effect === "allow") {
      unmapped.push({
        rule,
        note: `role ${p.role} only reads; allow not written`,
      });
      continue;
    }
    if (a.shell) {
      both(rule.effect, [`Bash(${a.shell.join(" ")}:*)`]);
      unmapped.push({ rule, note: NOTE.prefix });
    } else if (a.read_secret_store) {
      both(rule.effect, [...SECRET_STORE]);
      unmapped.push({ rule, note: NOTE.prefix });
    } else if (a.write !== undefined || a.read !== undefined) {
      const tool = a.write !== undefined ? "Edit" : "Read";
      const glob = a.write ?? a.read;
      both(rule.effect, [`${tool}(${roots[a.folder ?? "data"]}/${glob})`]);
      unmapped.push({ rule, note: NOTE.file });
    } else if (a.mcp !== "*") {
      both(rule.effect, [`mcp__${a.mcp}`]);
    } else if (rule.effect === "deny") {
      mcpDenied = true;
      const except = a.except ?? [];
      folder.deny.push(
        ...servers()
          .filter((n) => !except.includes(n))
          .map((n) => `mcp__${n}`),
      );
      unmapped.push({ rule, note: NOTE.mcpFolder });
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
    const mcpServers =
      command === undefined ? {} : { plexus: { command, args } };
    files.push({
      name: MCP_FILE,
      content: `${JSON.stringify({ mcpServers }, null, 2)}\n`,
    });
    argv.push("--strict-mcp-config", "--mcp-config", `{file:${MCP_FILE}}`);
  }
  return {
    ok: /** @type {const} */ (true),
    launch: { files, argv },
    folder: [{ path: FOLDER_SETTINGS, content: settingsJson(folder) }],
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

/**
 * The plugin implementation for `serve` (plexus-plugin-sdk).
 * @param {{homedir?: () => string}} [deps] `homedir` locates `~/.claude.json`
 */
export function createPlugin(deps = {}) {
  const homedir = deps.homedir ?? os.homedir;
  /** @type {any} */
  let cfg = {};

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
      return { ok: true };
    },

    /** @param {any} params @returns {Promise<any>} */
    async model(params) {
      const tier = params?.tier;
      if (!Object.hasOwn(DEFAULT_MODELS, tier))
        return invalid("/tier", `unknown tier ${String(tier)}`);
      const override = cfg.models?.[tier];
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
      const bin =
        isString(cfg.claude_bin) && cfg.claude_bin ? cfg.claude_bin : "claude";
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
      return buildPermissions(params, () => knownServers(homedir()));
    },
  };
}
