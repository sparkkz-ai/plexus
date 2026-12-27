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
 * @param {{id: string, version?: string, plugin?: string, extra?: string, dependencies?: Record<string, string>}} o
 */
export async function writePackage(dir, o) {
  const plugin = o.plugin ?? `integration-${o.id}`;
  await writeFiles(dir, {
    "plexus-extension.yaml": [
      `id: ${o.id}`,
      `version: ${o.version ?? "1.0.0"}`,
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
      dependencies: o.dependencies,
    }),
  });
}

/**
 * Fake git and npm: records each call. `git clone` copies the folder
 * registered for the address; `npm install` adds a `left-pad` dependency.
 */
export function createFakePrograms() {
  /** @type {{command: string, args: string[], options: any}[]} */
  const calls = [];
  /** @type {Map<string, string>} */
  const repos = new Map();
  /** @type {string | null} */
  let failure = null;
  return {
    calls,
    /** @param {string} address @param {string} dir */
    register(address, dir) {
      repos.set(address, dir);
    },
    /** @param {string | null} stderr What the next calls fail with. */
    fail(stderr) {
      failure = stderr;
    },
    /**
     * @param {string} command @param {string[]} args @param {any} options
     */
    async run(command, args, options) {
      calls.push({ command, args: [...args], options });
      if (failure) return { code: 1, stdout: "", stderr: failure };
      if (command === "git") {
        const [address, to] = args.slice(-2);
        const dir = repos.get(address);
        if (!dir) {
          return {
            code: 128,
            stdout: "",
            stderr: "remote: Repository not found.",
          };
        }
        await fs.cp(dir, to, { recursive: true });
        await writeFiles(to, { ".git/HEAD": "ref: refs/heads/main\n" });
      } else {
        await writeFiles(path.join(options.cwd, "node_modules"), {
          "left-pad/package.json": '{"name":"left-pad","version":"1.3.0"}',
          "left-pad/index.js": "module.exports = 1;\n",
        });
      }
      return { code: 0, stdout: "", stderr: "" };
    },
  };
}

/**
 * Temporary data and config folders with a plexus.yaml, a clock, ids, fake
 * git and npm, and the command handlers.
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
  const programs = createFakePrograms();
  /** @type {any[]} */
  const events = [];
  /** @type {any[][]} */
  const started = [];
  /** @type {string[][]} */
  const stopped = [];
  const commands = createPackageCommands({
    dataDir: folders.dataDir,
    configDir: folders.configDir,
    clock,
    newId: () => ids.next(),
    runProcess: programs.run,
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
    programs,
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
