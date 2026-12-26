// Docs command check. Every `plexus <words>` in a code span or fenced block of docs/*.md
// must be a CLI form in registry.json (or `help`).
// Usage: node scripts/check-docs-commands.mjs [<docs dir>]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FLAGS = new Set(["--json", "--quiet", "--all", "--help", "--version"]);

function cliForms(registryPath) {
  const registry = JSON.parse(fs.readFileSync(registryPath, "utf8"));
  const forms = new Set(["help"]);
  for (const c of registry.commands) if (c.cli) forms.add(c.cli);
  return [...forms].map((f) => f.split(" "));
}

function codeLines(markdown) {
  const lines = [];
  let fenced = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
    } else if (fenced) {
      lines.push(line);
    } else {
      for (const m of line.matchAll(/`([^`]+)`/g)) lines.push(m[1]);
    }
  }
  return lines;
}

function commandsIn(line) {
  const found = [];
  const re = /(?:^|[\s(])plexus\s+([^|&;>]*)/g;
  for (const m of line.matchAll(re)) {
    const tokens = [];
    const words = m[1].trim().split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      if (words[i] === "--data") i++;
      else tokens.push(words[i].replace(/^["']|["'.,:)\\]+$/g, ""));
    }
    found.push(tokens);
  }
  return found;
}

/**
 * @param {{docsDir?: string, registryPath?: string}} [options]
 * @returns {{ok: boolean, errors: string[], checked: number}}
 */
export function checkDocs(options = {}) {
  const docsDir = options.docsDir ?? path.join(ROOT, "docs");
  const forms = cliForms(
    options.registryPath ??
      path.join(ROOT, "packages/plexus/src/core/registry/registry.json"),
  );
  const errors = [];
  let checked = 0;
  const files = fs
    .readdirSync(docsDir)
    .filter((f) => f.endsWith(".md"))
    .sort();
  for (const file of files) {
    const text = fs.readFileSync(path.join(docsDir, file), "utf8");
    for (const line of codeLines(text)) {
      for (const all of commandsIn(line)) {
        checked++;
        const tokens = all.filter((t) => !FLAGS.has(t));
        const bareFlag = tokens.length === 0 && all.length > 0;
        const known =
          bareFlag || forms.some((f) => f.every((w, i) => tokens[i] === w));
        if (!known)
          errors.push(
            `${file}: plexus ${all.join(" ")} is not in the registry`,
          );
      }
    }
  }
  return { ok: errors.length === 0, errors, checked };
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const result = checkDocs({ docsDir: process.argv[2] });
  if (!result.ok) {
    for (const e of result.errors) console.error(e);
    process.exit(1);
  }
  console.log(`check-docs-commands: ok (${result.checked} commands)`);
}
