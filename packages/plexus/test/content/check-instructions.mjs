// Checks the instruction text unit: front matter, skill names, fragment roles,
// protected sections, command and CLI names against the registry, template
// sections, and the word budget. No dependencies.
// Usage: node check-instructions.mjs <folder holding core/ and plugins/>
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const { basename, dirname, relative } = path;
// Forward slashes on every platform: the checks below match on path text.
const join = (...parts) => path.join(...parts).replaceAll("\\", "/");

const unit = join(process.argv[2]);
const registry = JSON.parse(
  readFileSync(
    new URL("../../src/core/registry/registry.json", import.meta.url),
    "utf8",
  ),
);
const ROLES = [
  "orchestrator",
  "job_orchestrator",
  "worker",
  "reviewer",
  "poll",
];
const BUDGET = 12000;
const ROLE_BUDGET = 2000;
const errors = [];
const err = (f, m) => errors.push(`${relative(unit, f)}: ${m}`);

function walk(d, out = []) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".md")) out.push(p);
  }
  return out;
}
function parse(text) {
  const t = text.replace(/\r\n?/g, "\n");
  let fm = null,
    body = t;
  if (t.startsWith("---\n")) {
    const end = t.indexOf("\n---\n", 4);
    fm = t.slice(4, end);
    body = t.slice(end + 5);
  }
  const sections = [];
  let fence = null;
  for (const line of body.split("\n")) {
    const f = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    const h = !fence && line.match(/^## +(\S.*?)\s*$/);
    if (h) sections.push(h[1]);
  }
  return { fm, body, sections };
}
const fmValue = (fm, key) =>
  (fm?.match(new RegExp(`^${key}: *(.*)$`, "m")) || [])[1];
const fmList = (v) =>
  (v ?? "")
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const words = (s) => (s.match(/\S+/g) || []).length;

const shipped = [join(unit, "core"), join(unit, "plugins")].flatMap((d) =>
  walk(d),
);
const docs = Object.fromEntries(
  shipped.map((f) => [f, parse(readFileSync(f, "utf8"))]),
);

// Skills: name equals folder, description present.
for (const f of shipped.filter((f) => f.endsWith("SKILL.md"))) {
  const { fm } = docs[f];
  if (fmValue(fm, "name") !== basename(dirname(f)))
    err(f, "front matter name must equal the folder name");
  if (!(fmValue(fm, "description") || "").length) err(f, "description missing");
}
// Fragments: roles valid.
const fragments = shipped.filter((f) => f.includes(`${"/"}fragments${"/"}`));
for (const f of fragments) {
  const roles = fmList(fmValue(docs[f].fm, "roles"));
  if (!roles.length) err(f, "fragment needs roles");
  for (const r of roles) if (!ROLES.includes(r)) err(f, `unknown role ${r}`);
}
// Protected sections (layers.md 3, rules L4).
const PROTECTED = [
  ["core/fragments/rules.md", "Rules"],
  ["core/skills/send/SKILL.md", "Approval"],
];
for (const [p, h] of PROTECTED) {
  if (!docs[join(unit, p)]?.sections.includes(h))
    err(join(unit, p), `protected section ${h} missing`);
}
for (const f of fragments) {
  if (f === join(unit, "core/fragments/rules.md")) continue;
  for (const [, h] of PROTECTED)
    if (docs[f].sections.includes(h))
      err(f, `fragment uses protected heading ${h}`);
}
// Command names and CLI forms.
// Plugin methods (plugin spec) and manifest keys are not registry commands.
const names = new Set([
  ...registry.commands.map((c) => c.name),
  "actions.send",
  "requires.plexus",
]);
const cli = new Set(registry.commands.map((c) => c.cli));
for (const f of shipped) {
  const text = readFileSync(f, "utf8");
  for (const m of text.matchAll(/`([a-z][a-zA-Z]*\.[a-z][a-zA-Z]*)[ `]/g)) {
    if (/\.(md|yaml|json|css|js|token)$/.test(m[1]) || m[1].startsWith("e."))
      continue;
    if (!names.has(m[1])) err(f, `unknown command ${m[1]}`);
  }
  for (const m of text.matchAll(/`plexus ([a-z][a-z-]*(?: [a-z][a-z-]*)?)/g)) {
    const w = m[1].split(" ");
    if (!cli.has(m[1]) && !cli.has(w[0]))
      err(f, `unknown CLI form plexus ${m[1]}`);
  }
}
// Flags in a code span that starts with a command name must be its args.
const byName = Object.fromEntries(registry.commands.map((c) => [c.name, c]));
const kebab = (s) => s.replace(/_/g, "-");
const GLOBAL = ["json", "quiet", "data", "all", "help", "version"];
for (const f of shipped) {
  for (const m of readFileSync(f, "utf8").matchAll(
    /`([a-z][a-zA-Z]*\.[a-z][a-zA-Z]*) ([^`]*)`/g,
  )) {
    const c = byName[m[1]];
    if (!c) continue;
    const args = Object.keys(c.args?.properties ?? {});
    const ok = new Set([
      ...args.map(kebab),
      ...(c.text_args ?? []).map((a) => kebab(a) + "-file"),
      ...GLOBAL,
    ]);
    for (const fl of m[2].matchAll(/--([a-z][a-z0-9-]*)/g)) {
      if (!ok.has(fl[1])) err(f, `${m[1]} has no flag --${fl[1]}`);
    }
  }
}
// Templates.
const report = docs[join(unit, "core/templates/report.md")].sections;
const want = [
  "Result",
  "What was done",
  "Evidence",
  "Open questions",
  "Proposed outward actions",
  "Context",
];
// An optional trailing 'For the card' section is for interactive runs.
const reportBase =
  report.at(-1) === "For the card" ? report.slice(0, -1) : report;
if (reportBase.join("|") !== want.join("|"))
  err(
    join(unit, "core/templates/report.md"),
    "report sections must be " + want.join(", "),
  );
if (!docs[join(unit, "core/templates/brief.md")].sections.includes("Goal"))
  err(join(unit, "core/templates/brief.md"), "brief needs Goal");
const charter = docs[join(unit, "core/templates/charter.md")].sections;
if (charter.join("|") !== "Instructions|Current state")
  err(
    join(unit, "core/templates/charter.md"),
    "charter sections must be Instructions, Current state",
  );

// Word budget: whole shipped text, and the text each role reads at start.
const total = shipped.reduce((n, f) => n + words(docs[f].body), 0);
if (total > BUDGET)
  errors.push(`shipped text is ${total} words; budget ${BUDGET}`);
const forRole = (role, host) =>
  fragments
    .filter(
      (f) =>
        (f.includes("/core/") ||
          f.includes(`/plugins/host-${host}/`) ||
          f.includes("/plugins/runtime-")) &&
        fmList(fmValue(docs[f].fm, "roles")).includes(role),
    )
    .reduce(
      (n, f) => n + words(docs[f].body),
      words(docs[join(unit, "core/roles", role + ".md")].body),
    );
console.log(`shipped words: ${total} of ${BUDGET}`);
for (const host of ["orca", "claude-code"]) {
  const counts = ROLES.map((r) => [r, forRole(r, host)]);
  console.log(
    `start text on ${host}: ` + counts.map(([r, n]) => `${r} ${n}`).join(", "),
  );
  for (const [r, n] of counts) {
    if (n > ROLE_BUDGET)
      errors.push(
        `start text of ${r} on ${host} is ${n} words; budget ${ROLE_BUDGET}`,
      );
  }
}
if (errors.length) {
  console.log(errors.join("\n"));
  process.exit(1);
}
console.log("instructions: ok");
