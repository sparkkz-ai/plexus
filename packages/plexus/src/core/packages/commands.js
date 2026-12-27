// Handlers for the `package.*` commands (API `commands/plugins.md`; plugin
// README 2.6). The `invoke` pipeline (RG-1a) checks args and the caller's
// credential before it calls a handler and turns a thrown
// `PluginCommandError` into the API error shape.

import fs from "node:fs/promises";
import path from "node:path";
import YAML from "yaml";
import { jcsSha256 } from "../jcs/index.js";
import { readDecl } from "../oauth/index.js";
import { atomicWrite } from "../store/documents/store.js";
import { PluginCommandError } from "../supervisor/commands.js";
import { isoWithOffset } from "../time/index.js";
import { retryBusy } from "../util/index.js";
import {
  runProcess as defaultRunProcess,
  fetchPackage,
  removeTree,
} from "./fetch.js";
import {
  isInside,
  MANIFEST_FILE,
  secretName,
  validateManifest,
} from "./validate.js";

/** Package id (plugin README 1). */
const PACKAGE_ID = /^[a-z0-9][a-z0-9-]{1,62}$/;
const ROLES = ["orchestrator", "job_orchestrator", "worker", "poll"];
/** Private to this module; cannot collide with a package id. */
const STAGING = ".staging";

/**
 * @typedef {import("../supervisor/index.js").PluginDef} PluginDef
 * @typedef {{id: string, source?: string, version?: string}} PackageEntry
 * @typedef {{
 *   dataDir: string,
 *   configDir: string,
 *   plexusVersion: string,
 *   clock: {nowMs(): number},
 *   newId: () => string,
 *   runProcess?: import("./fetch.js").RunProcess,
 *   platform?: NodeJS.Platform,
 *   execPath?: string,
 *   env?: Record<string, string | undefined>,
 *   timezone?: string,
 *   bundledPluginIds?: string[],
 *   pluginsInUse?: (pluginIds: string[]) => boolean | Promise<boolean>,
 *   startPlugins?: (defs: PluginDef[]) => unknown,
 *   stopPlugins?: (pluginIds: string[]) => unknown,
 *   emit?: (event: {type: "package.changed", data: {package: string, op: "added" | "removed" | "updated", version?: string}}) => void,
 * }} PackageCommandOptions
 */

/**
 * The install preview without its hash (API `package.inspect` result).
 * @param {any} m a valid manifest
 */
export function buildPlan(m) {
  const plugins = /** @type {any[]} */ (m.plugins ?? []);
  return {
    id: m.id,
    version: m.version,
    requires: m.requires.plexus,
    plugins: plugins.map((p) => ({ id: p.id, interface: p.interface })),
    secrets: (m.secrets ?? []).map(secretName),
    skills: m.skills ?? [],
    job_types: m.job_types ?? [],
    renderers: (m.dashboard ?? [])
      .filter((/** @type {any} */ c) => c.type === "cardRenderer")
      .map((/** @type {any} */ c) => ({ kind: c.kind, module: c.module })),
    env_passthrough: plugins.map((p) => ({
      plugin: p.id,
      names: p.env_passthrough ?? [],
    })),
    // A rule without roles applies to every role (runtime.md 4.1).
    agent_policy: (m.agent_policy ?? []).map((/** @type {any} */ r) => ({
      action: r.action,
      effect: r.effect,
      roles: r.roles ?? ROLES,
      ...(r.unless_direct ? { unless_direct: r.unless_direct } : {}),
    })),
    schedules: (m.schedules ?? []).map((/** @type {any} */ s) => ({
      id: `source:${m.id}/${s.id}`,
      skill: s.skill,
      interval: s.interval ?? null,
      cron: s.cron ?? null,
      mcp_read: s.mcp_read ?? [],
    })),
  };
}

/**
 * Supervisor definitions for a package's plugins (plugin README 2.3).
 * @param {Record<string, any>} m The package manifest.
 * @param {string} dir The package folder.
 * @returns {PluginDef[]}
 */
export function pluginDefs(m, dir) {
  const decls = m.secrets ?? [];
  const oauth = readDecl(m["x-oauth"], decls.map(secretName));
  return (m.plugins ?? []).map((/** @type {any} */ p) => ({
    id: p.id,
    interface: p.interface,
    dir,
    entry: p.entry ?? {},
    secrets: Array.isArray(p.secrets)
      ? decls.filter((/** @type {any} */ d) =>
          p.secrets.includes(secretName(d)),
        )
      : decls,
    ...((p.config_schema ?? m.config_schema)
      ? { config_schema: p.config_schema ?? m.config_schema }
      : {}),
    ...(oauth && p.interface === "integration" ? { oauth } : {}),
    env_passthrough: p.env_passthrough ?? [],
    whoami_env: p.whoami_env ?? [],
    package: m.id,
    version: m.version,
  }));
}

/**
 * @param {PackageCommandOptions} o
 */
export function createPackageCommands(o) {
  const packagesDir = path.join(o.dataDir, ".plexus", "packages");
  const plexusFile = path.join(o.configDir, "plexus.yaml");
  const run = o.runProcess ?? defaultRunProcess;
  const pluginsInUse = o.pluginsInUse ?? (() => false);
  const emit = o.emit ?? (() => {});

  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  /** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
  const serial = (fn) => {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  };

  /** Creates `.plexus/packages/` and checks it has not been linked away. */
  const packagesRoot = async () => {
    await fs.mkdir(packagesDir, { recursive: true });
    const real = await fs.realpath(packagesDir);
    if (!isInside(await fs.realpath(o.dataDir), real)) {
      throw new PluginCommandError(
        "internal",
        ".plexus/packages resolves outside the data folder.",
      );
    }
    return real;
  };

  /**
   * Removes a staging folder, and `.staging` itself once it is empty.
   * @param {string} workDir
   */
  const unstage = async (workDir) => {
    await removeTree(workDir);
    await fs.rmdir(path.dirname(workDir)).catch(() => {});
  };

  const readPlexus = async () => {
    const text = await fs.readFile(plexusFile, "utf8");
    const doc = YAML.parseDocument(text, { version: "1.2" });
    const js = doc.toJS() ?? {};
    /** @type {PackageEntry[]} */
    const entries = (js.packages ?? []).map((/** @type {any} */ e) =>
      typeof e === "string" ? { id: e } : e,
    );
    return { doc, js, entries };
  };

  /**
   * The installed folder of a package id, or null when it is not a real
   * folder in `.plexus/packages/`.
   * @param {string} id
   */
  const installedDir = async (id) => {
    if (!PACKAGE_ID.test(id)) return null;
    const dir = path.join(packagesDir, id);
    try {
      const st = await fs.lstat(dir);
      return st.isDirectory() ? dir : null;
    } catch {
      return null;
    }
  };

  /** @param {string} id @returns {Promise<any>} */
  const installedManifest = async (id) => {
    const dir = await installedDir(id);
    if (!dir) return null;
    try {
      const m = YAML.parse(
        await fs.readFile(path.join(dir, MANIFEST_FILE), "utf8"),
        { version: "1.2" },
      );
      return m && typeof m === "object" ? m : null;
    } catch {
      return null;
    }
  };

  /** @param {any} m @returns {string[]} */
  const pluginIdsOf = (m) =>
    Array.isArray(m?.plugins)
      ? m.plugins.map((/** @type {any} */ p) => p?.id).filter(Boolean)
      : [];

  /**
   * The API `Package` for an installed package, or null.
   * @param {PackageEntry} entry
   */
  const packageRecord = async (entry) => {
    const dir = await installedDir(entry.id);
    const m = await installedManifest(entry.id);
    if (!dir || !m) return null;
    const { mtimeMs } = await fs.stat(dir);
    return {
      id: entry.id,
      version: String(m.version),
      source: entry.source ?? entry.id,
      plugins: pluginIdsOf(m),
      secrets: (m.secrets ?? []).map(secretName),
      installed: isoWithOffset(mtimeMs, o.timezone ?? "system"),
    };
  };

  /**
   * Fetches and validates a source in a fresh staging folder. The caller
   * removes `workDir`.
   * @param {string} source
   */
  const stage = async (source) => {
    await packagesRoot();
    const workDir = path.join(packagesDir, STAGING, o.newId());
    try {
      const fetched = await fetchPackage({
        source,
        workDir,
        run,
        platform: o.platform ?? process.platform,
        execPath: o.execPath ?? process.execPath,
        env: o.env ?? process.env,
      });
      let ownId;
      try {
        ownId = YAML.parse(
          await fs.readFile(path.join(fetched.dir, MANIFEST_FILE), "utf8"),
          { version: "1.2" },
        )?.id;
      } catch {
        ownId = undefined;
      }
      const { entries } = await readPlexus();
      const installedPluginIds = new Set(o.bundledPluginIds ?? []);
      for (const e of entries) {
        if (e.id === ownId) continue;
        for (const id of pluginIdsOf(await installedManifest(e.id))) {
          installedPluginIds.add(id);
        }
      }
      const res = await validateManifest(fetched.dir, {
        plexusVersion: o.plexusVersion,
        installedPluginIds,
      });
      const failed = res.problems.filter((p) => p.rule !== "M10");
      if (failed.length > 0) {
        const code = failed.every((p) => p.code === "conflict")
          ? "conflict"
          : "invalid";
        throw new PluginCommandError(
          code,
          code === "conflict"
            ? `The package ${ownId} declares a plugin id another package provides.`
            : `The package from ${source} is invalid: ${failed[0].reason}.`,
          {
            errors: failed.map((p) => ({
              path: p.field,
              message: `${p.rule} ${p.reason}`,
            })),
          },
        );
      }
      const m = res.manifest;
      if (
        fetched.npmName !== null &&
        fetched.npmName !== m.id &&
        !fetched.npmName.endsWith(`/${m.id}`)
      ) {
        throw new PluginCommandError(
          "invalid",
          `The npm name ${fetched.npmName} must be ${m.id} or @<scope>/${m.id}.`,
          { errors: [{ path: "/id", message: "npm name differs from id" }] },
        );
      }
      const body = buildPlan(m);
      const plan = { ...body, plan_sha256: jcsSha256(body) };
      return {
        workDir,
        dir: fetched.dir,
        manifest: m,
        plan,
        recorded: fetched.recorded,
      };
    } catch (err) {
      await unstage(workDir);
      throw err;
    }
  };

  /**
   * Rewrites the `packages:` and `plugins:` lists in plexus.yaml, keeping
   * comments and order.
   * @param {string} id
   * @param {PackageEntry | null} entry null removes the package
   * @param {string[]} remove plugin ids to drop
   * @param {string[]} add plugin ids to append
   */
  const writePlexus = async (id, entry, remove, add) => {
    const { doc } = await readPlexus();
    if (!YAML.isSeq(doc.get("packages"))) {
      doc.set("packages", doc.createNode([]));
    }
    const packages = /** @type {YAML.YAMLSeq} */ (doc.get("packages"));
    const idx = packages.items.findIndex((n) =>
      YAML.isScalar(n) ? n.value === id : YAML.isMap(n) && n.get("id") === id,
    );
    if (entry === null) {
      if (idx >= 0) packages.items.splice(idx, 1);
    } else if (idx >= 0) {
      packages.items[idx] = doc.createNode(entry);
    } else {
      packages.items.push(doc.createNode(entry));
    }
    const plugins = /** @type {YAML.YAMLSeq} */ (doc.get("plugins"));
    const drop = new Set(remove.filter((p) => !add.includes(p)));
    plugins.items = plugins.items.filter(
      (n) => !(YAML.isScalar(n) && drop.has(String(n.value))),
    );
    const have = new Set(
      plugins.items.map((n) => String(YAML.isScalar(n) ? n.value : "")),
    );
    for (const p of add) {
      if (!have.has(p)) plugins.items.push(doc.createNode(p));
    }
    await atomicWrite(plexusFile, String(doc).replace(/\r\n/g, "\n"));
  };

  return {
    /** @param {Record<string, never>} _args */
    async "package.list"(_args) {
      const { entries } = await readPlexus();
      const packages = [];
      for (const e of entries) {
        const rec = await packageRecord(e);
        if (rec) packages.push(rec);
      }
      return { packages };
    },

    /** @param {{source: string}} args */
    "package.inspect"(args) {
      return serial(async () => {
        const staged = await stage(args.source);
        await unstage(staged.workDir);
        return staged.plan;
      });
    },

    /** @param {{source: string, confirm: string}} args */
    "package.add"(args) {
      return serial(async () => {
        const staged = await stage(args.source);
        try {
          const { plan, manifest } = staged;
          if (plan.plan_sha256 !== args.confirm) {
            throw new PluginCommandError(
              "conflict",
              `The package ${plan.id} changed since it was inspected.`,
              { current: plan.plan_sha256, plan },
            );
          }
          const id = plan.id;
          const { entries } = await readPlexus();
          const listed = entries.find((e) => e.id === id);
          const old = await installedManifest(id);
          if (listed && old && String(old.version) === plan.version) {
            return await packageRecord(listed);
          }
          const oldPlugins = pluginIdsOf(old);
          const op = old ? "updated" : "added";
          if (oldPlugins.length > 0) {
            if (await pluginsInUse(oldPlugins)) {
              throw new PluginCommandError(
                "conflict",
                `Live sessions use the plugins of ${id} ${old.version}.`,
              );
            }
            await o.stopPlugins?.(oldPlugins);
          }
          await packagesRoot();
          const target = path.join(packagesDir, id);
          const previous = path.join(staged.workDir, "previous");
          try {
            await fs.lstat(target);
            await retryBusy(() => fs.rename(target, previous));
          } catch (err) {
            if (/** @type {any} */ (err)?.code !== "ENOENT") throw err;
          }
          await retryBusy(() => fs.rename(staged.dir, target));
          const now = new Date(o.clock.nowMs());
          await fs.utimes(target, now, now);
          const entry = { id, source: staged.recorded, version: plan.version };
          await writePlexus(id, entry, oldPlugins, pluginIdsOf(manifest));
          emit({
            type: "package.changed",
            data: { package: id, op, version: plan.version },
          });
          await o.startPlugins?.(pluginDefs(manifest, target));
          return await packageRecord(entry);
        } finally {
          await unstage(staged.workDir);
        }
      });
    },

    /** @param {{id: string}} args */
    "package.remove"(args) {
      return serial(async () => {
        const id = args.id;
        const notFound = () =>
          new PluginCommandError(
            "not_found",
            `Package ${String(id)} does not exist.`,
          );
        if (typeof id !== "string" || !PACKAGE_ID.test(id)) throw notFound();
        const { js, entries } = await readPlexus();
        const listed = entries.some((e) => e.id === id);
        await packagesRoot();
        const dir = path.join(packagesDir, id);
        let present = true;
        try {
          await fs.lstat(dir);
        } catch {
          present = false;
        }
        if (!listed && !present) throw notFound();
        const pluginIds = pluginIdsOf(await installedManifest(id));
        const selected = [`host-${js.host}`, `runtime-${js.runtime}`];
        const chosen = pluginIds.find((p) => selected.includes(p));
        if (chosen) {
          throw new PluginCommandError(
            "conflict",
            `Package ${id} supplies the selected plugin ${chosen}.`,
          );
        }
        if (pluginIds.length > 0 && (await pluginsInUse(pluginIds))) {
          throw new PluginCommandError(
            "conflict",
            `Live sessions use the plugins of package ${id}.`,
          );
        }
        if (pluginIds.length > 0) await o.stopPlugins?.(pluginIds);
        await writePlexus(id, null, pluginIds, []);
        if (present) {
          const st = await fs.lstat(dir);
          if (st.isSymbolicLink()) await retryBusy(() => fs.unlink(dir));
          else await removeTree(dir);
        }
        emit({ type: "package.changed", data: { package: id, op: "removed" } });
        return { removed: true };
      });
    },
  };
}
