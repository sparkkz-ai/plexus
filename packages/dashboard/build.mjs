// Builds the React screens into packages/plexus/src/dashboard/shell/assets/app:
//   node packages/dashboard/build.mjs           writes the files
//   node packages/dashboard/build.mjs --check   fails when they are out of date
// The output is committed, so a checkout, the tray and the published package
// serve it without a build step. React sits in its own file, which changes
// only when React does.

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.resolve(HERE, "../plexus/src/dashboard/shell/assets");
const OUT = path.join(ASSETS, "app");

/** React's licence asks for its text with every copy. */
const LICENSE = fs
  .readFileSync(
    path.join(
      path.dirname(createRequire(import.meta.url).resolve("react")),
      "LICENSE",
    ),
    "utf8",
  )
  .replaceAll("\r\n", "\n");

/** Everything the screens take from React. */
const REACT = `
export { Component, createElement, Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
export { jsx, jsxs } from "react/jsx-runtime";
export { createPortal } from "react-dom";
export { createRoot } from "react-dom/client";
`;

/** The page's own modules stay separate files, so there is one of each. */
const shared = {
  name: "shared",
  setup(/** @type {import("esbuild").PluginBuild} */ b) {
    b.onResolve({ filter: /^react(-dom)?(\/|$)/ }, (args) =>
      args.importer.includes("node_modules") || args.importer === "<stdin>"
        ? undefined
        : { path: "./react.js", external: true },
    );
    b.onResolve({ filter: /^\./ }, (args) => {
      const file = path.resolve(args.resolveDir, args.path);
      const rel = path.relative(ASSETS, file);
      return rel.startsWith("..")
        ? undefined
        : { path: `/assets/${rel.replaceAll("\\", "/")}`, external: true };
    });
  },
};

/** @type {import("esbuild").BuildOptions} */
const common = {
  absWorkingDir: HERE,
  bundle: true,
  format: "esm",
  target: "es2022",
  write: false,
  legalComments: "inline",
  define: { "process.env.NODE_ENV": '"production"' },
};

/** @returns {Promise<Map<string, string>>} The built files by name. */
export async function buildDashboard() {
  const [react, app] = await Promise.all([
    build({
      ...common,
      stdin: { contents: REACT, resolveDir: HERE },
      minify: true,
      banner: { js: `/*!\n${LICENSE}*/` },
      outfile: path.join(OUT, "react.js"),
    }),
    build({
      ...common,
      entryPoints: {
        approvals: "src/approvals.tsx",
        board: "src/board/board.tsx",
        popup: "src/popup/popup.tsx",
        settings: "src/settings/settings.tsx",
        sessions: "src/sessions/sessions.tsx",
      },
      jsx: "automatic",
      outdir: OUT,
      plugins: [shared],
    }),
  ]);
  return new Map(
    [...react.outputFiles, ...app.outputFiles].map((f) => [
      path.basename(f.path),
      f.text,
    ]),
  );
}

/** Names of built files that differ from what is on disk. */
export async function staleFiles() {
  const files = await buildDashboard();
  return [...files]
    .filter(([name, text]) => {
      const file = path.join(OUT, name);
      return !fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text;
    })
    .map(([name]) => name);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.includes("--check")) {
    const stale = await staleFiles();
    if (stale.length > 0) {
      console.error(
        `Out of date: ${stale.join(", ")}. Run: npm run build -w packages/dashboard`,
      );
      process.exit(1);
    }
  } else {
    fs.mkdirSync(OUT, { recursive: true });
    for (const [name, text] of await buildDashboard()) {
      fs.writeFileSync(path.join(OUT, name), text);
      console.log(`${name} ${Math.round(text.length / 1024)} KB`);
    }
  }
}
