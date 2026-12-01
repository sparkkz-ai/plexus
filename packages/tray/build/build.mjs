// Builds the unsigned tray artefacts for this platform:
//   node build/build.mjs [darwin|win32]
// Stages the app (stage.mjs), then runs electron-builder. Nothing is
// published or signed here (TR-4b).

import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stageApp } from "./stage.mjs";

const tray = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** electron-builder's arguments for a platform: macOS dmg and zip, Windows NSIS x64. @param {string} platform */
export function builderArgs(platform) {
  const targets = {
    darwin: ["--mac", "dmg", "zip"],
    win32: ["--win", "nsis", "--x64"],
  };
  const t = /** @type {Record<string, string[]>} */ (targets)[platform];
  if (!t) throw new Error(`no tray build for ${platform}`);
  return [
    ...t,
    "--config",
    "build/electron-builder.config.cjs",
    "--publish",
    "never",
  ];
}

async function main() {
  const platform = process.argv[2] ?? process.platform;
  const args = builderArgs(platform);
  // The staged app is in a temporary folder, so no copy of its code sits in
  // the repository for the linter or the type checker to find.
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "px-tray-"));
  try {
    stageApp({ root: path.resolve(tray, "..", ".."), out: stage });
    const cli = createRequire(import.meta.url).resolve(
      "electron-builder/cli.js",
    );
    await new Promise((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [cli, ...args, `--config.directories.app=${stage}`],
        { cwd: tray },
      );
      child.stdout?.pipe(process.stdout);
      child.stderr?.pipe(process.stderr);
      child.on("exit", (code) =>
        code === 0
          ? resolve(null)
          : reject(new Error(`electron-builder exited ${code}`)),
      );
    });
  } finally {
    fs.rmSync(stage, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  }
  // Leave only the artefacts: the unpacked app folders hold code and the
  // debug file is YAML the linter would read.
  const dist = path.join(tray, "dist");
  for (const entry of fs.readdirSync(dist, { withFileTypes: true })) {
    if (entry.isDirectory() || entry.name === "builder-debug.yml") {
      fs.rmSync(path.join(dist, entry.name), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  });
}
