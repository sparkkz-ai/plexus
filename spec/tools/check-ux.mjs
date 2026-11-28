// Checks the UX spec: schema examples, CardModel parity with the API, command names, section 14 list.
// Usage: node check-ux.mjs <spec dir>
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const Ajv2020 = require('ajv/dist/2020');
const addFormats = require('ajv-formats');
const ux = path.join(process.argv[2], 'ux');
const api = path.join(process.argv[2], 'api');
const data = path.join(process.argv[2], 'data');
let fail = 0;
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
for (const f of ['card-model', 'board-config']) {
  const s = JSON.parse(fs.readFileSync(`${ux}/schemas/${f}.schema.json`, 'utf8'));
  const v = ajv.compile(s);
  for (const [i, ex] of (s.examples || []).entries()) {
    if (!v(ex)) { fail++; console.log('FAIL', f, i, JSON.stringify(v.errors)); } else console.log('ok', f, 'example', i);
  }
}
// board example against the data settings schema
const ajv2 = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv2);
ajv2.addSchema(JSON.parse(fs.readFileSync(`${data}/schemas/common.schema.json`, 'utf8')));
const ds = JSON.parse(fs.readFileSync(`${data}/schemas/settings.schema.json`, 'utf8'));
const bc = JSON.parse(fs.readFileSync(`${ux}/schemas/board-config.schema.json`, 'utf8'));
const vd = ajv2.compile(ds);
for (const ex of bc.examples) if (!vd({ board: ex })) { fail++; console.log('FAIL data settings', JSON.stringify(vd.errors)); } else console.log('ok board example valid under data settings schema');
// card model example from the API registry example
const reg = JSON.parse(fs.readFileSync(`${api}/registry.json`, 'utf8'));
const cm = JSON.parse(fs.readFileSync(`${ux}/schemas/card-model.schema.json`, 'utf8'));
const vc = ajv.getSchema(cm.$id);
const bs = reg.commands.find(c => c.name === 'board.show');
const card = bs.example.output.columns[0].cards[0];
if (!vc(card)) { fail++; console.log('FAIL api board.show example card', JSON.stringify(vc.errors)); } else console.log('ok API board.show example card validates');
// property parity with API CardModel
const apiProps = Object.keys(reg.$defs.CardModel.properties).sort().join();
const uxProps = Object.keys(cm.properties).sort().join();
if (apiProps !== uxProps) { fail++; console.log('FAIL CardModel props differ', apiProps, uxProps); } else console.log('ok CardModel properties equal the API');
// command names
const names = new Set(reg.commands.map(c => c.name));
const files = fs.readdirSync(ux).filter(f => f.endsWith('.md'));
const bad = new Map();
for (const f of files) {
  const t = fs.readFileSync(`${ux}/${f}`, 'utf8');
  for (const m of t.matchAll(/`([a-z][A-Za-z]*\.[a-z][A-Za-z]*)(?=[ `{}])/g)) {
    const n = m[1];
    if (names.has(n)) continue;
    const k = `${f}: ${n}`;
    bad.set(k, (bad.get(k) || 0) + 1);
  }
}
console.log('--- dotted names not in the registry (review by eye; events, files and keys are expected) ---');
for (const [k, c] of bad) console.log(k, c);
// registry commands the UX lists vs registry
const readme = fs.readFileSync(`${ux}/README.md`, 'utf8');
const sec = readme.slice(readme.indexOf('## 14. Commands used'), readme.indexOf('Names that this specification defines'));
const used = new Set([...sec.matchAll(/`([a-z][A-Za-z]*\.[a-zA-Z]+)`/g)].map(m => m[1]));
for (const u of used) if (!names.has(u)) { fail++; console.log('FAIL not a registry command in section 14:', u); }
console.log('section 14 commands:', used.size);
// every registry-looking command used in text must be in section 14
const all = new Set();
for (const f of files) {
  const t = fs.readFileSync(`${ux}/${f}`, 'utf8');
  for (const m of t.matchAll(/`([a-z][A-Za-z]*\.[a-zA-Z]+)(?=[ `{}])/g)) if (names.has(m[1])) all.add(m[1]);
}
for (const a of all) if (!used.has(a)) console.log('used in text but absent from section 14:', a);
console.log(fail ? `FAILED: ${fail}` : 'ALL CHECKS PASSED');
process.exit(fail ? 1 : 0);
