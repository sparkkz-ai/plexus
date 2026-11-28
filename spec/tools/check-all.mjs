// Runs every check of the spec set and exits non-zero if any fails.
// Usage (from spec/tools, after npm install): node check-all.mjs [<design.html>]
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tools = dirname(fileURLToPath(import.meta.url));
const spec = dirname(tools);
const design = process.argv[2] ?? join(spec, '..', 'design-doc', '1', 'design.html');
const steps = [
  ['API render (commands/*.md, examples)', [join(spec, 'api', 'tools', 'render.mjs')]],
  ['API registry schema', [join(tools, 'check-registry.mjs'), join(spec, 'api')]],
  ['Data schemas, examples, SQL load', [join(tools, 'check-data.mjs'), spec]],
  ['Plugin schemas and manifests', [join(tools, 'check-plugin.mjs'), spec]],
  ['UX schemas and commands', [join(tools, 'check-ux.mjs'), spec]],
  ['Behaviour names and scenarios', [join(tools, 'check-behaviour.mjs'), spec]],
  ['Instruction text', [join(spec, 'instructions', 'tools', 'check-instructions.mjs')]],
  ['Cross-spec names', [join(tools, 'check-names.mjs'), spec, design]],
];
let failed = 0;
for (const [title, args] of steps) {
  const r = spawnSync(process.execPath, args, { cwd: spec, encoding: 'utf8' });
  const ok = r.status === 0;
  if (!ok) failed++;
  const out = (r.stdout + r.stderr).trim().split('\n');
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${title}: ${ok ? r.stdout.trim().split('\n').at(-1) : ''}`);
  if (!ok) console.log(out.map(l => '     ' + l).join('\n'));
}
console.log(failed ? `${failed} check(s) failed` : 'all checks passed');
process.exit(failed ? 1 : 0);
