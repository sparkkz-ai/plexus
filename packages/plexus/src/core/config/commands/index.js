// The config commands (api `commands/config.md`, data `config.md`):
// `config.show`, `config.set`, `host.status`, `host.use` and `custom.list`.
// `config.set` and `host.use` are user-credential commands, so no agent can
// loosen a value; `invoke` refuses them before they get here.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { schemaDefaults } from "../../assembler/plugin-config.js";
import {
  changedOverrides,
  resolveLayers,
  resourceSha256,
} from "../../layers/index.js";
import { CommandError } from "../../registry/errors.js";
import { compileCustomSchema, validate } from "../../schemas/index.js";
import { hostName } from "../../sessions/host-name.ts";
import {
  checkStartOptions,
  resolveStartOptions,
} from "../../sessions/start-options.ts";
import { PROTOCOL } from "../../supervisor/index.js";
import {
  applyPlexusDefaults,
  ConfigError,
  LAYER_CORE,
  LAYER_ENV,
  LAYER_LOCAL,
  LAYER_SETTINGS,
  loadSettings,
} from "../index.js";
import { withoutReviewer } from "../reviewer-mode.ts";

/**
 * @typedef {import("../../registry/handlers.js").Handler} Handler
 *
 * @typedef {object} ConfigCommandsDeps
 * @property {string} configDir
 * @property {import("../index.js").Env} [env] The server's environment, for
 *   the environment layer.
 * @property {() => import("../index.js").PackageDefaults[]} [packageDefaults]
 * @property {() => Record<string, any>} plexus The current plexus.yaml.
 * @property {(next: Record<string, any>) => void} [setPlexus] Receives
 *   plexus.yaml after a change.
 * @property {(settings: Record<string, any>) => void} [setSettings] Receives
 *   the effective settings after a change to a settings layer.
 * @property {{ db: import("node:sqlite").DatabaseSync }} [state] What
 *   `custom.list` needs to say which built-in versions changed.
 * @property {{ ids(): string[], info(id: string): { state: string }, call(id: string, method: string, params?: Record<string, unknown>): Promise<any> }} [plugins]
 *   The plugin supervisor.
 * @property {(pluginId: string) => string[]} [whoamiEnv] The manifest
 *   `whoami_env` of a host plugin.
 * @property {() => import("../../layers/index.js").Layer[] | Promise<import("../../layers/index.js").Layer[]>} [layers]
 *   The core, package and user layers, in resolver order.
 * @property {(hostId: string) => void | Promise<void>} [hostChanged] Called
 *   after `host.use`, to regenerate permission files and skill registrations.
 * @property {(pluginId: string) => Promise<Record<string, any> | null>} [pluginSchema]
 *   A plugin's config schema; `config.set` refuses a `plugins.<id>.*` value
 *   that fails it.
 * @property {string} [plexusVersion]
 * @property {(job: string) => Promise<string | null>} [projectOf]
 *   The project whose settings a job has: itself, its open project, or null.
 */

/** The commands `createConfigCommands` answers. */
export const CONFIG_COMMANDS = Object.freeze([
  "config.show",
  "config.set",
  "host.status",
  "host.use",
  "host.setOptions",
  "custom.list",
]);

// plexus.yaml and the settings files are not front matter documents: a kind
// with no grammar has the store write the text as given.
const RAW_KIND = "Run record";

const PLEXUS_FILE = "plexus.yaml";

/** Top-level plexus.yaml keys; `config.set` writes only some of them. */
const PLEXUS_KEYS = new Set(
  Object.keys(
    JSON.parse(
      fs.readFileSync(
        new URL(
          "../../schemas/defs/data/plexus-yaml.schema.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ).properties,
  ),
);

/** Result layer names of `config.show` (registry `config.show` result). */
const LAYER_NAMES = {
  [LAYER_CORE]: "core",
  [LAYER_SETTINGS]: "user",
  [LAYER_LOCAL]: "local",
  [LAYER_ENV]: "env",
};

const NO_CAPABILITIES = Object.freeze({
  spawn: "none",
  wake: "none",
  completion_push: false,
  focus: "none",
});

/**
 * @param {unknown} v
 * @returns {v is Record<string, unknown>}
 */
function isMapping(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Every leaf of `value` under its dotted key. A non-empty mapping is not a
 * leaf; a scalar, list, null or empty mapping is.
 * @param {unknown} value
 * @param {string} prefix
 * @param {Record<string, unknown>} out
 */
function flatten(value, prefix, out) {
  if (isMapping(value) && Object.keys(value).length > 0) {
    for (const [k, v] of Object.entries(value)) {
      flatten(v, prefix === "" ? k : `${prefix}.${k}`, out);
    }
  } else if (prefix !== "") {
    out[prefix] = value;
  }
  return out;
}

/**
 * @param {unknown} root
 * @param {string[]} segments
 */
function has(root, segments) {
  /** @type {unknown} */
  let node = root;
  for (const seg of segments) {
    if (!isMapping(node) || !Object.hasOwn(node, seg)) return false;
    node = node[seg];
  }
  return true;
}

/** @param {string} layer A loader layer label. */
function layerName(layer) {
  if (layer.startsWith("package ")) {
    return `package:${layer.slice("package ".length)}`;
  }
  return /** @type {Record<string, string>} */ (LAYER_NAMES)[layer] ?? layer;
}

/**
 * The layer a settings key came from: its own source, else its nearest
 * ancestor's.
 * @param {Record<string, string>} sources
 * @param {string} key
 */
function sourceOf(sources, key) {
  const segments = key.split(".");
  for (let n = segments.length; n > 0; n--) {
    const at = segments.slice(0, n).join(".");
    if (Object.hasOwn(sources, at)) return sources[at];
  }
  return LAYER_CORE;
}

/**
 * @param {string} file
 * @returns {Promise<string>}
 */
async function readText(file) {
  try {
    return await fsp.readFile(file, "utf8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") {
      return "";
    }
    throw err;
  }
}

/** @param {string} text */
function parseDoc(text) {
  const doc = YAML.parseDocument(text, { version: "1.2" });
  if (doc.errors.length > 0) {
    throw new CommandError("invalid", doc.errors[0].message);
  }
  if (!YAML.isMap(doc.contents)) {
    doc.contents = /** @type {any} */ (doc.createNode({}));
  }
  return doc;
}

/**
 * @param {string} kind
 * @param {unknown} value
 * @param {string} file
 */
function validateOrRefuse(kind, value, file) {
  const res = validate(kind, value);
  if (res.ok) return;
  const err = res.errors[0];
  const at = err.pointer.split("/").slice(1).join(".");
  throw new CommandError(
    "invalid",
    `${file}: ${at === "" ? "(root)" : at} ${err.message}`,
  );
}

/**
 * `over` on `base`: mappings merge by key, anything else replaces
 * (config.md 1).
 * @param {unknown} base @param {unknown} over
 * @returns {unknown}
 */
function mergeValues(base, over) {
  if (!isMapping(base) || !isMapping(over))
    return over === undefined ? base : over;
  /** @type {Record<string, unknown>} */
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = mergeValues(base[k], v);
  return out;
}

/** @param {string} pointer */
const pointerKey = (pointer) =>
  pointer
    .split("/")
    .slice(1)
    .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));

/**
 * Sets or removes `segments` in the document; removing also drops parent
 * mappings it leaves empty.
 * @param {YAML.Document} doc
 * @param {string[]} segments
 * @param {unknown} value
 */
function setKey(doc, segments, value) {
  try {
    if (value !== null) {
      doc.setIn(segments, doc.createNode(value));
      return;
    }
    doc.deleteIn(segments);
    for (let n = segments.length - 1; n > 0; n--) {
      const parent = doc.getIn(segments.slice(0, n));
      if (!YAML.isMap(parent) || parent.items.length > 0) break;
      doc.deleteIn(segments.slice(0, n));
    }
  } catch {
    throw new CommandError(
      "invalid",
      `${segments.join(".")} is inside a value that is not a mapping.`,
    );
  }
}

/**
 * Where `config.set` writes a key: plexus.yaml for `proposals.custom` and
 * `retention.*`, else the user or local settings file.
 * @param {string} key
 * @param {"user" | "local"} layer
 */
function target(key, layer) {
  const segments = key.split(".");
  if (segments.some((s) => s === "")) {
    throw new CommandError("invalid", `${key} is not a config key.`);
  }
  // `plugins` alone is the enabled list of plexus.yaml; `plugins.<id>...` is
  // a plugin's settings.
  const pluginSetting = segments[0] === "plugins" && segments.length >= 2;
  if (PLEXUS_KEYS.has(segments[0]) && !pluginSetting) {
    const writable =
      key === "proposals.custom" ||
      (segments[0] === "retention" && segments.length === 2);
    if (!writable) {
      throw new CommandError(
        "invalid",
        `${key} is reserved; it has its own command or is not set here.`,
      );
    }
    if (layer === "local") {
      throw new CommandError(
        "invalid",
        `${key} is a plexus.yaml key and has no local layer.`,
      );
    }
    return {
      segments,
      rel: PLEXUS_FILE,
      kind: "plexus-yaml",
      layer: PLEXUS_FILE,
    };
  }
  return {
    segments,
    rel: layer === "local" ? LAYER_LOCAL : LAYER_SETTINGS,
    kind: "settings",
    layer,
  };
}

/**
 * @param {ConfigCommandsDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createConfigCommands(deps) {
  const abs = (/** @type {string} */ rel) =>
    path.join(deps.configDir, ...rel.split("/"));

  const settings = () =>
    loadSettings({
      configDir: deps.configDir,
      env: deps.env ?? {},
      packageDefaults: deps.packageDefaults?.() ?? [],
    });

  /** @param {string} id */
  const installed = (id) => deps.plugins?.ids().includes(id) === true;

  /**
   * Writes plexus.yaml or a settings file through the write path, with one
   * `config.changed` event.
   * @param {import("../../registry/handlers.js").HandlerContext} ctx
   * @param {object} w
   * @param {string} w.rel
   * @param {string} w.kind
   * @param {string} w.detail
   * @param {(doc: YAML.Document) => string[]} w.edit Returns the keys changed.
   * @param {unknown} w.result
   * @param {(ctx: { db: import("node:sqlite").DatabaseSync }) => void} [w.check]
   * @param {(merged: Record<string, any>) => void | Promise<void>} [w.afterMerge]
   *   Runs on the merged settings; a throw restores the file.
   * @returns {Promise<{ next: Record<string, any>, merged?: Record<string, any> }>}
   *   The file's content after, and the merged settings for a settings file.
   */
  async function writeFile(ctx, w) {
    const actor = /** @type {string} */ (ctx.actor);
    const file = abs(w.rel);
    /** @type {Record<string, any>} */
    let next = {};
    /** @type {Record<string, any> | undefined} */
    let merged;
    /** @type {string[]} */
    let keys = [];
    await ctx.write({
      detail: w.detail,
      check: w.check,
      async documents(docs) {
        const doc = parseDoc(await readText(file));
        const settingsFile = w.kind === "settings";
        // The leftover setting of reviewer mode, which was removed.
        if (settingsFile) doc.deleteIn(["review"]);
        keys = w.edit(doc);
        next = doc.toJS() ?? {};
        validateOrRefuse(
          w.kind,
          settingsFile ? next : withoutReviewer(next),
          w.rel,
        );
        await docs.write(file, String(doc), RAW_KIND);
        if (settingsFile) {
          // A throw here makes the write path restore the file.
          try {
            merged = (await settings()).settings;
            await w.afterMerge?.(merged);
          } catch (err) {
            if (err instanceof ConfigError) {
              throw new CommandError("invalid", err.message);
            }
            throw err;
          }
        }
      },
      rows: () => ({
        result: w.result,
        events: [
          { type: "config.changed", actor, data: { file: w.rel, keys } },
        ],
      }),
    });
    return { next, merged };
  }

  /**
   * Refuses a `plugins.<id>.*` value that fails the plugin's config schema,
   * where the failure is at the key being set or below it. A failure
   * elsewhere (a required key not set yet) is left to the plugin's start.
   * @param {string[]} segments
   * @param {Record<string, any>} merged
   */
  async function checkPluginValue(segments, merged) {
    if (segments[0] !== "plugins" || segments.length < 2) return;
    const id = segments[1];
    const schema = await deps.pluginSchema?.(id);
    if (!schema) return;
    const value = mergeValues(
      schemaDefaults(schema),
      isMapping(merged.plugins) ? merged.plugins[id] : undefined,
    );
    const result = compileCustomSchema(schema)(value ?? {});
    if (result.ok) return;
    const at = segments.slice(2);
    const errors = result.errors
      .map((/** @type {any} */ e) => ({
        key: ["plugins", id, ...pointerKey(e.pointer)].join("."),
        path: pointerKey(e.pointer),
        message: String(e.message),
      }))
      .filter((e) => at.every((seg, i) => e.path[i] === seg));
    if (errors.length === 0) return;
    throw new CommandError("invalid", `${errors[0].key} ${errors[0].message}`, {
      errors: errors.map(({ key, message }) => ({ key, message })),
    });
  }

  return {
    async "config.show"(args) {
      const { settings: merged, sources } = await settings();
      /** @type {Record<string, { value: unknown, layer: string }>} */
      const all = {};
      for (const [k, value] of Object.entries(flatten(merged, "", {}))) {
        all[k] = { value, layer: layerName(sourceOf(sources, k)) };
      }
      const raw =
        YAML.parse(await readText(abs(PLEXUS_FILE)), { version: "1.2" }) ?? {};
      const plexus = applyPlexusDefaults(isMapping(raw) ? raw : {});
      for (const [k, value] of Object.entries(flatten(plexus, "", {}))) {
        all[k] = {
          value,
          layer: has(raw, k.split(".")) ? PLEXUS_FILE : "core",
        };
      }
      /** @type {Record<string, { value: unknown, layer: string }>} */
      const values = {};
      for (const k of Object.keys(all).sort()) {
        if (
          args.key === undefined ||
          k === args.key ||
          k.startsWith(`${args.key}.`)
        ) {
          values[k] = all[k];
        }
      }
      if (Object.keys(values).length === 0) {
        throw new CommandError("not_found", `Key ${args.key} does not exist.`);
      }
      return { values };
    },

    async "config.set"(args, ctx) {
      const t = target(args.key, args.layer ?? "user");
      const result = { key: args.key, value: args.value, layer: t.layer };
      const { next, merged } = await writeFile(ctx, {
        rel: t.rel,
        kind: t.kind,
        detail: args.key,
        edit(doc) {
          setKey(doc, t.segments, args.value);
          return [args.key];
        },
        afterMerge: (merged) => checkPluginValue(t.segments, merged),
        result,
      });
      if (t.kind === "plexus-yaml") {
        const p = applyPlexusDefaults(next);
        deps.setPlexus?.({
          ...deps.plexus(),
          proposals: p.proposals,
          retention: p.retention,
        });
      } else if (merged !== undefined) {
        deps.setSettings?.(merged);
      }
      return result;
    },

    async "host.status"(args) {
      const p = deps.plexus();
      const host = p.host ? `host-${p.host}` : null;
      const runtime = p.runtime ? `runtime-${p.runtime}` : null;
      /** @type {Record<string, any>} */
      let caps = {};
      let state = "stopped";
      let name = host === null ? null : hostName(host);
      if (host !== null && deps.plugins && installed(host)) {
        state = deps.plugins.info(host).state;
        try {
          const res = await deps.plugins.call(host, "describe", {
            protocol: PROTOCOL,
            plexus_version: deps.plexusVersion ?? "0.0.0",
          });
          if (res?.ok === true) {
            caps = res.capabilities ?? {};
            name = hostName(host, res);
          }
        } catch {
          // A host that cannot describe itself reports no capabilities.
        }
      }
      const project = args.job ? await deps.projectOf?.(args.job) : null;
      return {
        host,
        name,
        runtime,
        capabilities: {
          spawn: caps.spawn ?? NO_CAPABILITIES.spawn,
          wake: caps.wake ?? NO_CAPABILITIES.wake,
          completion_push:
            caps.completion_push ?? NO_CAPABILITIES.completion_push,
          focus: caps.focus ?? NO_CAPABILITIES.focus,
          whoami_env: host === null ? [] : (deps.whoamiEnv?.(host) ?? []),
        },
        start_options: resolveStartOptions(
          caps.start_options,
          p.start_options,
          p.host,
          project,
        ),
        state,
      };
    },

    async "host.use"(args, ctx) {
      const id = `host-${args.name}`;
      if (!installed(id)) {
        throw new CommandError(
          "not_found",
          `No installed host plugin ${id} exists.`,
        );
      }
      const current = `host-${deps.plexus().host}`;
      const { next } = await writeFile(ctx, {
        rel: PLEXUS_FILE,
        kind: "plexus-yaml",
        detail: args.name,
        check({ db }) {
          if (current === id) return;
          const sessions = /** @type {{ id: string }[]} */ (
            db
              .prepare(
                "SELECT id FROM sessions WHERE host = ? AND state <> 'ended' ORDER BY id",
              )
              .all(current)
          ).map((r) => r.id);
          if (sessions.length > 0) {
            throw new CommandError(
              "conflict",
              `Live sessions run on ${current}.`,
              { sessions },
            );
          }
        },
        edit(doc) {
          doc.setIn(["host"], args.name);
          const plugins = doc.getIn(["plugins"]);
          if (YAML.isSeq(plugins) && !plugins.toJSON().includes(id)) {
            plugins.add(doc.createNode(id));
            return ["host", "plugins"];
          }
          return ["host"];
        },
        result: { host: id },
      });
      deps.setPlexus?.({
        ...deps.plexus(),
        host: next.host,
        plugins: next.plugins,
      });
      await deps.hostChanged?.(id);
      return { host: id };
    },

    async "host.setOptions"(args, ctx) {
      const { host } = deps.plexus();
      const res = await deps.plugins?.call(`host-${host}`, "describe", {
        protocol: PROTOCOL,
        plexus_version: deps.plexusVersion ?? "0.0.0",
      });
      const offered =
        res?.ok === true ? res.capabilities?.start_options : undefined;
      // Taking a value back is always allowed: the host may have dropped it.
      checkStartOptions(
        offered,
        Object.fromEntries(
          Object.entries(args.options).filter(([, v]) => v !== null),
        ),
      );
      const { project } = args;
      const removes = Object.values(args.options).every((v) => v === null);
      if (
        project &&
        !removes &&
        (await deps.projectOf?.(project)) !== project
      ) {
        throw new CommandError(
          "not_found",
          `Project ${project} does not exist.`,
        );
      }
      const at = [
        "start_options",
        host,
        ...(project ? ["projects", project] : ["defaults"]),
      ];
      const { next } = await writeFile(ctx, {
        rel: PLEXUS_FILE,
        kind: "plexus-yaml",
        detail: host,
        edit(doc) {
          for (const [id, value] of Object.entries(args.options)) {
            if (value === null) doc.deleteIn([...at, id]);
            else doc.setIn([...at, id], value);
          }
          return ["start_options"];
        },
        result: { start_options: [] },
      });
      deps.setPlexus?.({
        ...deps.plexus(),
        start_options: next.start_options,
      });
      return {
        start_options: resolveStartOptions(
          offered,
          next.start_options,
          host,
          project,
        ),
      };
    },

    async "custom.list"(args) {
      const r = resolveLayers((await deps.layers?.()) ?? []);
      const replaced = new Map(r.overrides.map((o) => [o.path, o.base]));
      const changed = deps.state
        ? changedOverrides(deps.state.db, r.overrides)
        : new Set();
      const resources = [
        ...r.roles.values(),
        ...r.skills.values(),
        ...r.fragments,
        ...r.jobTypes.values(),
      ].filter((res) => args.name === undefined || res.name === args.name);
      if (args.name !== undefined && resources.length === 0) {
        throw new CommandError("not_found", `Nothing is named ${args.name}.`);
      }
      return {
        resources: resources.map((res) => ({
          kind: res.kind,
          name: res.name,
          layer: res.layer,
          path: res.path,
          overrides: res.overrides,
          sha256: resourceSha256(res.text),
          built_in_changed: changed.has(res.path),
          ...(args.name === undefined
            ? {}
            : { text: replaced.get(res.path) ?? res.text }),
        })),
      };
    },
  };
}
