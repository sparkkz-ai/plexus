// Stages the app electron-builder packs, in the monorepo's own layout so the
// tray's relative imports of the core still resolve:
//   <out>/package.json                 name "Plexus", main = the tray entry
//   <out>/packages/{tray,plexus}/...   the tray and the core, without tests
//   <out>/node_modules/<name>/         the core's runtime dependencies
// The `name` here, not the tray's package name, is what electron-builder uses
// for the per-user install folder (%LOCALAPPDATA%\Programs\Plexus).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { toJavaScript } from "../../../scripts/stage-packages.mjs";
import constants from "./constants.cjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** @param {string} file */
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

/** @param {string} dir @param {string} dest @param {string[]} [entries] */
function copyPackage(dir, dest, entries) {
  const names =
    entries ??
    fs.readdirSync(dir).filter((n) => n !== "test" && n !== "node_modules");
  for (const name of names) {
    fs.cpSync(path.join(dir, name), path.join(dest, name), {
      recursive: true,
      dereference: true,
      filter: (src) =>
        !/[\\/](test|node_modules)([\\/]|$)/.test(path.relative(dir, src)),
    });
  }
}

/** The folder of `name` as Node finds it from `fromDir`, ignoring `exports`. @param {string} fromDir @param {string} name */
function findPackage(fromDir, name) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const found = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(found, "package.json")))
      return fs.realpathSync(found);
    if (path.dirname(dir) === dir)
      throw new Error(`cannot find ${name} from ${fromDir}`);
  }
}

/**
 * Copies `names` and their dependencies, resolved from `fromDir` the way
 * Node does, flat into `<out>/node_modules`.
 * @param {string} fromDir
 * @param {string[]} names
 * @param {string} out
 * @param {Set<string>} done
 */
function copyDependencies(fromDir, names, out, done) {
  for (const name of names) {
    if (done.has(name)) continue;
    done.add(name);
    const dir = findPackage(fromDir, name);
    copyPackage(dir, path.join(out, "node_modules", name));
    copyDependencies(
      dir,
      Object.keys(readJson(path.join(dir, "package.json")).dependencies ?? {}),
      out,
      done,
    );
  }
}

/** @param {{ root: string, out: string }} o */
export function stageApp({ root, out }) {
  fs.rmSync(out, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
  const tray = path.join(root, "packages", "tray");
  const core = path.join(root, "packages", "plexus");
  const trayPkg = readJson(path.join(tray, "package.json"));
  const corePkg = readJson(path.join(core, "package.json"));
  copyPackage(tray, path.join(out, "packages", "tray"), [
    "package.json",
    "src",
  ]);
  copyPackage(core, path.join(out, "packages", "plexus"));
  copyDependencies(
    core,
    Object.keys(corePkg.dependencies ?? {}),
    out,
    new Set(),
  );
  toJavaScript(path.join(out, "packages"));
  const sdk = path.join(out, "node_modules", "plexus-plugin-sdk");
  if (fs.existsSync(sdk)) toJavaScript(sdk);
  fs.writeFileSync(
    path.join(out, "package.json"),
    `${JSON.stringify(
      {
        name: constants.PRODUCT_NAME,
        version: trayPkg.version,
        description: "Plexus tray app",
        author: "Plexus contributors",
        license: trayPkg.license,
        main: "packages/tray/src/electron.js",
        // So electron-builder keeps the node_modules copied above.
        dependencies: corePkg.dependencies,
      },
      null,
      2,
    )}\n`,
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  stageApp({
    root: path.resolve(here, "..", "..", ".."),
    out: path.resolve(here, "..", "dist", "stage"),
  });
}
