// Checks the behaviour spec against the owner specs.
// Usage: node check.mjs <spec-dir>
import fs from 'node:fs';
import path from 'node:path';

const spec = process.argv[2];
const beh = path.join(spec, 'behaviour');
const reg = JSON.parse(fs.readFileSync(path.join(spec, 'api/registry.json'), 'utf8'));
const commands = new Set(reg.commands.map(c => c.name));
const argsOf = Object.fromEntries(reg.commands.map(c => [c.name, new Set(Object.keys(c.args.properties || {}))]));

const state = fs.readFileSync(path.join(spec, 'data/state.md'), 'utf8');
const catalogue = state.slice(state.indexOf('## 4. Events catalogue'), state.indexOf('## 5.'));
const events = new Set([...catalogue.matchAll(/^\| `([a-z_]+\.[a-z_]+)` \|/gm)].map(m => m[1]));

const config = fs.readFileSync(path.join(spec, 'data/config.md'), 'utf8');
const configKeys = new Set([...config.matchAll(/^\| `([a-z_][a-z0-9_.<>-]*)` \|/gm)].map(m => m[1]));

const kinds = new Set(reg.$defs.MessageKind.enum);
const needsYou = new Set(reg.commands.find(c => c.name === 'board.show').result.properties.needs_you.items.properties.kind.enum);
const codes = new Set(['usage', 'not_found', 'conflict', 'invalid', 'forbidden', 'unsupported', 'unavailable', 'internal']);

// Dotted names that are files, hosts or plugin methods, not commands, events or keys.
const other = new Set(['job.md', 'run.json', 'report.md', 'brief.md', 'charter.md', 'history.md', 'server.json', 'server.lock',
  'agent.token', 'state.db', 'plexus.yaml', 'local.yaml', 'settings.yaml', 'profile.md', 'location.json', 'manifest.json',
  'data.bundle', 'config.bundle', 'STATE.md', 'CHANGES.md', 'SKILL.md', 'plan.md', 'README.md', 'runtime.md', 'host.md',
  'layers.md', 'cli.md', 'http.md', 'acceptance.md', 'state.md', 'config.md', 'documents.md', 'operations.md',
  'actions.list', 'actions.validate', 'actions.preview', 'actions.send', 'card.js', 'review-tone.md', 'example.com',
  'retention.mail_days', 'refs.watch']);

const problems = [];
function topLevel(t){let d=0,o='';for(const c of t){if(c==='{')d++;else if(c==='}')d--;else if(d===0)o+=c;}return o;}
const text0=null;
const ids = new Map();
const deadNames = ['pending_renders', 'kv.', 'X-Plexus-Session', 'X-Plexus-Via', 'requestApproval', 'role.take', 'role.takeover',
  'role.instructions', 'intake.add', 'intake.setCursor', 'charter.set', 'job.setStatus', 'job.setLabels', 'job.setRefs',
  'doctor.live', 'auth.signOutAll', 'auth.rotateUserToken', 'notification.', 'notifications.md', 'role:job:', 'orphaned', 'woken',
  'action_result', 'action_feedback', 'session_done', 'session_lost', 'role_taken', 'inbox_new', 'delivery_overdue',
  'approval_needed', 'reviewer_session', 'worktree_roots', 'log_upto', 'timed_out', 'skipped_overlap', 'skipped_hours',
  'PLEXUS_CONFIG ', 'update --check', 'remove_worktree', 'mail.ack(user'];

for (const f of fs.readdirSync(beh).filter(f => f.endsWith('.md')).sort()) {
  const text = fs.readFileSync(path.join(beh, f), 'utf8');
  if (/`core\.[a-z]/.test(text)) problems.push(`${f}: retired core. entry id`);
  for (const d of deadNames) if (text.includes(d)) problems.push(`${f}: retired name "${d}"`);
  for (const m of text.matchAll(/`([^`\s]+)(?: \{([^`]*)\})?`/g)) {
    const name = m[1];
    if (!/^[a-z][A-Za-z_]*\.[a-z][A-Za-z_]*$/.test(name)) continue;
    if (commands.has(name)) {
      if (m[2] && !events.has(name)) for (const a of topLevel(m[2]).split(',').map(s => s.trim().replace(/\?$/, '').split(':')[0].trim()).filter(Boolean)) {
        if (!/^[a-z_]+$/.test(a)) continue;
        if (!argsOf[name].has(a)) problems.push(`${f}: ${name} has no arg "${a}"`);
      }
      continue;
    }
    if (/^(details|data|meta|manifest)\./.test(name)) continue;
    if (events.has(name) || configKeys.has(name) || other.has(name)) continue;
    if ([...configKeys].some(k => k.includes('<') && name.startsWith(k.split('<')[0]))) continue;
    problems.push(`${f}: unknown dotted name "${name}"`);
  }
  for (const m of text.matchAll(/kind `([a-z_]+)`/g)) if (!kinds.has(m[1]) && !needsYou.has(m[1])) problems.push(`${f}: unknown kind "${m[1]}"`);
  for (const m of text.matchAll(/refused `([a-z_]+)`/g)) if (!codes.has(m[1])) problems.push(`${f}: unknown error code "${m[1]}"`);
  for (const m of text.matchAll(/^([A-Z]+-\d\d)\. /gm)) {
    if (ids.has(m[1])) problems.push(`${f}: duplicate scenario ${m[1]} (also ${ids.get(m[1])})`);
    ids.set(m[1], f);
  }
  for (const m of text.matchAll(/\]\(([a-z-]+\.md)\)/g)) if (!fs.existsSync(path.join(beh, m[1]))) problems.push(`${f}: broken link ${m[1]}`);
  for (const m of text.matchAll(/\(([a-z-]+\.md)[,)]/g)) if (!fs.existsSync(path.join(beh, m[1])) && !other.has(m[1])) problems.push(`${f}: reference to missing file ${m[1]}`);
}

console.log(`files: ${fs.readdirSync(beh).filter(f => f.endsWith('.md')).length}, scenarios: ${ids.size}, commands in registry: ${commands.size}, catalogue events: ${events.size}`);
for (const p of problems) console.log('PROBLEM ' + p);
process.exitCode = problems.length ? 1 : 0;
