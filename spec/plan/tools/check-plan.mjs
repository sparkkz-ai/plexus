// Checks plan/items.md: ids, dependencies, parts, size by tier, deep outputs, spike blocks.
// Prints the item count and the longest dependency chains. Exits 1 on any failure.
// Usage: node check-plan.mjs [<plan folder>]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const planDir = process.argv[2] ?? dirname(dirname(fileURLToPath(import.meta.url)));
const text = readFileSync(join(planDir, 'items.md'), 'utf8').replace(/\r\n?/g, '\n');

const PREFIXES = ['DS', 'RG', 'SV', 'PS', 'SE', 'OB', 'RC', 'HC', 'HO', 'IG', 'IJ', 'IS', 'SC', 'OP', 'LY', 'CT', 'DB', 'TR', 'PK', 'E2', 'OS', 'SK', 'SP'];
const ID = /^([A-Z][A-Z0-9])-(\d+)([a-z]?)$/;
const DEEP_OUTPUTS = ['src/core/auth/', 'src/core/secrets/', 'src/core/outbox/', 'src/core/policy/', 'src/core/proposals/', 'src/dashboard/approval/'];
const SIZES = { cheap: ['S'], default: ['S', 'M'], deep: ['S', 'M', 'L'] };

const errors = [];
const items = new Map();

const cells = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim());
const ids = cell => cell === '—' || cell === '' ? [] : cell.split(',').map(s => s.replace(/`/g, '').trim()).filter(Boolean);

let header = null;
for (const line of text.split('\n')) {
  if (!line.startsWith('|')) { header = null; continue; }
  const row = cells(line);
  if (row[0] === 'Id') { header = row; continue; }
  if (!header || /^-+$/.test(row[0])) continue;
  const get = name => row[header.indexOf(name)] ?? '';
  const id = row[0];
  if (!ID.test(id)) { errors.push(`bad id: ${id}`); continue; }
  if (items.has(id)) errors.push(`duplicate id: ${id}`);
  items.set(id, {
    id,
    deps: ids(get('Deps')),
    blocks: ids(get('Blocks')),
    outputs: get('Outputs'),
    size: get('Size'),
    tier: get('Tier'),
  });
}

// A dependency on X means every part of X when X is split into Xa, Xb, ...
const parts = new Map();
for (const id of items.keys()) {
  const [, p, n, s] = id.match(ID);
  if (s) {
    const parent = `${p}-${n}`;
    if (!parts.has(parent)) parts.set(parent, []);
    parts.get(parent).push(id);
  }
}
const resolve = dep => items.has(dep) ? [dep] : parts.get(dep) ?? null;

for (const [parent, list] of parts) {
  if (items.has(parent)) errors.push(`${parent} has parts and a row of its own`);
  list.sort();
  list.forEach((id, i) => {
    const expected = String.fromCharCode(97 + i);
    if (!id.endsWith(expected)) errors.push(`${parent}: parts are not lettered a, b, c in order (${list.join(', ')})`);
    if (i > 0 && !items.get(id).deps.includes(list[i - 1])) errors.push(`${id} does not depend on ${list[i - 1]}`);
  });
}

const edges = new Map();
for (const item of items.values()) {
  const [, prefix] = item.id.match(ID);
  if (!PREFIXES.includes(prefix)) errors.push(`${item.id}: prefix ${prefix} not in PD9`);
  const out = [];
  for (const dep of item.deps) {
    const r = resolve(dep);
    if (!r) errors.push(`${item.id}: unknown dependency ${dep}`);
    else out.push(...r);
  }
  edges.set(item.id, out);
  if (!SIZES[item.tier]) errors.push(`${item.id}: unknown tier ${item.tier}`);
  else if (!SIZES[item.tier].includes(item.size)) errors.push(`${item.id}: size ${item.size} not allowed at tier ${item.tier}`);
  if (item.tier !== 'deep' && DEEP_OUTPUTS.some(p => item.outputs.includes(p))) errors.push(`${item.id}: outputs need tier deep`);
}

// Cycles and longest chains, counted in items.
const depth = new Map();
const visiting = new Set();
const chain = id => {
  if (depth.has(id)) return depth.get(id);
  if (visiting.has(id)) { errors.push(`cycle through ${id}`); return { n: 0, path: [] }; }
  visiting.add(id);
  let best = { n: 0, path: [] };
  for (const d of edges.get(id) ?? []) {
    const c = chain(d);
    if (c.n > best.n) best = c;
  }
  visiting.delete(id);
  const result = { n: best.n + 1, path: [...best.path, id] };
  depth.set(id, result);
  return result;
};
for (const id of items.keys()) chain(id);

const reaches = (from, to, seen = new Set()) => {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return (edges.get(from) ?? []).some(d => reaches(d, to, seen));
};
for (const item of items.values()) {
  for (const b of item.blocks) {
    const r = resolve(b);
    if (!r) { errors.push(`${item.id}: blocks unknown item ${b}`); continue; }
    if (!r.some(x => reaches(x, item.id))) errors.push(`${item.id} blocks ${b}, but ${b} does not depend on it`);
  }
}

const longest = filter => [...depth.values()].filter(filter).sort((a, b) => b.n - a.n)[0];
const all = longest(() => true);
const noTray = longest(c => c.path.every(id => !id.startsWith('TR-')));

for (const e of errors) console.log(`FAIL ${e}`);
console.log(`items: ${items.size}; split items: ${parts.size}`);
console.log(`longest chain: ${all.n} items, ending at ${all.path.at(-1)}: ${all.path.join(' > ')}`);
console.log(`longest chain without the tray: ${noTray.n} items, ending at ${noTray.path.at(-1)}`);
console.log(errors.length ? `${errors.length} problem(s)` : 'plan checks passed');
process.exit(errors.length ? 1 : 0);
