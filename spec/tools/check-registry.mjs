// Checks registry.json command entries against schemas/registry.schema.json (fields, required, enums).
// Usage: node check-schema.mjs <spec/api dir>
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.argv[2];
const reg = JSON.parse(readFileSync(join(dir, 'registry.json'), 'utf8'));
const sch = JSON.parse(readFileSync(join(dir, 'schemas/registry.schema.json'), 'utf8'));
const cs = sch.$defs.command;
const bad = [];
for (const k of sch.required) if (!(k in reg)) bad.push(`top: missing ${k}`);
for (const c of reg.commands) {
  for (const k of Object.keys(c)) if (!cs.properties[k]) bad.push(`${c.name}: unknown field ${k}`);
  for (const k of cs.required) if (!(k in c)) bad.push(`${c.name}: missing ${k}`);
  if (!new RegExp(cs.properties.name.pattern).test(c.name)) bad.push(`${c.name}: name pattern`);
  if (!cs.properties.effect.enum.includes(c.effect)) bad.push(`${c.name}: effect`);
  if (!cs.properties.idempotent.enum.includes(c.idempotent)) bad.push(`${c.name}: idempotent`);
  for (const t of c.transport) if (!cs.properties.transport.items.enum.includes(t)) bad.push(`${c.name}: transport ${t}`);
  for (const k of c.callers) if (!cs.properties.callers.items.enum.includes(k)) bad.push(`${c.name}: caller ${k}`);
  const want = reg.effects[c.effect];
  const exception = c.name === 'outbox.approveFromChat' || c.name === 'config.propose';
  if (!exception && JSON.stringify(c.callers) !== JSON.stringify(want)) bad.push(`${c.name}: callers ${c.callers} differ from effect ${c.effect}`);
  if (c.effect === 'client' && JSON.stringify(c.transport) !== '["cli"]') bad.push(`${c.name}: client must be cli only`);
  if (c.args.additionalProperties !== false) bad.push(`${c.name}: args additionalProperties`);
  for (const r of c.args.required ?? []) if (!c.args.properties[r]) bad.push(`${c.name}: required ${r} not a property`);
  if (c.paginated && !(c.args.properties.limit && c.args.properties.cursor && c.result.properties?.next_cursor)) bad.push(`${c.name}: paginated shape`);
  for (const t of c.text_args ?? []) if (!c.args.properties[t]) bad.push(`${c.name}: text_arg ${t}`);
}
const refs = JSON.stringify(reg).match(/#\/\$defs\/[A-Za-z0-9]+/g) ?? [];
for (const r of new Set(refs)) if (!reg.$defs[r.split('/').pop()]) bad.push(`dangling ${r}`);
const used = new Set(refs.map(r => r.split('/').pop()));
for (const d of Object.keys(reg.$defs)) if (!used.has(d)) bad.push(`unused $def ${d}`);
console.log(bad.length ? bad.join('\n') : `ok: ${reg.commands.length} entries match the registry schema`);
process.exit(bad.length ? 1 : 0);
