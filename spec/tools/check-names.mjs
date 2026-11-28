// Cross-spec name check. Every command, CLI form, event type, config key, scheduler entry,
// environment variable, error code, doctor check id, SQL table.column, schema $def, enum value
// and data or config folder path used anywhere in the spec set or the design must exist in its
// owner spec. Owners: commands, CLI forms, error codes, $defs -> api/registry.json (and api/cli.md
// for client commands); events -> data/state.md section 4; config keys, scheduler entries and the
// core environment variables -> data/config.md; plugin environment and plugin result codes ->
// plugin/README.md; doctor ids -> behaviour/doctor.md; tables, columns and paths -> data/.
// Usage: node check-names.mjs <spec dir> [<design.html>]
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';

const spec = process.argv[2];
const design = process.argv[3] ?? join(spec, '..', 'design-doc', '1', 'design.html');
const rd = p => readFileSync(join(spec, p), 'utf8');
const reg = JSON.parse(rd('api/registry.json'));

// ---------- owner sets ----------
const commands = new Set(reg.commands.map(c => c.name));
const cliForms = new Set(reg.commands.map(c => c.cli).filter(Boolean));
const cliMd = rd('api/cli.md');
for (const m of cliMd.matchAll(/^\| `plexus ([a-z-]+)/gm)) cliForms.add(m[1]);
for (const m of cliMd.matchAll(/`plexus (stop|restart)`/g)) cliForms.add(m[1]);
const cliFirst = new Set([...cliForms].map(f => f.split(' ')[0]));

const state = rd('data/state.md');
const catalogue = state.split('## 4. Events catalogue')[1].split('\n## 5.')[0];
const events = new Set([...catalogue.matchAll(/^\| `([a-z_]+\.[a-z_]+)` \|/gm)].map(m => m[1]));

const config = rd('data/config.md');
const keyRows = [...config.matchAll(/^\| `([a-z_][a-z0-9_.<>-]*)` \|/gm)].map(m => m[1]);
const keyRes = keyRows.map(k => new RegExp('^' + k.replace(/\./g, '\\.').replace(/<[^>]+>/g, '[^.]+') + '$'));
const isKey = k => keyRes.some(re => re.test(k)) || keyRows.some(r => r.startsWith(k + '.')) || /^retention\.\*$/.test(k);
const schedules = new Set(keyRows.filter(k => /^(core|poll|source):/.test(k)));
const envOwned = new Set([
  ...[...config.split('## 5. Environment variables')[1].split('\n## 6.')[0].matchAll(/^\| `(PLEXUS_[A-Z_]+)/gm)].map(m => m[1]),
  ...[...rd('plugin/README.md').matchAll(/^\| `(PLEXUS_[A-Z_]+)` \|/gm)].map(m => m[1]),
]);
const envPatterns = ['PLEXUS_CONFIG__', 'PLEXUS_SECRET_'];

const apiCodes = new Set(Object.keys(reg.errors));
const pluginCodes = new Set([...rd('plugin/README.md').split('### 4.3 Results')[1].split('\n### ')[0].matchAll(/`([a-z_]+)`/g)].map(m => m[1]));
// Extra Action.error codes the registry's Action.error description names.
const actionErrorCodes = new Set([...(reg.$defs.Action.properties.error.anyOf[0].properties.code.description ?? '').matchAll(/`([a-z_]+)`/g)].map(m => m[1]));
const doctorIds =new Set([...rd('behaviour/doctor.md').matchAll(/^\| `([a-z_]+)` \| (?:yes|no) \|/gm)].map(m => m[1]));

const sql = rd('data/sql/schema.sql');
const tables = new Map();
for (const m of sql.matchAll(/CREATE TABLE (\w+) \(([\s\S]*?)\n\) STRICT;/g)) {
  tables.set(m[1], new Set([...m[2].matchAll(/^\s+([a-z_]+)\s+(?:TEXT|INTEGER|REAL|BLOB)/gm)].map(c => c[1])));
}

// meta is a key-value table: its "columns" are the keys the DDL lists.
tables.set('meta', new Set((sql.match(/-- Keys: ([^\n]+)/)?.[1] ?? '').split(',').map(s => s.trim().split(' ')[0])));
// actions.<method> is the integration plugin's method namespace, not the actions table.
const pluginMethods = new Set(JSON.parse(rd('plugin/schemas/integration.schema.json')).$defs ? Object.keys(JSON.parse(rd('plugin/schemas/integration.schema.json')).$defs) : []);
const integrationMd = rd('plugin/integration.md');
for (const m of integrationMd.matchAll(/`(actions|refs)\.([a-z]+)[`(]/g)) pluginMethods.add(`${m[1]}.${m[2]}`);
for (const m of rd('plugin/contract-tests.md').matchAll(/^\s+(actions\.[a-z]+):/gm)) pluginMethods.add(m[1]); // scenario keys
cliForms.add('help');
cliFirst.add('help');
const schedRows = [...config.split('## 4. Scheduler entries')[1].split('\n## 5.')[0].matchAll(/^\| `([a-z]+:[a-z<>-]+)` \|/gm)].map(m => m[1]);
for (const s of schedRows) schedules.add(s);
schedules.add('core:<name>');

const defs = new Set(Object.keys(reg.$defs));
for (const dir of ['data/schemas', 'plugin/schemas', 'ux/schemas', 'api/schemas']) {
  for (const f of readdirSync(join(spec, dir))) {
    const s = JSON.parse(rd(join(dir, f)));
    for (const d of Object.keys(s.$defs ?? {})) defs.add(d);
  }
}

const en = n => new Set(reg.$defs[n].enum);
const union = (...s) => new Set(s.flatMap(x => [...x]));
const needsYou = new Set(reg.commands.find(c => c.name === 'board.show').result.properties.needs_you.items.properties.kind.enum);
const pluginStates = new Set(['stopped', 'starting', 'ready', 'failed', 'disabled']);
const scheduleExits = new Set(['ok', 'failed', 'timeout', 'skipped']);
const inboxStates = new Set(['new', 'accepted', 'dismissed']);
// Event vocabularies from the catalogue ("state is `a`, `b`").
const pluginEventStates = new Set([...(catalogue.match(/`plugin\.state` \|[^\n]*/)?.[0] ?? '').matchAll(/`([a-z]+)`/g)].map(m => m[1]));
const refStates = new Set(['open', 'active', 'closed']); // plugin README names introduced
const refRoles = new Set(['primary', 'tracked', 'related']); // data README 4.1
const deliveryOutcomes = new Set((sql.match(/outcome IN \(([^)]+)\)/)?.[1] ?? '').split(',').map(s => s.trim().replace(/'/g, '')));
const enumFor = {
  state: union(en('ActionState'), en('SessionState'), en('RunStatus'), en('ProposalState'), pluginStates, pluginEventStates, inboxStates, en('Status'), refStates),
  status: union(en('Status'), en('RunStatus'), inboxStates),
  role: union(en('Role'), refRoles),
  tier: union(en('Tier'), new Set(['protected', 'custom'])),
  mode: en('Mode'),
  kind: union(en('MessageKind'), needsYou, new Set(['folder', 'worktree', 'new_worktree', 'status', 'work', 'cardRenderer', 'action', 'card_kind'])),
  outcome: union(en('Outcome'), deliveryOutcomes),
  exit: scheduleExits,
};

// Data and config folder paths from the data README trees.
const dataReadme = rd('data/README.md');
const pathPatterns = [];
for (const tree of dataReadme.split('```').filter((_, i) => i % 2 === 1)) {
  const stack = [];
  for (const line of tree.split('\n')) {
    const m = line.match(/^([│ ]*)(?:├── |└── )?(\S+)/);
    if (!m || line.trim() === '') continue;
    const name = m[2];
    if (name.startsWith('<config>') || name.startsWith('<data>')) { stack.length = 0; continue; }
    const depth = Math.round(m[1].length / 4);
    stack.length = depth;
    for (const part of name.split(',').map(s => s.trim()).filter(Boolean)) {
      const full = [...stack, part].join('');
      pathPatterns.push(full);
    }
    stack[depth] = name.endsWith('/') ? name : name + '/';
  }
}
for (const m of dataReadme.matchAll(/`(logs\/[^`]+)`/g)) for (const p of m[1].split(/`, `/)) pathPatterns.push('.plexus/' + p);
// A listed folder with listed children accepts only those children; a leaf folder accepts anything below it.
const hasChildren = p => pathPatterns.some(q => q !== p && q.startsWith(p));
const pathRes = pathPatterns.map(p => {
  const src = p.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/<[^>]+>/g, '[^/]+').replace(/\*/g, '[^/]*');
  const tail = p.endsWith('/') ? (hasChildren(p) ? '' : '.*') : '';
  return new RegExp('^' + src + tail + '$');
});
// A folder token (`jobs/`, `archive/<yyyy>/`, `actions/**`) is fine when it is a leading part of a known path.
const prefixOk = tok => {
  const segs = tok.replace(/\*.*$/, '').replace(/\/$/, '').split('/').filter(Boolean);
  return pathPatterns.some(p => {
    const ps = p.split('/').filter(Boolean);
    return segs.length <= ps.length && segs.every((s, i) => s === ps[i] || /^<.*>$/.test(ps[i]) || s === 'X');
  });
};
const topLevels =new Set(pathPatterns.map(p => p.split('/')[0] + (p.includes('/') ? '/' : '')));

// ---------- texts ----------
function walk(d, out = []) {
  for (const f of readdirSync(d)) {
    if (['node_modules', 'tools', 'registry.json'].includes(f)) continue;
    const p = join(d, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(md|json|yaml|yml|sql|txt|mjs|js|html)$/.test(f)) out.push(p);
  }
  return out;
}
const files = walk(spec);
if (existsSync(design)) files.push(design);
const textOf = f => {
  let t = readFileSync(f, 'utf8');
  if (f.endsWith('.html')) t = t.replace(/<code>([\s\S]*?)<\/code>/g, (_, c) => '`' + c.replace(/<[^>]+>/g, '') + '`').replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return t;
};

// Dotted names that are neither commands nor events nor config keys but are legitimate.
const dottedOk = [
  /^(details|data|approval|decision|result|params|ext|model|ui|rejection|init|refInfo|ctx|base|send_policy|document|window|process|import|res|req|item|ref|run|job|action|session|message|card|board|lease|target|content|report|proposal|plugins|schedules|server|backup|storage|review|sessions|delivery|git|logs|jobs|timezone|working_hours|retention|proposals|reviewers|format_version|migrations|runtime|host|packages|config|custom|policy|outbox|inbox|mail|event|events|reminder|file|auth|secret|doctor|registry|schedule|package|state|cursor|role|jobType|tray|health)\.[a-z_]+\.[a-z_.]+$/, // deeper field paths
  /\.(md|json|yaml|yml|db|lock|mjs|js|css|html|sql|txt|log|jsonl|ts)$/,
];
const fieldPrefixes = new Set(['details', 'data', 'approval', 'decision', 'result', 'params', 'ext', 'model', 'ui', 'rejection', 'init', 'refInfo', 'ctx', 'base', 'document', 'window', 'process', 'run', 'report', 'item', 'target', 'content', 'lease', 'message', 'card', 'meta', 'res', 'req', 'error', 'argv', 'env', 'Message', 'Session', 'Action', 'Job', 'Run', 'Proposal', 'Plugin', 'SessionRef', 'files', 'manifest', 'console', 'JSON', 'Object', 'Date', 'Math']);
// Field paths of protocol objects whose first segment is also a command group.
const fieldPaths = new Set(['action.integration', 'event.text', 'ref.host', 'ref.id', 'ref.system', 'ref.worktree', 'ref.kind', 'ref.role', 'session.id', 'session.role', 'job.status']);
const commandPrefixes =new Set(reg.commands.map(c => c.name.split('.')[0]));
const eventPrefixes = new Set([...events].map(e => e.split('.')[0]));

// Names that appear on purpose as invalid input in a scenario.
const deliberate = new Set(['path: custom/ui/card.js']);

const problems = new Map();
const report = (cls, name, file) => {
  const k = `${cls}: ${name}`;
  if (deliberate.has(k)) return;
  if (!problems.has(k)) problems.set(k, new Set());
  problems.get(k).add(relative(join(spec, '..'), file));
};

for (const f of files) {
  const t = textOf(f);
  const ticks = [...t.matchAll(/`([^`\n]{1,200})`/g)].map(m => m[1]);
  const isOwnerConfig = f.endsWith('data/config.md');
  for (const raw of ticks) {
    const tok = raw.trim();
    // environment variables
    for (const m of tok.matchAll(/\bPLEXUS_[A-Z0-9_]+/g)) {
      const v = m[0];
      if (!envOwned.has(v) && !envPatterns.some(p => v.startsWith(p))) report('env', v, f);
    }
    // CLI forms
    const cm = tok.match(/^plexus ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/);
    if (cm) {
      const two = cm[2] ? `${cm[1]} ${cm[2]}` : null;
      if (!cliFirst.has(cm[1])) report('cli', `plexus ${cm[1]}`, f);
      else if (two && !cliForms.has(two) && [...cliForms].some(x => x.startsWith(cm[1] + ' ')) && !cliForms.has(cm[1])) report('cli', `plexus ${two}`, f);
    }
    // $defs references
    for (const m of tok.matchAll(/\$defs\/([A-Za-z]+)/g)) if (!defs.has(m[1])) report('$def', m[1], f);
    // table.column
    for (const m of tok.matchAll(/^([a-z_]+)\.([a-z_]+)$/g)) {
      if (pluginMethods.has(m[0]) || isKey(m[0]) || /\.(md|json|yaml|db|lock)$/.test(m[0])) continue;
      if (tables.has(m[1]) && !tables.get(m[1]).has(m[2])) report('column', m[0], f);
    }
    // dotted names
    const dm = tok.match(/^([a-z][a-zA-Z_]*)\.([a-zA-Z_]+)(?:\.([a-zA-Z_.*<>-]+))?(?=$|[ ({])/);
    if (dm && !tables.has(dm[1])) {
      const name = dm[3] ? `${dm[1]}.${dm[2]}.${dm[3]}` : `${dm[1]}.${dm[2]}`;
      const two = `${dm[1]}.${dm[2]}`;
      if (commands.has(two) || events.has(two)) continue;
      if (isKey(name) || isKey(two)) continue;
      if (dottedOk.some(re => re.test(tok))) continue;
      if (fieldPrefixes.has(dm[1])) continue;
      if (/^[a-z]+\.[a-z]+$/.test(two) && /^(pr|push|issue|comment|review)\./.test(two)) continue; // integration action names
      if (fieldPaths.has(two) || /\.bundle$/.test(two)) continue;
      if (commandPrefixes.has(dm[1]) || eventPrefixes.has(dm[1])) report('command/event/key', name, f);
    }
    // scheduler entries
    const sm = tok.match(/^(core|poll|source):([a-z<][a-z0-9/<>_-]*)$/);
    if (sm && !schedules.has(tok) && !/^(poll|source):</.test(tok) && sm[1] === 'core') report('schedule', tok, f);
    // paths
    const pm = tok.match(/^(\.plexus\/|jobs\/|archive\/|actions\/|journal\/|custom\/|config\/|notes\/|work\/|runs\/)[^\s`]*$/);
    if (pm && !isOwnerConfig) {
      let p = tok.replace(/\s.*$/, '');
      if (/^(notes|runs)\//.test(p)) p = 'jobs/<j>/' + p;
      if (/^work\//.test(p)) p = 'jobs/<j>/runs/<r>/' + p;
      const norm = p.replace(/<[^>]+>/g, 'X').replace(/\{[^}]+\}/g, 'X').replace(/…/g, 'X');
      if (!pathRes.some(re => re.test(norm)) && !prefixOk(norm) && !/proposals\/[^/]+\/(plexus\.yaml|config|custom)/.test(p)) report('path', tok, f);
    }
  }
  // command arguments: `name {a, b: x, c?}` -> top-level keys must be args of the command
  for (const m of t.matchAll(/`([a-z][a-zA-Z]*\.[a-z][a-zA-Z]*) \{([^`]*)\}`/g)) {
    const c = reg.commands.find(c => c.name === m[1]);
    if (!c) continue;
    const allowed = new Set(Object.keys(c.args.properties ?? {}));
    let depth = 0, cur = '', keys = [];
    for (const ch of m[2]) {
      if ('{[('.includes(ch)) depth++;
      if ('}])'.includes(ch)) depth--;
      if (ch === ',' && depth === 0) { keys.push(cur); cur = ''; } else cur += ch;
    }
    keys.push(cur);
    for (const k of keys) {
      const key = k.trim().split(/[:=]/)[0].replace(/\?$/, '').trim();
      if (/^[a-z_]+$/.test(key) && !allowed.has(key)) report('arg', `${m[1]} {${key}}`, f);
    }
  }
  // entity fields: "Session fields `a`, `b`" or "`Session.a`" -> fields of the registry $def
  for (const m of t.matchAll(/\b(Message|Session|Action|Proposal|Job|JobSummary|Run|CardModel|InboxItem|Plugin|Schedule|Reminder|Report|Approval|Event)(?: API)? fields? ((?:`[a-z_]+`(?: \([^)]*\))?(?:, | and | or )?)+)/g)) {
    const props = reg.$defs[m[1]]?.properties ?? {};
    for (const fm of m[2].matchAll(/`([a-z_]+)`/g)) if (!(fm[1] in props)) report('field', `${m[1]}.${fm[1]}`, f);
  }
  for (const m of t.matchAll(/`(Message|Session|Action|Proposal|Job|Run|CardModel|InboxItem|Plugin|Schedule|Reminder)\.([a-z_]+)`/g)) {
    if (!(m[2] in (reg.$defs[m[1]]?.properties ?? {}))) report('field', `${m[1]}.${m[2]}`, f);
  }
  // enums in context: <keyword> `value`
  for (const m of t.matchAll(/\b(state|status|role|tier|mode|kind|outcome)s? `([a-z_]+)`/g)) {
    const [, kw, v] = m;
    if (!enumFor[kw].has(v) && !(kw === 'kind' && /^(job|inbox|action|ref|reminder|pr|issue|item|message|skill|fragment|overlay|role|job_type|review|task)$/.test(v))) report(`enum ${kw}`, v, f);
  }
  // doctor check ids
  for (const m of t.matchAll(/(?:check `|`--check )([a-z_]+)/g)) if (!doctorIds.has(m[1]) && m[1] !== 'id') report('doctor id', m[1], f);
  // error codes in context
  for (const m of t.matchAll(/\b(?:fails? with|refused|refuses with|returns? error|error code|code|with code)[: ]+`([a-z_]+)`/g)) {
    if (!apiCodes.has(m[1]) && !pluginCodes.has(m[1]) && !actionErrorCodes.has(m[1])) report('error code', m[1], f);
  }
}

// API 4.3 event types must be in the catalogue.
const sec = rd('api/README.md').split('### 4.3')[1].split('### 4.4')[0];
for (const row of sec.split('\n')) {
  const cells = row.split(' | ');
  if (row.startsWith('|') && cells.length >= 2) for (const m of cells[1].matchAll(/`([a-z_]+\.[a-z_]+)`/g)) if (!events.has(m[1])) report('event (api 4.3)', m[1], join(spec, 'api/README.md'));
}

const out = [...problems].sort();
for (const [k, fs] of out) console.log(`${k}  [${[...fs].join(', ')}]`);
console.log(`${out.length ? 'FAIL' : 'ok'}: ${out.length} unknown names; owners: ${commands.size} commands, ${events.size} events, ${keyRows.length} config rows, ${envOwned.size} env vars, ${doctorIds.size} doctor ids, ${tables.size} tables, ${pathPatterns.length} paths`);
process.exit(out.length ? 1 : 0);
