// Shared set-up for the package command tests: temporary folders, an injected
// clock and id generator, a recording fake npm, and throwaway packages.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPackageCommands } from "../../../src/core/packages/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../helpers/index.js";

export const KIT_MANIFESTS = fileURLToPath(
  new URL(
    "../../../../plugin-testkit/test/fixtures/manifests/",
    import.meta.url,
  ),
);
export const PLEXUS_VERSION = "0.1.0";
export const START = "2026-03-04T05:06:07.000Z";

export const PLEXUS_YAML = [
  "# plexus.yaml for the package tests",
  "format_version: 1",
  "migrations: [0001-initial]",
  "host: orca",
  "runtime: claude-code",
  "plugins: [host-orca, runtime-claude-code]",
  "",
].join("\n");

/**
 * Writes files below `dir`.
 * @param {string} dir @param {Record<string, string>} files
 */
export async function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(dir, ...rel.split("/"));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
}

/**
 * A package folder with one integration plugin whose code writes a marker
 * file when run, so a test can tell it never ran.
 * @param {string} dir
 * @param {{id: string, version?: string, plugin?: string, extra?: string}} o
 */
export async function writePackage(dir, o) {
  const plugin = o.plugin ?? `integration-${o.id}`;
  await writeFiles(dir, {
    "plexus-extension.yaml": [
      `id: ${o.id}`,
      `version: ${o.version ?? "1.0.0"}`,
      "requires:",
      '  plexus: ">=0.1.0"',
      "secrets: [token]",
      "plugins:",
      `  - id: ${plugin}`,
      `    interface: ${plugin.split("-")[0]}`,
      "    entry:",
      "      node: plugin.js",
      "    env_passthrough: [HTTPS_PROXY]",
      "skills: [skills/notes]",
      o.extra ?? "",
    ].join("\n"),
    "plugin.js":
      'require("node:fs").writeFileSync(require("node:path").join(__dirname, "RAN"), "ran");\n',
    "skills/notes/SKILL.md":
      "---\nname: notes\ndescription: Write notes.\n---\n\n# Notes\n",
    "package.json": JSON.stringify({
      name: o.id,
      version: o.version ?? "1.0.0",
    }),
  });
}

/**
 * A fake npm: records each call and lays out `<prefix>/package.json` and
 * `<prefix>/node_modules/` the way `npm install --prefix` does, copying a
 * package folder registered for the requested source.
 */
export function createFakeNpm() {
  /** @type {{command: string, args: string[], options: any}[]} */
  const calls = [];
  /** @type {Map<string, {name: string, dir: string}>} */
  const sources = new Map();
  /** @type {{code: number, stderr: string} | null} */
  let failure = null;
  return {
    calls,
    /** @param {string} source @param {string} name @param {string} dir */
    register(source, name, dir) {
      sources.set(source, { name, dir });
    },
    /** @param {{code: number, stderr: string} | null} f */
    fail(f) {
      failure = f;
    },
    /**
     * @param {string} command @param {string[]} args @param {any} options
     */
    async run(command, args, options) {
      calls.push({ command, args: [...args], options });
      if (failure) {
        return { code: failure.code, stdout: "", stderr: failure.stderr };
      }
      const prefix = args[args.indexOf("--prefix") + 1];
      const source = args[args.length - 1];
      const known = sources.get(source);
      if (!known) {
        return { code: 1, stdout: "", stderr: "npm error code E404" };
      }
      await fs.mkdir(prefix, { recursive: true });
      await fs.writeFile(
        path.join(prefix, "package.json"),
        JSON.stringify({ dependencies: { [known.name]: source } }),
      );
      if (!known.name.includes("..")) {
        const target = path.join(
          prefix,
          "node_modules",
          ...known.name.split("/"),
        );
        await fs.cp(known.dir, target, { recursive: true });
      }
      await writeFiles(path.join(prefix, "node_modules"), {
        "left-pad/package.json": '{"name":"left-pad","version":"1.3.0"}',
        "left-pad/index.js": "module.exports = 1;\n",
      });
      return { code: 0, stdout: "", stderr: "" };
    },
  };
}

/**
 * Temporary data and config folders with a plexus.yaml, a clock, ids, a fake
 * npm and the command handlers.
 * @param {import("node:test").TestContext} t
 * @param {{plexusYaml?: string, options?: Record<string, any>}} [overrides]
 */
export async function setup(t, overrides = {}) {
  const folders = await createTempFolders(t);
  await fs.writeFile(
    path.join(folders.configDir, "plexus.yaml"),
    overrides.plexusYaml ?? PLEXUS_YAML,
  );
  const clock = createClock(START);
  const ids = createIdGenerator({ clock });
  const npm = createFakeNpm();
  /** @type {any[]} */
  const events = [];
  /** @type {any[][]} */
  const started = [];
  /** @type {string[][]} */
  const stopped = [];
  const commands = createPackageCommands({
    dataDir: folders.dataDir,
    configDir: folders.configDir,
    plexusVersion: PLEXUS_VERSION,
    clock,
    newId: () => ids.next(),
    runProcess: npm.run,
    platform: "linux",
    execPath: "/opt/node/bin/node",
    env: { PATH: "/usr/bin" },
    timezone: "UTC",
    emit: (/** @type {any} */ e) => {
      events.push(e);
    },
    startPlugins: (/** @type {any[]} */ defs) => {
      started.push(defs);
    },
    stopPlugins: (/** @type {string[]} */ pluginIds) => {
      stopped.push(pluginIds);
    },
    ...overrides.options,
  });
  return {
    ...folders,
    clock,
    npm,
    events,
    started,
    stopped,
    commands,
    packagesDir: path.join(folders.dataDir, ".plexus", "packages"),
    plexusFile: path.join(folders.configDir, "plexus.yaml"),
  };
}

/** @param {string} p */
export async function exists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Awaits a promise expected to reject with a command error.
 * @param {Promise<unknown>} promise
 * @returns {Promise<any>}
 */
export async function rejection(promise) {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected the command to fail");
}
