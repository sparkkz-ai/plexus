// Server assembly helpers (SV-7): what `startServer` builds from the config
// and data folders to wire the merged modules: plexus.yaml, the installed
// packages, the layer resolver, the inbox's job writes and the persistence of
// `plugin.enable` and `plugin.disable` in plexus.yaml (SCR-044).

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { selectLayers } from "../assembler/select.js";
import { applyPlexusDefaults } from "../config/index.js";
import { coreJobTypes, findJob, loadJob } from "../jobs/index.js";
import { loadLayer, loadUserLayer, resolveLayers } from "../layers/index.js";
import { MANIFEST_FILE } from "../packages/index.js";

/**
 * @typedef {import("../registry/handlers.js").Handler} Handler
 * @typedef {import("../jobs/read.js").JobType} JobType
 * @typedef {{ id: string, dir: string, manifest: Record<string, any> }} InstalledPackage
 */

const CORE_CONTENT = fileURLToPath(
  new URL("../../../content/", import.meta.url),
);

/** The first-party packages shipped inside the plexus package. */
const FIRST_PARTY_DIR = fileURLToPath(
  new URL("../../../plugins/", import.meta.url),
);

// plexus.yaml is not a front matter document: a kind with no grammar has the
// store write the text as given (as `policy.set` does).
const RAW_KIND = "Run record";

/** @param {unknown} err */
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/**
 * plexus.yaml with its defaults. The server reads it leniently: `plexus
 * doctor` reports a file that fails its rules.
 * @param {string} configDir
 * @returns {Promise<Record<string, any>>}
 */
export async function readPlexus(configDir) {
  let text = "";
  try {
    text = await fs.readFile(path.join(configDir, "plexus.yaml"), "utf8");
  } catch (err) {
    if (/** @type {any} */ (err)?.code !== "ENOENT") throw err;
  }
  const raw = YAML.parse(text, { version: "1.2" });
  return applyPlexusDefaults(raw && typeof raw === "object" ? raw : {});
}

/**
 * The packages of `packages:` in plexus.yaml with their installed manifests;
 * one that cannot be read is logged and left out.
 * @param {string} dataDir
 * @param {Record<string, any>} plexus
 * @param {(message: string, error: unknown) => void} log
 * @returns {Promise<InstalledPackage[]>}
 */
export async function installedPackages(dataDir, plexus, log) {
  /** @type {InstalledPackage[]} */
  const out = [];
  for (const entry of plexus.packages ?? []) {
    const id = typeof entry === "string" ? entry : entry?.id;
    if (typeof id !== "string") continue;
    const dir = path.join(dataDir, ".plexus", "packages", id);
    try {
      const manifest = YAML.parse(
        await fs.readFile(path.join(dir, MANIFEST_FILE), "utf8"),
        { version: "1.2" },
      );
      out.push({ id, dir, manifest: manifest ?? {} });
    } catch (err) {
      log(`reading package ${id}: ${errorText(err)}`, err);
    }
  }
  return out;
}

/**
 * The ids of the first-party plugins plexus.yaml enables: `plugins:` plus the
 * selected host and runtime, which count as enabled without it.
 * @param {Record<string, any> | undefined} plexus
 * @returns {string[]}
 */
export function enabledFirstPartyIds(plexus) {
  if (!plexus) return [];
  return [
    ...new Set([
      ...(Array.isArray(plexus.plugins) ? plexus.plugins : []),
      ...(plexus.host ? [`host-${plexus.host}`] : []),
      ...(plexus.runtime ? [`runtime-${plexus.runtime}`] : []),
    ]),
  ];
}

/**
 * The enabled first-party packages with their bundled manifests; one that
 * cannot be read is left out, and a disabled one is not read.
 * @param {Record<string, any> | undefined} plexus
 * @param {string} [firstPartyDir] Defaults to the bundled plugins folder.
 * @returns {Promise<InstalledPackage[]>}
 */
export async function firstPartyPackages(
  plexus,
  firstPartyDir = FIRST_PARTY_DIR,
) {
  /** @type {InstalledPackage[]} */
  const out = [];
  for (const id of enabledFirstPartyIds(plexus)) {
    const dir = path.join(firstPartyDir, id);
    try {
      const manifest = YAML.parse(
        await fs.readFile(path.join(dir, MANIFEST_FILE), "utf8"),
        { version: "1.2" },
      );
      out.push({ id, dir, manifest: manifest ?? {} });
    } catch {
      // Not a bundled plugin, or unreadable: `loadLayers` skips it the same way.
    }
  }
  return out;
}

/**
 * The packages whose `agent_policy` and `schedules` count: the enabled
 * first-party packages, then the installed ones. A package of both lists
 * counts once, as the installed copy.
 * @param {InstalledPackage[]} firstParty
 * @param {InstalledPackage[]} installed
 * @returns {InstalledPackage[]}
 */
export function activePackages(firstParty, installed) {
  const ids = new Set(installed.map((p) => p.id));
  return [...firstParty.filter((p) => !ids.has(p.id)), ...installed];
}

/**
 * Loads the core, first-party package, installed package and user layers; a
 * layer that fails to load is logged and left out. With `plexus`, the
 * first-party packages of its `plugins:` are loaded and the layers ordered by
 * `selectLayers`, so a host or runtime package's fragments count only while
 * it is the selected host or runtime (instructions README 2.1, plugin
 * README 2.6).
 * @param {object} o
 * @param {string} o.configDir
 * @param {InstalledPackage[]} o.packages
 * @param {(message: string, error: unknown) => void} o.log
 * @param {Record<string, any>} [o.plexus] plexus.yaml, for the first-party layers.
 * @param {string} [o.firstPartyDir] Defaults to the bundled plugins folder.
 */
export async function loadLayers({
  configDir,
  packages,
  log,
  plexus,
  firstPartyDir = FIRST_PARTY_DIR,
}) {
  /** @type {import("../layers/index.js").Layer[]} */
  const layers = [];
  const load = async (
    /** @type {string} */ what,
    /** @type {() => Promise<any>} */ fn,
    /** @type {import("../layers/index.js").Layer[]} */ into = layers,
  ) => {
    try {
      into.push(await fn());
    } catch (err) {
      log(`loading the ${what} layer: ${errorText(err)}`, err);
    }
  };
  await load("core", () => loadLayer(CORE_CONTENT));
  /** @type {import("../layers/index.js").Layer[]} */
  const firstParty = [];
  const ids = enabledFirstPartyIds(plexus);
  if (plexus) {
    for (const id of ids) {
      const dir = path.join(firstPartyDir, id);
      try {
        await fs.access(path.join(dir, MANIFEST_FILE));
      } catch {
        continue;
      }
      await load(id, () => loadLayer(dir), firstParty);
    }
  }
  /** @type {import("../layers/index.js").Layer[]} */
  const installed = [];
  for (const p of packages) await load(p.id, () => loadLayer(p.dir), installed);
  /** @type {import("../layers/index.js").Layer[]} */
  const user = [];
  await load("user", () => loadUserLayer(configDir), user);
  const core = layers[0];
  if (!plexus || !core) return [...layers, ...installed, ...user];
  return selectLayers({
    core,
    firstParty,
    installed,
    user: user[0],
    plexus: /** @type {import("../assembler/select.js").PlexusSelection} */ ({
      host: plexus.host,
      runtime: plexus.runtime,
      plugins: ids,
      packages: packages.map((p) => p.id),
    }),
  });
}

/**
 * The layer resolver over the core, the installed packages and the user
 * layer, resolved once at start-up.
 * @param {object} o
 * @param {string} o.configDir
 * @param {InstalledPackage[]} o.packages
 * @param {(message: string, error: unknown) => void} o.log
 * @param {Record<string, any>} [o.plexus] plexus.yaml, for the first-party layers.
 */
export async function loadResolver({ configDir, packages, log, plexus }) {
  const layers = await loadLayers({ configDir, packages, log, plexus });
  const resolution = resolveLayers(layers);
  for (const f of resolution.findings) {
    if (f.severity === "error") log(`layers: ${f.path}: ${f.message}`, null);
  }

  /** @type {Map<string, JobType & { layer: string }>} */
  const types = new Map([
    ["task", { ...coreJobTypes("task"), name: "task", layer: "core" }],
  ]);
  for (const [name, r] of resolution.jobTypes) {
    if (r.error) continue;
    try {
      const parsed = YAML.parse(r.text, { version: "1.2" }) ?? {};
      types.set(name, { ...parsed, name, layer: r.layer });
    } catch (err) {
      log(`job type ${name} of ${r.layer}: ${errorText(err)}`, err);
    }
  }
  return {
    /** @param {string} name */
    jobTypes: (name) => types.get(name),
    listJobTypes: () => [...types.values()],
    /** @param {string} skill */
    skillExists: (skill) => resolution.skills.has(skill),
    /** The resolved skills a runtime installs (runtime.md 5). */
    skills: () =>
      [...resolution.skills.values()]
        .filter((r) => !r.error)
        .map((r) => ({ name: r.name, text: r.text })),
    // For role.show (SE-2).
    resolution,
    core: layers.find((l) => l.id === "core") ?? null,
  };
}

/**
 * Whether a source id is an agent-run source of an installed package
 * (`<package id>/<schedule id>`).
 * @param {InstalledPackage[]} packages
 */
export function sourceIds(packages) {
  const ids = new Set(
    packages.flatMap((p) =>
      (p.manifest.schedules ?? []).map(
        (/** @type {any} */ s) => `${p.id}/${s.id}`,
      ),
    ),
  );
  return (/** @type {string} */ source) => ids.has(source);
}

/**
 * The write spec a handler passes to `ctx.write`, taken without running it.
 * @param {Handler} handler
 * @param {Record<string, unknown>} args
 * @param {string} actor
 * @returns {Promise<any>}
 */
function writeSpecOf(handler, args, actor) {
  return new Promise((resolve, reject) => {
    const ctx = /** @type {any} */ ({
      actor,
      write: (/** @type {any} */ spec) => {
        resolve(spec);
        // The handler's own reply is not used.
        return new Promise(() => {});
      },
    });
    Promise.resolve(handler(args, ctx)).catch(reject);
  });
}

/** Registry `JobSummary` keys of a `Job`. */
const SUMMARY = [
  "id",
  "type",
  "status",
  "outcome",
  "title",
  "labels",
  "refs",
  "waiting_on",
  "rank",
  "created",
  "updated",
  "pending",
  "archived",
  "rev",
];

/**
 * A job write of `job.create` or `job.setFields`, run inside the inbox
 * command's write (`InboxJobs`).
 * @param {() => Promise<any>} specOf
 * @returns {import("../intake/items/index.js").JobWrite}
 */
function jobWrite(specOf) {
  /** @type {any} */
  let spec = null;
  return {
    async check(ctx) {
      spec = await specOf();
      return spec.check?.(ctx);
    },
    async documents(docs, ctx) {
      await spec.documents?.(docs, ctx);
    },
    async rows(tx, ctx) {
      const made = await spec.rows(tx, ctx);
      /** @type {Record<string, unknown>} */
      const job = {};
      for (const key of SUMMARY) {
        if (made.result[key] !== undefined) job[key] = made.result[key];
      }
      return { job, events: made.events ?? [] };
    },
  };
}

/**
 * `InboxJobs` over the job command handlers (RG-5a `job.create`, and
 * `job.setFields` `add_refs` to track).
 * @param {Record<string, Handler>} handlers
 * @param {import("../jobs/read.js").JobsDeps} jobsDeps
 * @returns {import("../intake/items/index.js").InboxJobs}
 */
export function inboxJobs(handlers, jobsDeps) {
  return {
    create: (args, actor) =>
      jobWrite(() => writeSpecOf(handlers["job.create"], args, actor)),
    track: (job, refs, actor) =>
      jobWrite(async () => {
        const place = await findJob(jobsDeps.dataDir, job);
        const current = place ? await loadJob(jobsDeps, place) : null;
        const hasPrimary = (current?.front.refs ?? []).some(
          (/** @type {any} */ r) => r.role === "primary",
        );
        const add = refs.map((r, i) =>
          i === 0 && current && !hasPrimary ? { ...r, role: "primary" } : r,
        );
        return writeSpecOf(
          handlers["job.setFields"],
          { id: job, add_refs: add },
          actor,
        );
      }),
  };
}

/**
 * SCR-044: `plugin.disable` removes the id from `plugins:` in plexus.yaml and
 * `plugin.enable` adds it back, in the command's own write. A plexus.yaml
 * without `plugins:` is left alone. A plugin disabled after crashes does not
 * pass through here and stays listed.
 * @param {Record<string, Handler>} table Changed in place.
 * @param {object} o
 * @param {string} o.configDir
 * @param {() => Record<string, any>} o.plexus
 * @param {(next: Record<string, any>) => void} o.setPlexus
 * @param {(id: string, actor: string) => Promise<void>} [o.onDisable]
 *   After a disable: a one-shot plugin setting is reset. The disable itself
 *   also clears the plugin's poll cursor, so a later enable starts from now.
 */
export function persistPluginState(
  table,
  { configDir, plexus, setPlexus, onDisable },
) {
  const file = path.join(configDir, "plexus.yaml");
  for (const [name, on] of /** @type {const} */ ([
    ["plugin.enable", true],
    ["plugin.disable", false],
  ])) {
    const base = table[name];
    table[name] = async (args, ctx) => {
      const id = /** @type {string} */ (args.id);
      const listed = () => {
        const plugins = plexus().plugins;
        return Array.isArray(plugins) ? plugins.includes(id) : null;
      };
      /** @type {string[] | null} */
      let next = null;
      /** @param {any} spec */
      const withYaml = (spec) => ({
        ...spec,
        rows: on
          ? spec.rows
          : (/** @type {any} */ tx, /** @type {any} */ c) => {
              tx.db
                .prepare("DELETE FROM cursors WHERE source = ?")
                .run(`poll:${id}`);
              return spec.rows?.(tx, c);
            },
        async documents(/** @type {any} */ docs, /** @type {any} */ c) {
          await spec.documents?.(docs, c);
          const doc = YAML.parseDocument(await fs.readFile(file, "utf8"), {
            version: "1.2",
          });
          const plugins = doc.toJS()?.plugins;
          if (!Array.isArray(plugins) || plugins.includes(id) === on) return;
          next = on ? [...plugins, id] : plugins.filter((p) => p !== id);
          doc.setIn(["plugins"], doc.createNode(next));
          await docs.write(file, String(doc), RAW_KIND);
        },
      });
      let wrote = false;
      const result = await base(args, {
        ...ctx,
        write: (spec) => {
          wrote = true;
          return ctx.write(withYaml(spec));
        },
      });
      const state = listed();
      if (!wrote && (!on || (state !== null && state !== on))) {
        await ctx.write(withYaml({ rows: () => ({ result }) }));
      }
      if (next) setPlexus({ ...plexus(), plugins: next });
      if (!on) await onDisable?.(id, /** @type {string} */ (ctx.actor));
      return result;
    };
  }
}
