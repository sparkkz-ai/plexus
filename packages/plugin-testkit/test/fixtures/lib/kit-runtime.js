// A runtime plugin built with plexus-plugin-sdk for the R tests.
// `broken` names the one R test the plugin should fail.
import fs from "node:fs";
import path from "node:path";
import { serve } from "plexus-plugin-sdk";
import { firstError } from "../../../src/schemas.js";

const MODELS = Object.freeze({
  cheap: "kit-small",
  default: "kit-medium",
  deep: "kit-large",
});

/**
 * @param {string} method @param {any} params
 * @returns {any}
 */
function check(method, params) {
  const err = firstError(`runtime.schema.json#/$defs/${method}`, params);
  return err
    ? { ok: false, code: "invalid", reason: err.message, field: err.field }
    : null;
}

/** @param {any} p @param {string} folder */
function root(p, folder) {
  if (folder === "config") return p.config_dir;
  if (folder === "cache") return p.cache_dir;
  return p.data_dir;
}

/**
 * The plugin's own permission format: lists of rule strings by effect.
 * @param {any} p
 */
export function translate(p) {
  /** @type {Record<string, string[]>} */
  const out = { allow: [], ask: [], deny: [] };
  /** @type {any[]} */
  const unmapped = [];
  for (const rule of p.policy) {
    const a = rule.action;
    let text;
    if (a.shell) {
      text = `Shell(${a.shell.join(" ")})`;
      unmapped.push({ rule, note: "prefix only" });
    } else if (a.mcp) {
      text = `Mcp(${a.mcp} except ${(a.except ?? []).join(",")})`;
    } else if (a.write) {
      text = `Write(${root(p, a.folder)}/${a.write})`;
    } else if (a.read) {
      text = `Read(${root(p, a.folder)}/${a.read})`;
    } else {
      text = "SecretStore";
    }
    out[rule.effect].push(text);
  }
  if (p.role === "poll" || p.role === "reviewer") out.allow = ["Read(*)"];
  const deniedWrites = new Set(out.deny.map((s) => s.replace(/^Write\(/, "")));
  out.allow = out.allow.filter(
    (s) => !deniedWrites.has(s.replace(/^Write\(/, "")),
  );
  out.allow.unshift(`Shell(${p.plexus_command.join(" ")})`, "Mcp(plexus)");
  return { rules: out, unmapped };
}

/** @param {string} [broken] */
export function runRuntime(broken) {
  /** @type {any} */
  let config = {};
  let calls = 0;
  const pluginDir = /** @type {string} */ (process.env.PLEXUS_PLUGIN_DIR);
  serve({
    describe: {
      id: "runtime-kit",
      interface: "runtime",
      version: "0.1.0",
      capabilities: { interactive: true, agent: "kitagent" },
    },
    /** @param {any} p */
    async init(p) {
      config = p.config ?? {};
      return { ok: true };
    },
    /** @param {any} p */
    async model(p) {
      if (!Object.hasOwn(MODELS, p.tier)) {
        return {
          ok: false,
          code: "invalid",
          reason: "unknown tier",
          field: "/tier",
        };
      }
      const override = broken === "r1" ? undefined : config.models?.[p.tier];
      return {
        id: override ?? MODELS[/** @type {keyof typeof MODELS} */ (p.tier)],
      };
    },
    /** @param {any} p */
    async launch(p) {
      const bad = check("launchParams", p);
      if (bad) return bad;
      const argv = ["kitagent", "--model", p.model];
      if (p.name) argv.push("--name", p.name);
      argv.push(...(p.permission_argv ?? []));
      /** @type {Record<string, string>} */
      const env = { KITAGENT_QUIET: "1" };
      if (broken === "r2") env.PLEXUS_TOKEN = "pxa_leak";
      const limit = broken === "r3" ? 8000 : Infinity;
      if (p.prompt.length > 8000 && broken !== "r3") {
        return { argv, env, stdin: p.prompt };
      }
      argv.push("--", p.prompt.slice(0, limit));
      return { argv, env };
    },
    /** @param {any} p */
    async permissions(p) {
      const bad = check("permissionsParams", p);
      if (bad) return bad;
      if (broken === "r6") {
        fs.writeFileSync(path.join(pluginDir, "permissions-cache.json"), "{}");
      }
      const { rules, unmapped } = translate(p);
      if (broken === "r4" && p.role === "orchestrator") {
        calls++;
        rules.ask.push(`Note(call ${calls})`);
      }
      if (broken === "r5" && p.role === "reviewer") {
        rules.allow.push(`Write(${p.data_dir}/jobs/*/notes/**)`);
      }
      const content = `${JSON.stringify(rules, null, 2)}\n`;
      return {
        launch: {
          files: [{ name: "policy.json", content }],
          argv: ["--policy", "{file:policy.json}"],
        },
        folder: [{ path: ".kitagent/policy.json", content }],
        unmapped,
      };
    },
    /** @param {any} p */
    async installSkills(p) {
      const bad = check("installSkillsParams", p);
      if (bad) return bad;
      const dir = path.join(pluginDir, "skills");
      fs.mkdirSync(dir, { recursive: true });
      const names = p.skills.map((/** @type {any} */ s) => s.name);
      if (!(broken === "r8" && names.length === 0)) {
        for (const entry of fs.readdirSync(dir)) {
          if (!names.includes(entry)) {
            fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
          }
        }
      }
      for (const skill of p.skills) {
        fs.cpSync(skill.path, path.join(dir, skill.name), { recursive: true });
      }
      if (broken === "r7") {
        fs.appendFileSync(path.join(pluginDir, "install.log"), "installed\n");
      }
      return { installed: names, namespace: "kit:" };
    },
  });
}
