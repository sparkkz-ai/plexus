// Checks the data spec: every example against its schema and grammar, SQL load and CHECK constraints, rank.
// Usage: node check-data.mjs <spec dir>
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const require = createRequire(import.meta.url);
const Ajv2020 = require('ajv/dist/2020').default;
const YAML = require('yaml');

const root = join(process.argv[2], 'data');
const pluginSchemas = join(process.argv[2], 'plugin', 'schemas');
const ex = join(root, 'examples');
const cf = join(ex, 'config-folder');
const ajv = new Ajv2020({ allErrors: true, strict: false });
for (const f of readdirSync(join(root, 'schemas'))) ajv.addSchema(JSON.parse(readFileSync(join(root, 'schemas', f), 'utf8')), f);
for (const f of ['overlay.schema.json', 'extension-manifest.schema.json', 'runtime.schema.json']) {
  ajv.addSchema(JSON.parse(readFileSync(join(pluginSchemas, f), 'utf8')), 'plugin/' + f);
}
let fails = 0;
const ok = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!cond) fails++; };
const read = (p) => readFileSync(p, 'utf8');
const fmAt = (abs) => {
  const t = read(abs);
  if (!t.startsWith('---\n')) return [{}, t];
  const end = t.indexOf('\n---\n', 4);
  return [YAML.parse(t.slice(4, end + 1)), t.slice(end + 5)];
};
const fm = (p) => fmAt(join(ex, p));
const check = (schema, p, data) => {
  const v = ajv.getSchema(schema);
  if (!v) { ok(`${p} vs ${schema}`, false, 'schema not found'); return; }
  const r = v(data);
  ok(`${p} vs ${schema}`, r, r ? '' : JSON.stringify(v.errors));
};
const sections = (body) => {
  const out = []; let fence = null;
  for (const line of body.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) { if (!fence) fence = f[1]; else if (line.trim().startsWith(fence[0].repeat(fence.length))) fence = null; continue; }
    if (!fence) { const m = /^## +(\S.*?)\s*$/.exec(line); if (m) out.push({ name: m[1], body: [] }); else if (out.length) out.at(-1).body.push(line); }
  }
  return out.map(s => ({ name: s.name, body: s.body.join('\n').trim() }));
};
const walk = (d) => readdirSync(d).flatMap(n => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });

// Schemas this spec owns: the duplicates are gone
const own = readdirSync(join(root, 'schemas')).sort();
ok('no duplicate manifest/overlay schemas in data', !own.includes('extension-manifest.schema.json') && !own.includes('overlay.schema.json'), own.join(','));

// Data folder examples
check('job.schema.json', 'job.md', fm('jobs/node22/job.md')[0]);
check('charter.schema.json', 'charter.md', fm('jobs/node22/charter.md')[0]);
check('brief.schema.json', 'brief.md', fm('jobs/node22/runs/3/brief.md')[0]);
const [rfm, rbody] = fm('jobs/node22/runs/3/report.md');
check('report.schema.json', 'report.md', rfm);
check('run.schema.json', 'run.json', JSON.parse(read(join(ex, 'jobs/node22/runs/3/run.json'))));
const [afm, abody] = fm('actions/2027-03/01JQ9C4RXT5N7Q2M8W0B3D6F9H.md');
check('action-snapshot.schema.json', 'snapshot', afm);
check('server-files.schema.json#/$defs/serverJson', 'server.json', JSON.parse(read(join(ex, 'plexus-dir/server.json'))));
check('server-files.schema.json#/$defs/serverLock', 'server.lock', JSON.parse(read(join(ex, 'plexus-dir/server.lock'))));

// Config folder examples
check('plexus-yaml.schema.json', 'plexus.yaml', YAML.parse(read(join(cf, 'plexus.yaml'))));
check('settings.schema.json', 'settings.yaml', YAML.parse(read(join(cf, 'config/settings.yaml'))));
check('settings.schema.json', 'local.yaml', YAML.parse(read(join(cf, 'config/local.yaml'))));
check('server-files.schema.json#/$defs/locationJson', 'location.json', JSON.parse(read(join(cf, 'location.json'))));
check('plugin/overlay.schema.json', 'overlay (plugin schema)', fmAt(join(cf, 'custom/overlays/skills/send.md'))[0]);
for (const f of readdirSync(join(cf, 'custom/fragments'))) check('fragment.schema.json', `fragment ${f}`, fmAt(join(cf, 'custom/fragments', f))[0]);
check('job-type.schema.json', 'review.yaml', YAML.parse(read(join(cf, 'custom/job-types/review.yaml'))));
check('plugin/extension-manifest.schema.json', 'design manifest (plugin schema)', YAML.parse(`id: example-team-pack
version: 1.2.0
requires: {plexus: ">=1.0 <2"}
plugins: []
skills: [skills/release-notes]
fragments:
  - {file: fragments/review-rules.md, roles: [orchestrator, worker]}
job_types: [job-types/review.yaml]
dashboard:
  - {type: cardRenderer, kind: review, module: ui/review-card.js}
  - {type: action, kind: review, label: "Re-review", command: run.create}
config_schema: config.schema.json
secrets: []`));

// New keys and negatives
const S = ajv.getSchema('settings.schema.json');
ok('settings: new timer keys accepted', S({ sessions: { start_timeout: '10m', lost_after: '24h' }, delivery: { overdue_after: '15m' } }));
ok('settings: removed delivery.retry_max rejected', !S({ delivery: { retry_max: '15m' } }));
const P = ajv.getSchema('plexus-yaml.schema.json');
const py = YAML.parse(read(join(cf, 'plexus.yaml')));
ok('plexus.yaml: proposals.custom auto accepted', P({ ...py, proposals: { custom: 'auto' } }));
ok('plexus.yaml: proposals.protected rejected', !P({ ...py, proposals: { protected: 'auto' } }));
const A = ajv.getSchema('action-snapshot.schema.json');
ok('snapshot: submitted without awaiting rejected', !A({ ...afm, state: 'submitted', approval: null, result: null, sent: undefined }));
ok('snapshot: submitted with awaiting accepted', A((({ sent, ...r }) => ({ ...r, state: 'submitted', awaiting: 'user', approval: null, result: null }))(afm)));
ok('snapshot: sent with awaiting rejected', !A({ ...afm, awaiting: 'user' }));
const C = (d) => ajv.getSchema('common.schema.json#/$defs/' + d);
ok('mailbox: role:job_orchestrator:node22 accepted', C('mailbox')('role:job_orchestrator:node22'));
ok('mailbox: bare orchestrator rejected', !C('mailbox')('orchestrator'));
ok('server.json without api rejected', !ajv.getSchema('server-files.schema.json#/$defs/serverJson')({ pid: 1, port: 7420, version: '1', format_version: 1, started: '2027-03-03T08:01:12+00:00' }));

// Job card checks
const job = fm('jobs/node22/job.md')[0];
const J = ajv.getSchema('job.schema.json');
ok('waiting without waiting_on rejected', !J({ ...job, waiting_on: undefined }));
ok('done without outcome rejected', !J({ ...job, status: 'done', waiting_on: undefined, closed: job.created }));
ok('two primary refs rejected', !J({ ...job, refs: [job.refs[0], { ...job.refs[1], role: 'primary' }] }));
ok('done with outcome accepted', J({ ...(({ waiting_on, ...r }) => r)(job), status: 'done', outcome: 'completed', closed: job.created }));
const js = sections(fm('jobs/node22/job.md')[1]).map(s => s.name);
ok('job sections canonical', JSON.stringify(js) === JSON.stringify(['Card', 'Summary', 'Where I am', 'Next steps', 'Decisions', 'Sessions', 'Log']), JSON.stringify(js));
const rs = sections(rbody);
ok('report sections', JSON.stringify(rs.map(s => s.name)) === JSON.stringify(['Result', 'What was done', 'Evidence', 'Open questions', 'Proposed outward actions', 'Context']));
ok('report result word', rs[0].body.split(/\s/)[0].replace(/[:.]$/, '').toLowerCase() === rfm.result);
const log = sections(fm('jobs/node22/job.md')[1]).find(s => s.name === 'Log').body.split('\n');
ok('log entries <= 10, pattern, chronological', log.length <= 10 && log.every(l => /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} \S/.test(l)) && log.every((l, i) => i === 0 || log[i - 1].slice(2, 18) <= l.slice(2, 18)));
const jl = read(join(ex, 'journal/2027-03-03.md')).split('\n').filter(l => l.startsWith('- '));
ok('journal entries pattern, chronological', jl.every(l => /^- \d{2}:\d{2} [a-z0-9-]+: \S/.test(l)) && jl.every((l, i) => i === 0 || jl[i - 1].slice(2, 7) <= l.slice(2, 7)));

// Short ids: last 8 characters of the full ULIDs used
const ulids = { '01JQ7Y0B4KMP2S8V6W3QZ1A9GF': '3QZ1A9GF', '01JQ8M2Z7VK3R9TX5B2N4H6CDE': '2N4H6CDE', '01JQ9C4RXT5N7Q2M8W0B3D6F9H': '0B3D6F9H' };
ok('short ids are last 8', Object.entries(ulids).every(([u, s]) => u.slice(-8) === s));
const textFiles = walk(ex).filter(p => !p.endsWith('.mjs'));
const prefixHits = textFiles.flatMap(p => (read(p).match(/\b[0-9A-HJKMNP-TV-Z]{10}\b/g) || []).map(m => `${relative(ex, p)}:${m}`));
ok('no 10-character ULID prefixes left in examples', prefixHits.length === 0, prefixHits.join(' '));
const shortHits = textFiles.flatMap(p => (read(p).match(/\b(session|action|inbox) [0-9A-HJKMNP-TV-Z]{8}\b|\b(job_orchestrator|worker) [0-9A-HJKMNP-TV-Z]{8}\b/g) || []));
ok('short ids in rendered lines are 8 characters', shortHits.length >= 6, String(shortHits.length));

// Proposal folder example: allowed paths, valid content, differs from nothing yet
const propRoot = join(ex, 'jobs/node22/runs/3/work/proposals/ci-triage');
const allowed = /^(plexus\.yaml|config\/settings\.yaml|config\/profile\.md|custom\/(skills|fragments|overlays|job-types|ui)\/.+)$/;
const pfiles = walk(propRoot).map(p => relative(propRoot, p).replaceAll('\\', '/'));
ok('proposal files at allowed paths', pfiles.length > 0 && pfiles.every(p => allowed.test(p)), pfiles.join(','));
ok('proposal tier is custom (no plexus.yaml, no custom/ui)', pfiles.every(p => p !== 'plexus.yaml' && !p.startsWith('custom/ui/')));
for (const p of pfiles.filter(p => p.startsWith('custom/fragments/'))) check('fragment.schema.json', `proposed ${p}`, fmAt(join(propRoot, p))[0]);
ok('applied proposal content equals config folder file', pfiles.every(p => read(join(propRoot, p)) === read(join(cf, p))));
ok('workspace files are text <= 256 KiB', walk(join(ex, 'jobs/node22')).filter(p => /[\\/](notes|work)[\\/]/.test(p)).every(p => { const b = readFileSync(p); return b.length <= 262144 && !b.includes(0); }));

// gitignore files
const gi = read(join(ex, 'gitignore.txt')), cgi = read(join(ex, 'config-gitignore.txt'));
ok('data .gitignore ignores .plexus and attachments, not work/notes', gi.includes('/.plexus/') && gi.includes('/jobs/*/runs/*/attachments/') && !/work|notes|local\.yaml/.test(gi));
ok('config .gitignore ignores local.yaml and location.json', cgi.includes('/config/local.yaml') && cgi.includes('/location.json'));

// Content hash
const jcs = v => Array.isArray(v) ? '[' + v.map(jcs).join(',') + ']' : (v && typeof v === 'object') ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + jcs(v[k])).join(',') + '}' : JSON.stringify(v);
const content = JSON.parse(abody.replace(/^```json\n/, '').replace(/\n```\n?$/, ''));
const h = createHash('sha256').update(jcs({ integration: afm.integration, action: afm.action, target: afm.target, content })).digest('hex');
ok('snapshot content_sha256', h === afm.content_sha256 && afm.approval.content_sha256 === h);

// SQL: load and constraint tests
const db = new DatabaseSync(':memory:');
let loaded = true;
try { db.exec(read(join(root, 'sql/schema.sql'))); } catch (e) { loaded = false; console.log(e.message); }
ok('schema.sql loads', loaded);
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r => r.name);
ok('tables', JSON.stringify(tables) === JSON.stringify(['acks', 'actions', 'actions_log', 'browser_sessions', 'cursors', 'deliveries', 'events', 'intake_events', 'intake_items', 'messages', 'meta', 'plugin_state', 'proposals', 'ref_cache', 'reminders', 'role_leases', 'schedules', 'sessions', 'watch_cache', 'worktrees']), tables.join(','));
const cols = (t) => db.prepare(`SELECT name FROM pragma_table_info('${t}')`).all().map(r => r.name);
ok('messages has no delivery or resolution column; has session', !cols('messages').includes('delivery') && !cols('messages').includes('resolution') && cols('messages').includes('session'));
ok('sessions has token_sha256 and done_at, no reviewer_token_sha256', cols('sessions').includes('token_sha256') && cols('sessions').includes('done_at') && !cols('sessions').includes('reviewer_token_sha256'));
ok('actions has awaiting', cols('actions').includes('awaiting'));
ok('user_version 3', db.prepare('PRAGMA user_version').get().user_version === 3);
const id = (n) => ('01JQ' + String(n).padStart(22, '0')).replace(/[ILOU]/g, '0');
const tries = (sql, args = []) => { try { db.prepare(sql).run(...args); return true; } catch { return false; } };
const msg = "INSERT INTO messages (id, mailbox, kind, from_actor, reply_to, created_at, resolved_at) VALUES (?,?,?,?,?,?,?)";
ok('message to role:orchestrator accepted', tries(msg, [id(1), 'role:orchestrator', 'chat', 'user', null, 1, null]));
ok('message to role:job_orchestrator:node22 accepted', tries(msg, [id(2), 'role:job_orchestrator:node22', 'notice', 'server', null, 1, null]));
ok('message to bare orchestrator rejected', !tries(msg, [id(3), 'orchestrator', 'chat', 'user', null, 1, null]));
ok('message kind feedback rejected', !tries(msg, [id(4), 'user', 'feedback', 'server', null, 1, null]));
ok('answer without reply_to rejected', !tries(msg, [id(5), 'user', 'answer', 'server', null, 1, null]));
ok('resolved_at on a non-request rejected', !tries(msg, [id(6), 'user', 'notice', 'server', null, 1, 5]));
const tok = 'a'.repeat(64);
const ses = "INSERT INTO sessions (id, role, job, run, name, host, runtime, credential, token_sha256, reviewer, action_id, state, created_at, report_to) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'user')";
ok('session with report_to orchestrator (no role: prefix) rejected', !tries("INSERT INTO sessions (id, role, name, host, runtime, credential, token_sha256, state, created_at, report_to) VALUES ('" + id(14) + "','poll','p','orca','claude-code','agent','" + 'e'.repeat(64) + "','live',1,'orchestrator')"));
ok('worker session with token accepted', tries(ses, [id(10), 'worker', 'node22', '3', 'w', 'orca', 'claude-code', 'agent', tok, null, null, 'live', 1]));
ok('session without token rejected', !tries(ses, [id(11), 'worker', 'node22', '3', 'w', 'orca', 'claude-code', 'agent', null, null, null, 'live', 1]));
ok('duplicate token rejected', !tries(ses, [id(12), 'poll', null, null, 'p', 'orca', 'claude-code', 'agent', tok, null, null, 'live', 1]));
ok('reviewer session accepted', tries(ses, [id(13), 'reviewer', null, null, 'r', 'orca', 'claude-code', 'reviewer', 'b'.repeat(64), 'code-reviewer', id(20), 'live', 1]));
const act = "INSERT INTO actions (id, integration, action, target, content, summary, state, policy, awaiting, content_sha256, drafted_by, created_at, updated_at, submitted_at, snapshot_path) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
ok('submitted action with awaiting accepted', tries(act, [id(20), 'github', 'pr.create', '{}', '{}', 's', 'submitted', 'ask', 'user', 'c'.repeat(64), 'user', 1, 1, 1, 'actions/x.md']));
ok('submitted action without awaiting rejected', !tries(act, [id(21), 'github', 'pr.create', '{}', '{}', 's', 'submitted', 'ask', null, 'c'.repeat(64), 'user', 1, 1, 1, 'actions/x.md']));
ok('draft action with awaiting rejected', !tries(act, [id(22), 'github', 'pr.create', '{}', '{}', 's', 'draft', null, 'user', 'c'.repeat(64), 'user', 1, 1, null, 'actions/x.md']));
const files = JSON.stringify([{ path: 'custom/fragments/ci-triage.md', sha256: 'd'.repeat(64), base_sha256: null }]);
const pr = "INSERT INTO proposals (id, job, run, name, path, session, reason, tier, files, state, created_at, decided_at, decision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)";
ok('proposed proposal accepted', tries(pr, [id(30), 'node22', '3', 'ci-triage', 'jobs/node22/runs/3/work/proposals/ci-triage', id(10), 'Add a fragment for CI log triage', 'custom', files, 'proposed', 1, null, null]));
ok('proposed with decision rejected', !tries(pr, [id(31), 'node22', '3', 'a', 'p/a', id(10), 'r', 'custom', files, 'proposed', 1, null, '{"by":"user","via":"dashboard"}']));
ok('protected applied by policy rejected', !tries(pr, [id(32), 'node22', '3', 'b', 'p/b', id(10), 'r', 'protected', files, 'applied', 1, 2, '{"by":"policy","via":"auto"}']));
ok('protected applied by user accepted', tries(pr, [id(33), 'node22', '3', 'c', 'p/c', id(10), 'r', 'protected', files, 'applied', 1, 2, '{"by":"user","via":"tray"}']));
ok('custom applied by policy accepted', tries(pr, [id(34), 'node22', '3', 'd', 'p/d', id(10), 'r', 'custom', files, 'applied', 1, 2, '{"by":"policy","via":"auto"}']));
ok('proposal with no files rejected', !tries(pr, [id(35), 'node22', '3', 'e', 'p/e', id(10), 'r', 'custom', '[]', 'proposed', 1, null, null]));
ok('schedule kind digest rejected', !tries("INSERT INTO schedules (id, owner, kind, interval_s) VALUES ('digest:x/y','x','digest',60)"));

// Rank
const D = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
function between(a, b) {
  let out = '';
  for (let i = 0; ; i++) {
    const da = a && i < a.length ? D.indexOf(a[i]) : 0;
    const db = b != null && i < b.length ? D.indexOf(b[i]) : 62;
    if (da === db) { out += D[da]; continue; }
    if (db - da > 1) return out + D[Math.floor((da + db) / 2)];
    out += D[da]; b = null;
  }
}
for (const [a, b, e] of [[null, null, 'V'], ['V', null, 'k'], [null, 'V', 'F'], ['V', 'W', 'VV'], ['a0V', 'a0W', 'a0VV']]) ok(`between(${a},${b})`, between(a, b) === e, between(a, b));
function rebalance(n) {
  const L = 1 + Math.ceil(Math.log(n + 1) / Math.log(62));
  const big = 62n ** BigInt(L);
  return Array.from({ length: n }, (_, i) => {
    let v = (BigInt(i + 1) * big) / BigInt(n + 1), s = '';
    for (let k = 0; k < L; k++) { s = D[Number(v % 62n)] + s; v /= 62n; }
    return s.replace(/0+$/, '');
  });
}
for (const n of [1, 2, 61, 62, 500, 3843]) {
  const r = rebalance(n);
  ok(`rebalance(${n})`, r.every((k, i) => i === 0 || r[i - 1] < k) && r.every(k => k.length > 0 && k.length <= 3 && !k.endsWith('0')));
}
console.log(fails ? `${fails} FAILED` : 'ALL PASS');
process.exit(fails ? 1 : 0);
