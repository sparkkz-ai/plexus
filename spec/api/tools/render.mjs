// Checks registry.json and renders commands/<group>.md from it.
// Usage: node tools/render.mjs            (from spec/api)
// Exit 1 if a check fails. The rendered files must not be edited by hand.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const reg = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8'));
const problems = [];

// Minimal JSON Schema subset used by the registry.
function validate(s, v, path) {
  if (s.$ref) return validate(reg.$defs[s.$ref.split('/').pop()], v, path);
  const errs = [];
  if (s.allOf) for (const x of s.allOf) errs.push(...validate(x, v, path));
  if (s.anyOf && !s.anyOf.some(x => validate(x, v, path).length === 0)) errs.push(`${path}: matches no anyOf branch`);
  if (s.enum && !s.enum.includes(v)) errs.push(`${path}: ${JSON.stringify(v)} not in enum`);
  const t = s.type;
  const is = { string: typeof v === 'string', integer: Number.isInteger(v), number: typeof v === 'number', boolean: typeof v === 'boolean', array: Array.isArray(v), object: v !== null && typeof v === 'object' && !Array.isArray(v), null: v === null };
  if (t && !is[t]) return [...errs, `${path}: expected ${t}`];
  if (t === 'string') {
    if (s.pattern && !new RegExp(s.pattern).test(v)) errs.push(`${path}: ${JSON.stringify(v)} fails pattern`);
    if (s.minLength && v.length < s.minLength) errs.push(`${path}: too short`);
    if (s.maxLength && v.length > s.maxLength) errs.push(`${path}: too long`);
  }
  if ((t === 'integer' || t === 'number') && ((s.minimum !== undefined && v < s.minimum) || (s.maximum !== undefined && v > s.maximum))) errs.push(`${path}: out of range`);
  if (t === 'array') {
    if (s.minItems && v.length < s.minItems) errs.push(`${path}: too few items`);
    if (s.items) v.forEach((x, i) => errs.push(...validate(s.items, x, `${path}[${i}]`)));
  }
  if (t === 'object') {
    for (const r of s.required ?? []) if (!(r in v)) errs.push(`${path}: missing ${r}`);
    for (const [k, x] of Object.entries(v)) {
      if (s.properties?.[k]) errs.push(...validate(s.properties[k], x, `${path}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${path}: unknown property ${k}`);
      else if (typeof s.additionalProperties === 'object') errs.push(...validate(s.additionalProperties, x, `${path}.${k}`));
    }
  }
  return errs;
}

const names = new Set(), tools = new Set(), routes = new Set();
const CODES = Object.keys(reg.errors);
for (const c of reg.commands) {
  if (names.has(c.name)) problems.push(`duplicate name ${c.name}`);
  names.add(c.name);
  if (!/^[a-z][a-zA-Z]*\.[a-z][a-zA-Z]*$/.test(c.name) && c.effect !== 'client') problems.push(`bad name ${c.name}`);
  if (!reg.groups.includes(c.group)) problems.push(`${c.name}: unknown group ${c.group}`);
  if (!(c.effect in reg.effects)) problems.push(`${c.name}: unknown effect ${c.effect}`);
  for (const e of c.errors) if (!CODES.includes(e.code)) problems.push(`${c.name}: unknown error code ${e.code}`);
  for (const p of c.positional) if (!c.args.properties[p]) problems.push(`${c.name}: positional ${p} is not an arg`);
  if (c.transport.includes('mcp')) { const t = 'plexus_' + c.name.replace(/\./g, '_'); if (tools.has(t) || t.length > 64) problems.push(`${c.name}: bad tool name`); tools.add(t); }
  if (c.transport.includes('http')) routes.add(c.name);
  if (c.example && typeof c.example.input === 'object') for (const e of validate(c.args, c.example.input, `${c.name}.example.input`)) problems.push(e);
  if (c.example && c.example.output && typeof c.example.output === 'object' && !JSON.stringify(c.example.output).includes('"(')) for (const e of validate(c.result, c.example.output, `${c.name}.example.output`)) problems.push(e);
}
const cliPaths = reg.commands.map(c => c.cli);
for (const p of cliPaths) if (cliPaths.filter(x => x === p).length > 1) problems.push(`duplicate CLI path ${p}`);

// Render.
const short = s => {
  if (!s) return '';
  if (s.$ref) return s.$ref.split('/').pop();
  if (s.enum) return s.enum.join(' \\| ');
  if (s.anyOf) return s.anyOf.map(short).join(' or ');
  if (s.type === 'array') return short(s.items) + '[]';
  if (s.type === 'object' && s.properties && Object.keys(s.properties).length) return '{' + Object.keys(s.properties).join(', ') + '}';
  return s.type ?? 'any';
};
const argList = c => Object.entries(c.args.properties).map(([k, s]) => `\`${k}\`${c.args.required.includes(k) ? '' : '?'}: ${short(s)}`).join('<br>') || '—';
const resList = c => c.effect === 'client' ? '—' : (c.result.$ref ? short(c.result) : c.paginated ? `page of ${short(c.result.properties.items.items)}` : short(c.result));
const cliForm = c => c.transport.includes('cli') ? `\`plexus ${c.cli}${c.positional.map(p => ` <${p}>`).join('')}\`` : '—';
const esc = s => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');
for (const g of reg.groups) {
  const cs = reg.commands.filter(c => c.group === g);
  let md = `# Commands: ${g}\n\nGenerated from \`registry.json\` by \`tools/render.mjs\`. Do not edit. Schemas, examples and common errors are in \`registry.json\` and \`README.md\`.\n\n`;
  md += '| Command | CLI | Effect, callers | Idempotent | Arguments | Result |\n|---|---|---|---|---|---|\n';
  for (const c of cs) md += `| \`${c.name}\` | ${cliForm(c)} | ${c.effect}: ${c.callers.join(', ') || 'local shell'} | ${c.idempotent} | ${argList(c)} | ${esc(resList(c))} |\n`;
  md += '\n';
  for (const c of cs) {
    md += `## ${c.name}\n\n${c.summary}\n\n`;
    if (c.notes) md += `${c.notes}\n\n`;
    if (c.errors.length) md += 'Errors:\n\n' + c.errors.map(e => `- \`${e.code}\`: ${e.when}.`).join('\n') + '\n\n';
    md += 'Example:\n\n```json\n' + JSON.stringify(c.example, null, 1).replace(/\n\s*/g, ' ') + '\n```\n\n';
  }
  writeFileSync(join(root, 'commands', `${g}.md`), md);
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
console.log(`ok: ${reg.commands.length} commands, ${tools.size} MCP tools, ${routes.size} HTTP routes, ${reg.groups.length} groups rendered`);
