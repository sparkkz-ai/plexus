// Checks the plugin spec: schemas compile, example manifests validate, sample messages
// validate (and old forms fail), action contributions bind read/local commands, and
// every command name the plugin spec mentions exists in the API registry.
// Usage: node check.mjs <spec dir>   (spec dir holds plugin/ and api/)
import { createRequire } from "node:module";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const Ajv = require("ajv/dist/2020").default;
const addFormats = require("ajv-formats").default;
const YAML = require("yaml");

const spec = process.argv[2];
const plug = join(spec, "plugin");
const reg = JSON.parse(readFileSync(join(spec, "api", "registry.json"), "utf8"));
const effect = Object.fromEntries(reg.commands.map(c => [c.name, c.effect]));
const ajv = new Ajv({ strict: false, allErrors: true });
addFormats(ajv);
let fail = 0;
const bad = (...m) => { fail++; console.log("FAIL", ...m); };

const schemaFiles = readdirSync(join(plug, "schemas"));
for (const f of schemaFiles) { const s = JSON.parse(readFileSync(join(plug, "schemas", f), "utf8")); ajv.addSchema(s, s.$id); }
for (const f of schemaFiles) {
  const s = JSON.parse(readFileSync(join(plug, "schemas", f), "utf8"));
  try { ajv.getSchema(s.$id); console.log("ok schema", f); } catch (e) { bad("schema", f, e.message); }
}
const base = "https://plexus.dev/schemas/plugin/";
const v = id => ajv.getSchema(base + id);
const ok = (id, data, label) => { const f = v(id); if (!f(data)) bad(label, JSON.stringify(f.errors)); else console.log("ok", label); };
const no = (id, data, label) => { const f = v(id); if (f(data)) bad(label, "(expected invalid)"); else console.log("ok rejects", label); };

// Example packages
const ex = join(plug, "examples");
for (const d of readdirSync(ex)) {
  const m = YAML.parse(readFileSync(join(ex, d, "plexus-extension.yaml"), "utf8"));
  ok("extension-manifest.schema.json", m, `manifest ${d}`);
  const paths = [...(m.plugins || []).map(p => p.entry.node || p.entry.command), ...(m.fragments || []).map(f => f.file),
    ...(m.job_types || []), ...(m.overlays || []), ...(m.dashboard || []).filter(c => c.module).map(c => c.module), m.config_schema].filter(Boolean);
  for (const p of paths) if (!existsSync(join(ex, d, p))) bad("missing path", d, p);
  if (m.config_schema) { const cs = JSON.parse(readFileSync(join(ex, d, m.config_schema), "utf8")); try { new Ajv({ strict: false }).compile(cs); console.log("ok config schema", d); } catch (e) { bad("config schema", d, e.message); } }
  for (const c of (m.dashboard || []).filter(c => c.type === "action")) {
    if (!["read", "local"].includes(effect[c.command])) bad("M10", d, c.command, effect[c.command]); else console.log("ok M10", d, c.command, effect[c.command]);
    const args = reg.commands.find(x => x.name === c.command).args;
    const keys = Object.keys(c.params || {});
    for (const k of keys) if (!args.properties[k]) bad("action param not an arg", d, c.command, k);
    if (c.params?.create) for (const k of Object.keys(c.params.create)) if (!args.properties.create.properties[k]) bad("nested param", d, k);
  }
}

// Sample messages
ok("protocol.schema.json#/$defs/describeResult", {ok:true,id:"integration-github",interface:"integration",protocol:1,version:"1.0.0",capabilities:{refs:true,poll:true,actions:true,ref_kinds:["pr","issue"]},timeouts:{poll:120000,"actions.send":300000},max_concurrency:2}, "describe");
ok("protocol.schema.json#/$defs/response", {jsonrpc:"2.0",id:4,result:{ok:false,code:"rate_limited",reason:"secondary rate limit",retry_after_s:30}}, "response fail");
ok("protocol.schema.json#/$defs/response", {jsonrpc:"2.0",id:5,result:{ok:false,code:"internal",reason:"bug"}}, "response internal");
ok("integration.schema.json#/$defs/capabilities", {refs:true,poll:true,actions:true,poll_interval:"10m"}, "integration capabilities with poll_interval");

const hostJson = readFileSync(join(plug, "host.md"), "utf8").match(/```json\n([\s\S]*?)```/)[1];
const spawnMsg = JSON.parse(hostJson);
ok("protocol.schema.json#/$defs/request", spawnMsg, "host.md spawn request envelope");
ok("host.schema.json#/$defs/spawnParams", spawnMsg.params, "host.md spawn params");
no("host.schema.json#/$defs/spawnParams", {...spawnMsg.params, purpose: "work"}, "spawn with purpose");
no("host.schema.json#/$defs/spawnParams", {...spawnMsg.params, role: "job-orchestrator"}, "spawn role job-orchestrator");
ok("host.schema.json#/$defs/spawnParams", {...spawnMsg.params, role: "reviewer"}, "spawn role reviewer");
ok("host.schema.json#/$defs/spawnResult", {ok:true,ref:{host:"orca",id:"ctx_9f13",name:"node22-3",data:{run:"run_77"}}}, "spawn result");
ok("host.schema.json#/$defs/placement", {kind:"new_worktree",repo:"/r",branch:"b",root:"/w"}, "placement new_worktree");
no("host.schema.json#/$defs/placement", {kind:"new-worktree",repo:"/r",branch:"b",root:"/w"}, "placement new-worktree");
no("host.schema.json#/$defs/placement", {kind:"new_worktree",repo:"/r"}, "placement missing branch");
ok("host.schema.json#/$defs/releaseParams", {ref:{host:"orca",id:"x",name:"n"},children:"keep",worktree:"remove"}, "release worktree remove");
ok("host.schema.json#/$defs/whoamiParams", {env:{ORCA_AGENT_SESSION_ID:"a"},takeover_of:{host:"orca",id:"x",name:"plexus"}}, "whoami takeover_of");

ok("runtime.schema.json#/$defs/launchParams", {role:"poll",prompt:"p",model:"haiku",cwd:"/c",interactive:false,permission_argv:["--settings","/p"]}, "launch params");
no("runtime.schema.json#/$defs/launchParams", {role:"poll",purpose:"poll",prompt:"p",model:"haiku",cwd:"/c",interactive:false}, "launch with purpose");
ok("runtime.schema.json#/$defs/permissionsResult", {ok:true,launch:{files:[{name:"settings.json",content:"{}"}],argv:["--settings","{file:settings.json}"]},folder:[],unmapped:[{rule:{action:{shell:["git","push"]},effect:"deny"},note:"prefix only"}]}, "permissions result");

// The v1 core policy in runtime.md 4.1, as rules
const J = ["jobs/*", "archive/*/*"];
const owned = [".git/**", ".gitignore", ".plexus/**", "STATE.md", "actions/**", "journal/**",
  ...J.flatMap(j => ["job.md", "charter.md", "history.md", "runs/*/brief.md", "runs/*/report.md", "runs/*/run.json"].map(p => `${j}/${p}`))];
const ws = ["jobs/*/notes/**", "jobs/*/runs/*/work/**", "jobs/*/runs/*/attachments/**"];
const policy = [
  {action:{write:"**",folder:"config"},effect:"deny"},
  ...owned.map(p => ({action:{write:p},effect:"deny"})),
  {action:{read:".plexus/agent.token"},effect:"deny"},
  {action:{read:"sessions/**",folder:"cache"},effect:"deny"},
  {action:{read_secret_store:true},effect:"deny"},
  {action:{shell:["git","push"]},effect:"deny"},
  ...["open","init","restore","uninstall"].map(c => ({action:{shell:["plexus",c]},effect:"deny"})),
  {action:{shell:["plexus","start","--break-lock"]},effect:"deny"},
  ...ws.map(p => ({action:{write:p},effect:"allow"})),
  {action:{mcp:"*",except:["plexus"]},effect:"deny"},
];
ok("runtime.schema.json#/$defs/permissionsParams", {role:"worker",policy,plexus_command:["plexus"],mcp_command:["plexus","mcp"],data_dir:"/d",config_dir:"/c",cache_dir:"/k"}, `permissions params, v1 policy (${policy.length} rules)`);
no("runtime.schema.json#/$defs/permissionsParams", {role:"worker",purpose:"work",policy:[],plexus_command:["plexus"],data_dir:"/d",config_dir:"/c"}, "permissions with purpose");
no("extension-manifest.schema.json", {id:"p-x",version:"1.0.0",requires:{plexus:">=1"},agent_policy:[{action:{write:"jobs/**"},effect:"allow"}]}, "package agent_policy allow");
ok("extension-manifest.schema.json", {id:"p-x",version:"1.0.0",requires:{plexus:">=1"},agent_policy:[{action:{mcp:"github",tool:"create_pull_request"},effect:"deny"},{action:{mcp:"plugin:slack:slack",tool:"slack_send_message"},effect:"deny"}]}, "package agent_policy mcp tool deny");
no("extension-manifest.schema.json", {id:"p-x",version:"1.0.0",requires:{plexus:">=1"},agent_policy:[{action:{mcp:"*",tool:"create_pull_request"},effect:"deny"}]}, "package agent_policy mcp * with tool");
no("extension-manifest.schema.json", {id:"p-x",version:"1.0.0",requires:{plexus:">=1"},agent_policy:[{action:{mcp:"github",tool:""},effect:"deny"}]}, "package agent_policy mcp empty tool");
no("extension-manifest.schema.json", {id:"p-x",version:"1.0.0",requires:{plexus:">=1"},agent_policy:[{action:{mcp:"github",tool:"merge_pull_request"},effect:"allow"}]}, "package agent_policy mcp tool allow");
ok("extension-manifest.schema.json", {id:"chat-pack",version:"0.1.0",requires:{plexus:">=1.0 <2"},skills:["skills/chat-poll"],
  schedules:[{id:"chat-poll",role:"poll",skill:"chat-poll",prompt:"Poll the chat channels.",interval:"15m",mcp_read:[{server:"chat",tools:["search","read_channel","read_thread"]}]}]}, "agent-run source manifest (integration.md 7)");
no("extension-manifest.schema.json", {id:"p-x",version:"1.0.0",requires:{plexus:">=1"},fragments:[{file:"f.md",roles:["job-orchestrator"]}]}, "fragment role job-orchestrator");
ok("extension-manifest.schema.json", {id:"p-x",version:"1.0.0",requires:{plexus:">=1"},dashboard:[{type:"action",kind:"review",label:"Re-review",command:"run.create",params:{job:{$from:"/id"},brief:{$ask:"What should the reviewer look at?",multiline:true}},confirm:false}]}, "dashboard.md action example");
if (!["read","local"].includes(effect["run.create"])) bad("dashboard.md example command effect"); else console.log("ok dashboard.md example binds", effect["run.create"]);

// Claude Code settings example parses
const rt = readFileSync(join(plug, "runtime.md"), "utf8");
try { JSON.parse(rt.match(/```json\n([\s\S]*?)```/)[1]); console.log("ok runtime.md settings JSON parses"); } catch (e) { bad("runtime.md JSON", e.message); }

// Overlay: worked example front matter and a missing base
const lay = readFileSync(join(plug, "layers.md"), "utf8");
const fm = lay.match(/Overlay `custom\/overlays\/skills\/send.md`:\n\n```markdown\n---\n([\s\S]*?)\n---/)[1].replace("4be0…", "4be0" + "0".repeat(60));
ok("overlay.schema.json", YAML.parse(fm), "layers.md worked overlay");
no("overlay.schema.json", {target:{kind:"skill",name:"send"},mode:"extend",reason:"x"}, "overlay without base");

// Command names mentioned in the plugin spec exist in the registry
const nouns = new Set(reg.commands.map(c => c.name.split(".")[0]));
const md = [];
const walk = d => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.(md|yaml)$/.test(f.name)) md.push(p); } };
walk(plug);
// Not commands: file names, protocol field paths (ref.*, init.*, event.*) and event types from the data catalogue.
const events = new Set([...readFileSync(join(spec, "data", "state.md"), "utf8").matchAll(/^\| `([a-z_]+\.[a-z_]+)` \|/gm)].map(m => m[1]));
const notCommand = n => /\.(md|json|yaml)$/.test(n) || /^(ref|init|event)\./.test(n) || events.has(n);
const seen = new Set();
for (const f of md) for (const m of readFileSync(f, "utf8").matchAll(/`([a-z][A-Za-z]*)\.([a-z][A-Za-z]*)`|command: ([a-z][A-Za-z]*\.[a-z][A-Za-z]*)/g)) {
  const name = m[3] || `${m[1]}.${m[2]}`;
  if (!nouns.has(name.split(".")[0]) || seen.has(name) || notCommand(name)) continue;
  seen.add(name);
  if (!effect[name]) bad("unknown command", name, f.replace(plug + "/", ""));
}
console.log(`ok registry names checked: ${[...seen].sort().join(" ")}`);
console.log(fail ? `FAILURES: ${fail}` : "all ok");
process.exit(fail ? 1 : 0);
