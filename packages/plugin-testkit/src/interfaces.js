// Interface tests: groups H (host), R (agent runtime) and I (integration) of
// contract-tests.md section 5, driven by test/scenarios.yaml (section 4).
// Scenario entries are a method's params plus kit-only fields: `fixture`,
// `field`, `request`, `expected_commands`, and the method's expected result
// fields (`refs` for refs.parse, `ref` for whoami, `launch`, `folder` and
// `unmapped` for permissions).

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fillPaths } from "plexus-plugin-sdk";
import { SESSION_IDENTITY_PREFIXES } from "./manifest.js";
import { createAjv, firstError } from "./schemas.js";

export const INTERFACE_TEST_IDS = Object.freeze({
  host: Object.freeze(Array.from({ length: 12 }, (_, i) => `H${i + 1}`)),
  runtime: Object.freeze(Array.from({ length: 8 }, (_, i) => `R${i + 1}`)),
  integration: Object.freeze(Array.from({ length: 12 }, (_, i) => `I${i + 1}`)),
});

const KIT_FIELDS = Object.freeze([
  "fixture",
  "field",
  "request",
  "expected_commands",
]);

/** @type {Record<string, readonly string[]>} */
const EXPECTED_FIELDS = Object.freeze({
  "refs.parse": ["refs"],
  whoami: ["ref"],
  permissions: ["launch", "folder", "unmapped"],
});

/** A ref no host knows (H5, H6); authors record fixtures for it. */
const UNKNOWN_ID = "plexus-kit-unknown";
const WAKE_TEXT = "Plexus contract kit";
const PERMISSION_ARGV = Object.freeze([
  "--plexus-kit-a",
  "plexus kit b",
  "--plexus-kit-c",
]);
const SKILLS = Object.freeze(["plexus-kit-one", "plexus-kit-two"]);
const ROLES = Object.freeze([
  "orchestrator",
  "job_orchestrator",
  "worker",
  "poll",
]);
const TIERS = Object.freeze(["cheap", "default", "deep"]);

/**
 * Files the fake plugins keep at the root of their plugin folder to record
 * calls, config and environment (contract-tests.md 6, SCR-024). They are not
 * harness state, so R7 and R8 leave them out.
 */
export const FAKE_RECORDING_FILES = Object.freeze([
  "calls.jsonl",
  "config.json",
  "env.json",
]);

/**
 * The plugin folder snapshot R7 and R8 compare: the harness state.
 * @param {Record<string, string>} snap
 */
export function harnessState(snap) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(snap)) {
    if (!FAKE_RECORDING_FILES.includes(k)) out[k] = v;
  }
  return out;
}

/**
 * The params a scenario entry stands for: the entry without the kit's own
 * fields and the method's expected result fields.
 * @param {string} key scenario key (a method name)
 * @param {any} entry
 * @returns {Record<string, unknown>}
 */
export function scenarioParams(key, entry) {
  /** @type {Record<string, unknown>} */
  const params = { ...entry };
  for (const f of [...KIT_FIELDS, ...(EXPECTED_FIELDS[key] ?? [])]) {
    delete params[f];
  }
  return params;
}

// runtime.md 4.1: the v1 policy.
const SERVER_OWNED = Object.freeze([
  ".git/**",
  ".gitignore",
  ".plexus/**",
  "STATE.md",
  "actions/**",
  "journal/**",
  ...["jobs/*", "archive/*/*"].flatMap((j) => [
    `${j}/job.md`,
    `${j}/charter.md`,
    `${j}/history.md`,
    `${j}/runs/*/brief.md`,
    `${j}/runs/*/report.md`,
    `${j}/runs/*/run.json`,
  ]),
]);
export const AGENT_WORKSPACE = Object.freeze([
  "jobs/*/notes/**",
  "jobs/*/runs/*/work/**",
  "jobs/*/runs/*/attachments/**",
]);

/**
 * The rules of the v1 policy (runtime.md 4.1) that apply to `role`.
 * @param {string} role
 */
export function v1Policy(role) {
  /** @type {{action: any, effect: string}[]} */
  const rules = [];
  const deny = (/** @type {any} */ action) =>
    rules.push({ action, effect: "deny" });
  deny({ write: "**", folder: "config" });
  for (const p of SERVER_OWNED) deny({ write: p });
  deny({ read: ".plexus/agent.token" });
  deny({ read: "sessions/**", folder: "cache" });
  deny({ read_secret_store: true });
  deny({ shell: ["git", "push"] });
  for (const shell of [
    ["plexus", "open"],
    ["plexus", "init"],
    ["plexus", "restore"],
    ["plexus", "uninstall"],
    ["plexus", "start", "--break-lock"],
  ]) {
    deny({ shell });
  }
  const writer = ["orchestrator", "job_orchestrator", "worker"].includes(role);
  if (writer) {
    for (const w of AGENT_WORKSPACE)
      rules.push({ action: { write: w }, effect: "allow" });
  }
  rules.push({
    action: { mcp: "*", except: ["plexus"] },
    effect: writer && role !== "worker" ? "ask" : "deny",
  });
  return rules;
}

/** @param {string} detail */
const fail = (detail) => ({ status: /** @type {const} */ ("fail"), detail });
/** @param {string} detail */
const skip = (detail) => ({ status: /** @type {const} */ ("skip"), detail });
/** @param {string} [detail] */
const pass = (detail) =>
  detail
    ? { status: /** @type {const} */ ("pass"), detail }
    : { status: /** @type {const} */ ("pass") };

/**
 * Fails on problems; otherwise passes only when the scenario part ran (a test
 * with no scenario input is skipped, never passed: section 1).
 * @param {string[]} problems @param {boolean} ran @param {string} why
 */
function judge(problems, ran, why) {
  if (problems.length) return fail(problems.slice(0, 4).join("; "));
  return ran ? pass() : skip(why);
}

/** @param {unknown} v @returns {any[]} */
function entries(v) {
  return Array.isArray(v)
    ? v.filter((e) => e && typeof e === "object" && !Array.isArray(e))
    : [];
}

/** @param {any} v */
const short = (v) => JSON.stringify(v)?.slice(0, 200);

/** @param {any} c */
function shown(c) {
  if (c.outcome.exited) return "the process exited";
  if (c.outcome.timeout) return "no response in time";
  return short(c.outcome.response);
}

/** @param {any[]} list @param {readonly any[]} sub */
function containsRun(list, sub) {
  if (!Array.isArray(list)) return false;
  for (let i = 0; i + sub.length <= list.length; i++) {
    if (sub.every((v, j) => list[i + j] === v)) return true;
  }
  return false;
}

/** @param {any} c @param {string} code */
function failedWith(c, code) {
  return c.result?.ok === false && c.result.code === code;
}

/** @param {string} name */
function identityName(name) {
  const n = process.platform === "win32" ? name.toUpperCase() : name;
  return SESSION_IDENTITY_PREFIXES.some((p) =>
    n.startsWith(process.platform === "win32" ? p.toUpperCase() : p),
  );
}

/** @param {Record<string, string>} env @param {string} name */
function envHas(env, name) {
  if (process.platform !== "win32") return Object.hasOwn(env, name);
  return Object.keys(env).some((k) => k.toLowerCase() === name.toLowerCase());
}

/** @param {any} e */
const isWrite = (e) => e.type === "write" || e.type === "write_data";

/** @param {any} body */
function parseBody(body) {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

/** Whether `value` occurs anywhere in `tree`, compared deeply. */
function holds(/** @type {any} */ tree, /** @type {any} */ value) {
  if (isDeepStrictEqual(tree, value)) return true;
  if (tree && typeof tree === "object") {
    return Object.values(tree).some((v) => holds(v, value));
  }
  return false;
}

/**
 * @typedef {{status: "pass" | "fail" | "skip", detail?: string}} TestResult
 * @typedef {{outcome: any, result: any, events: any[], method: string}} Call
 * @typedef {{
 *   iface: string,
 *   capabilities: any,
 *   pluginId: string,
 *   scenarios: any,
 *   config: any,
 *   fixtures: {http: {interactions: any[]}, exec: {calls: any[]}},
 *   root: string,
 *   pluginDir: string,
 *   dataDir: string,
 *   timeouts: {call: number, settle: number},
 *   open: (opts: {replayDir?: string, exempt?: boolean, label: string}) => Promise<{proc: any, init: any}>,
 *   snapshot: (dir: string) => Record<string, string>,
 * }} InterfaceContext
 */

/**
 * Runs the interface tests of `ctx.iface` in fresh plugin processes.
 * @param {InterfaceContext} ctx
 * @returns {Promise<Record<string, TestResult>>}
 */
export async function runInterfaceTests(ctx) {
  const ids = INTERFACE_TEST_IDS[ctx.iface] ?? [];
  /** @type {Record<string, TestResult>} */
  const results = {};
  const main = await ctx.open({ label: "interface" });
  if (main.init.response?.result?.ok !== true) {
    for (const id of ids)
      results[id] = skip("init failed with the test config (P3)");
    return results;
  }
  let seq = 0;
  /** @type {Call[]} */
  const calls = [];
  /**
   * @param {any} proc @param {string} test @param {string} method @param {any} params
   * @returns {Promise<Call>}
   */
  const call = async (proc, test, method, params) => {
    const phase = `${test}#${++seq}`;
    proc.phase = phase;
    const outcome = await proc.request(method, params, ctx.timeouts.call);
    await new Promise((r) => setTimeout(r, ctx.timeouts.settle));
    proc.phase = test;
    const events = proc.events.filter(
      (/** @type {any} */ e) => e.phase === phase,
    );
    const c = { outcome, result: outcome.response?.result, events, method };
    calls.push(c);
    return c;
  };
  const run = {
    host: hostTests,
    runtime: runtimeTests,
    integration: integrationTests,
  }[/** @type {"host" | "runtime" | "integration"} */ (ctx.iface)];
  if (run) Object.assign(results, await run(ctx, main.proc, call, calls));
  /** @type {Record<string, TestResult>} */
  const ordered = {};
  for (const id of ids) ordered[id] = results[id] ?? fail("not run");
  return ordered;
}

/**
 * @callback Caller
 * @param {any} proc @param {string} test @param {string} method @param {any} params
 * @returns {Promise<Call>}
 */

/**
 * H1 to H12. A host must have `spawn` and `list`; it may answer
 * `unsupported` to the rest.
 * @param {InterfaceContext} ctx @param {any} proc @param {Caller} call
 * @returns {Promise<Record<string, TestResult>>}
 */
async function hostTests(ctx, proc, call) {
  /** @type {Record<string, TestResult>} */
  const R = {};
  const caps = ctx.capabilities ?? {};
  const spawns = entries(ctx.scenarios.spawn);

  // H1
  const h1 = spawns.filter(
    (e) =>
      e.placement?.kind === "folder" &&
      !e.takeover_of &&
      !("field" in e) &&
      !(Array.isArray(e.folder_files) && e.folder_files.length),
  );
  /** @type {{params: any, c: Call}[]} */
  const spawned = [];
  const h1Problems = [];
  for (const e of h1) {
    const params = scenarioParams("spawn", e);
    const c = await call(proc, "H1", "spawn", params);
    spawned.push({ params, c });
    const r = c.result;
    const err = firstError("host.schema.json#/$defs/spawnResult", r);
    if (!r) h1Problems.push(`spawn ${params.name}: ${shown(c)}`);
    else if (err)
      h1Problems.push(`spawn ${params.name} result: ${err.message}`);
    else if (caps.spawn === "none") {
      if (!failedWith(c, "unsupported"))
        h1Problems.push(`spawn: none but spawn returned ${short(r)}`);
    } else if (r.ok !== true) {
      h1Problems.push(`spawn ${params.name}: ${short(r)}`);
    } else if (caps.spawn === "cli") {
      if (!r.ref) h1Problems.push(`spawn: cli but no ref in ${short(r)}`);
      else if (r.ref.name !== params.name)
        h1Problems.push(
          `ref.name is ${r.ref.name}, the requested name is ${params.name}`,
        );
    } else if (caps.spawn === "agent-tool" && !r.tool_call) {
      h1Problems.push(`spawn: agent-tool but no tool_call in ${short(r)}`);
    } else if (caps.spawn === "user" && !r.user_steps) {
      h1Problems.push(`spawn: user but no user_steps in ${short(r)}`);
    }
  }
  R.H1 = judge(
    h1Problems,
    h1.length > 0,
    "no spawn scenario with a folder placement (and no folder_files or takeover_of)",
  );

  // H2
  const h2Problems = [];
  let launches = 0;
  for (const { params, c } of spawned) {
    const execs = c.events.filter((e) => e.type === "exec");
    const argv = params.runtime?.argv;
    // Without argv to match, the launch is the last command given the
    // spawn's env: a host may run further commands after it (host-orca reads
    // the new worker's chat id).
    const names = Object.keys(params.env ?? {});
    const launched =
      caps.runtime_launch === "argv" && Array.isArray(argv)
        ? execs.find((e) => containsRun(e.argv, argv))
        : ((names.length > 0
            ? execs.findLast(
                (e) =>
                  e.env &&
                  typeof e.env === "object" &&
                  names.every((k) => envHas(e.env, k)),
              )
            : undefined) ?? execs.at(-1));
    if (!launched) continue;
    launches++;
    const env = launched.env;
    if (!env || typeof env !== "object") {
      h2Problems.push(
        `${params.name}: the launched command's environment was not observed`,
      );
      continue;
    }
    for (const [k, v] of Object.entries(params.env ?? {})) {
      if (env[k] !== v)
        h2Problems.push(
          `${params.name}: ${k} is ${short(env[k])}, not the env value`,
        );
    }
    for (const k of Object.keys(env)) {
      if (identityName(k) && !envHas(params.env ?? {}, k))
        h2Problems.push(
          `${params.name}: session-identity variable ${k} not in env`,
        );
    }
  }
  R.H2 = judge(
    h2Problems,
    launches > 0,
    "no launched command observed for an H1 spawn",
  );

  // H3
  const h3 = spawns.filter(
    (e) => e.placement?.kind === "new_worktree" && "field" in e,
  );
  const h3Problems = [];
  for (const e of h3) {
    const c = await call(proc, "H3", "spawn", scenarioParams("spawn", e));
    if (!failedWith(c, "invalid"))
      h3Problems.push(
        `spawn on existing branch ${e.placement.branch}: ${shown(c)}`,
      );
  }
  R.H3 = judge(
    h3Problems,
    h3.length > 0,
    "no new_worktree spawn scenario with an existing branch (field)",
  );

  // H11
  const h11 = spawns.filter(
    (e) => e.takeover_of && Array.isArray(e.expected_commands),
  );
  const h11Problems = [];
  for (const e of h11) {
    const c = await call(proc, "H11", "spawn", scenarioParams("spawn", e));
    const issued = c.events.filter((x) => x.type === "exec").map((x) => x.argv);
    let at = 0;
    for (const expected of e.expected_commands) {
      const found = issued.findIndex(
        (argv, i) => i >= at && isDeepStrictEqual(argv, expected),
      );
      if (found < 0) {
        h11Problems.push(
          `takeover spawn ${e.name}: command ${short(expected)} not issued in order`,
        );
        break;
      }
      at = found + 1;
    }
  }
  R.H11 = judge(
    h11Problems,
    h11.length > 0,
    "no spawn scenario with takeover_of and expected_commands",
  );

  // H9 (list once; H6 uses it too)
  const listed = await call(proc, "H9", "list", {});
  const sessions = Array.isArray(listed.result?.sessions)
    ? listed.result.sessions
    : [];
  const refs = spawned
    .map(({ c }) => c.result?.ref)
    .filter((r) => r && typeof r.id === "string");
  const h9Problems = [];
  if (refs.length && failedWith(listed, "unsupported")) {
    R.H9 = skip("list returns unsupported");
  } else {
    if (refs.length && listed.result?.ok !== true)
      h9Problems.push(`list: ${shown(listed)}`);
    for (const ref of refs) {
      const s = sessions.find((/** @type {any} */ x) => x?.ref?.id === ref.id);
      if (!s) h9Problems.push(`list does not include ${ref.id}`);
      else if (!["running", "idle", "exited"].includes(s.liveness))
        h9Problems.push(`${ref.id} has liveness ${short(s.liveness)}`);
    }
    R.H9 = judge(h9Problems, refs.length > 0, "no session spawned in H1");
  }

  // H10
  const h10 = entries(ctx.scenarios.whoami).filter((e) => e.ref);
  const h10Problems = [];
  for (const e of h10) {
    const c = await call(proc, "H10", "whoami", scenarioParams("whoami", e));
    if (c.result?.ok !== true || !isDeepStrictEqual(c.result.ref, e.ref))
      h10Problems.push(`whoami ${short(e.env)}: ${shown(c)}`);
  }
  const anon = await call(proc, "H10", "whoami", { env: {}, pids: [] });
  if (!failedWith(anon, "not_found") && !failedWith(anon, "unsupported"))
    h10Problems.push(`whoami with empty env and pids: ${shown(anon)}`);
  R.H10 = judge(h10Problems, h10.length > 0, "no whoami scenario with its ref");

  // H5
  const hostName = refs[0]?.host ?? ctx.pluginId.replace(/^host-/, "");
  const unknown = { host: hostName, id: UNKNOWN_ID, name: UNKNOWN_ID };
  const sent = await call(proc, "H5", "send", {
    ref: unknown,
    text: WAKE_TEXT,
  });
  const want5 = caps.wake === "none" ? "unsupported" : "not_found";
  R.H5 = failedWith(sent, want5)
    ? pass()
    : fail(
        `send to an unknown ref${caps.wake === "none" ? " with wake: none" : ""}: ${shown(sent)}`,
      );

  // H6
  const h6Problems = [];
  const gone = await call(proc, "H6", "release", {
    ref: unknown,
    children: "keep",
    worktree: "keep",
  });
  if (!failedWith(gone, "not_found") && !failedWith(gone, "unsupported"))
    h6Problems.push(`release of an unknown ref: ${shown(gone)}`);
  const exited = sessions.find(
    (/** @type {any} */ s) => s?.liveness === "exited",
  );
  if (exited) {
    const c = await call(proc, "H6", "release", {
      ref: exited.ref,
      children: "keep",
      worktree: "keep",
    });
    if (c.result?.ok !== true && !failedWith(c, "unsupported"))
      h6Problems.push(`release of exited ${exited.ref?.id}: ${shown(c)}`);
  }
  R.H6 = judge(h6Problems, Boolean(exited), "list reports no exited session");

  // H7, H8
  /** @type {{e: any, c: Call}[]} */
  const released = [];
  for (const e of entries(ctx.scenarios.release)) {
    released.push({
      e,
      c: await call(proc, "H7", "release", scenarioParams("release", e)),
    });
  }
  const h7Problems = [];
  let refused = 0;
  for (const { e, c } of released.filter((x) => x.e.children === "keep")) {
    if (!failedWith(c, "refused")) continue;
    refused++;
    const stop = c.events.find(
      (x) =>
        x.type === "exec" &&
        x.argv.some(
          (/** @type {string} */ a) => a === "stop" || a.endsWith("-stop"),
        ),
    );
    if (stop)
      h7Problems.push(
        `release of ${e.ref?.id} returned refused after ${short(stop.argv)}`,
      );
  }
  R.H7 = judge(
    h7Problems,
    refused > 0,
    "no release scenario with children: keep returned refused",
  );
  const h8 = released.filter((x) => x.e.worktree === "remove");
  const h8Problems = [];
  for (const { e, c } of h8) {
    for (const x of c.events.filter((ev) => ev.type === "exec")) {
      /** @type {string[]} */
      const argv = x.argv;
      const branchDelete =
        argv.includes("branch") &&
        argv.some((a) => ["-d", "-D", "--delete"].includes(a));
      if (
        argv.includes("--force") ||
        argv.includes("--delete-branch") ||
        branchDelete
      )
        h8Problems.push(
          `release of ${e.ref?.id} with worktree: remove ran ${short(argv)}`,
        );
    }
  }
  R.H8 = judge(
    h8Problems,
    h8.length > 0,
    "no release scenario with worktree: remove",
  );

  // H12: a host never claims to have opened a session it does not know.
  const opened = await call(proc, "H12", "focus", { ref: unknown });
  R.H12 =
    opened.result?.ok === false ||
    ["host", "none"].includes(opened.result?.focused)
      ? pass()
      : fail(`focus of an unknown ref: ${shown(opened)}`);

  // H4, in its own process with a folder the kit creates.
  R.H4 = await checkFolderFiles(ctx, spawns, call);
  return R;
}

/**
 * H4: folder_files are written before the agent starts; a conflicting file
 * gives `conflict` and nothing starts. The start command cannot match a
 * recorded fixture (the folder is new), so this process is exempt from A4.
 * @param {InterfaceContext} ctx @param {any[]} spawns @param {Caller} call
 * @returns {Promise<TestResult>}
 */
async function checkFolderFiles(ctx, spawns, call) {
  if (ctx.capabilities?.runtime_launch !== "agent")
    return skip("runtime_launch is not agent");
  const entry = spawns.find(
    (e) =>
      ["folder", "worktree"].includes(e.placement?.kind) &&
      !e.takeover_of &&
      Array.isArray(e.folder_files) &&
      e.folder_files.length > 0,
  );
  if (!entry)
    return skip("no folder or worktree spawn scenario with folder_files");
  const { proc, init } = await ctx.open({ label: "H4", exempt: true });
  if (init.response?.result?.ok !== true)
    return fail(`init: ${short(init.response)}`);
  const folder = fs.mkdtempSync(path.join(ctx.root, "h4-"));
  const params = {
    ...scenarioParams("spawn", entry),
    placement: { ...entry.placement, path: folder },
  };
  const problems = [];
  const c = await call(proc, "H4", "spawn", params);
  const lastExec = c.events.findLastIndex((e) => e.type === "exec");
  for (const file of entry.folder_files) {
    const target = path.join(folder, file.path);
    let content = null;
    try {
      content = fs.readFileSync(target, "utf8");
    } catch {
      // missing
    }
    if (content !== file.content) {
      problems.push(`${file.path} was not written with its content`);
      continue;
    }
    const written = c.events.findLastIndex(
      (e) => isWrite(e) && path.resolve(e.path) === path.resolve(target),
    );
    if (lastExec >= 0 && written > lastExec)
      problems.push(`${file.path} was written after the agent start command`);
  }
  const first = entry.folder_files[0];
  const target = path.join(folder, first.path);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const other = "plexus contract kit: other content\n";
  fs.writeFileSync(target, other);
  const again = await call(proc, "H4", "spawn", params);
  if (!failedWith(again, "conflict"))
    problems.push(`spawn over a conflicting ${first.path}: ${shown(again)}`);
  const started = again.events.filter((e) => e.type === "exec");
  if (started.length)
    problems.push(`a conflicting spawn ran ${short(started[0].argv)}`);
  if (fs.readFileSync(target, "utf8") !== other)
    problems.push(`a conflicting spawn overwrote ${first.path}`);
  return judge(problems, true, "");
}

/**
 * R1 to R8 (runtime.md 1 to 5).
 * @param {InterfaceContext} ctx @param {any} proc @param {Caller} call
 * @returns {Promise<Record<string, TestResult>>}
 */
async function runtimeTests(ctx, proc, call) {
  /** @type {Record<string, TestResult>} */
  const R = {};
  const caps = ctx.capabilities ?? {};
  const dirs = {
    data_dir: path.join(ctx.root, "kit-data"),
    config_dir: path.join(ctx.root, "kit-config"),
    cache_dir: path.join(ctx.root, "kit-cache"),
  };
  const base = {
    plexus_command: ["plexus"],
    mcp_command: ["plexus", "mcp"],
    ...dirs,
  };
  /** @type {Call[]} */
  const pure = [];

  // R1
  const r1 = [];
  for (const tier of TIERS) {
    const c = await call(proc, "R1", "model", { tier });
    const override = ctx.config?.models?.[tier];
    if (
      c.result?.ok !== true ||
      typeof c.result.id !== "string" ||
      !c.result.id
    )
      r1.push(`model ${tier}: ${shown(c)}`);
    else if (typeof override === "string" && c.result.id !== override)
      r1.push(
        `model ${tier} is ${c.result.id}, the configured override is ${override}`,
      );
  }
  const unknownTier = await call(proc, "R1", "model", {
    tier: "plexus-kit-unknown",
  });
  if (!failedWith(unknownTier, "invalid"))
    r1.push(`model of an unknown tier: ${shown(unknownTier)}`);
  R.R1 = judge(r1, true, "");

  // R2
  const launch = {
    role: "worker",
    prompt: "Plexus contract kit prompt",
    model: "plexus-kit-model",
    cwd: ctx.root,
    name: "plexus-kit",
    permission_argv: [...PERMISSION_ARGV],
  };
  const r2 = [];
  for (const interactive of caps.interactive === true
    ? [true, false]
    : [false]) {
    const c = await call(proc, "R2", "launch", { ...launch, interactive });
    pure.push(c);
    if (c.result?.ok !== true) {
      r2.push(`launch (interactive ${interactive}): ${shown(c)}`);
      continue;
    }
    if (!containsRun(c.result.argv, PERMISSION_ARGV))
      r2.push(
        `argv ${short(c.result.argv)} lacks permission_argv unchanged and in order`,
      );
    if (c.result.env && envHas(c.result.env, "PLEXUS_TOKEN"))
      r2.push("env holds PLEXUS_TOKEN");
  }
  R.R2 = judge(r2, true, "");

  // R3
  let prompt = "";
  for (let n = 0; prompt.length < 20000; n++) {
    prompt += `Plexus contract kit line ${n}: "quoted" $HOME \`tick\` ü\n`;
  }
  prompt = prompt.slice(0, 20000);
  const long = await call(proc, "R3", "launch", {
    ...launch,
    prompt,
    interactive: caps.interactive === true,
  });
  pure.push(long);
  if (long.result?.ok !== true)
    R.R3 = fail(`launch with a long prompt: ${shown(long)}`);
  else
    R.R3 =
      long.result.stdin === prompt ||
      (Array.isArray(long.result.argv) && long.result.argv.includes(prompt))
        ? pass()
        : fail("the 20 000-character prompt is not in argv or stdin unchanged");

  // R4
  const r4 = [];
  /** @type {Record<string, any>} */
  const byRole = {};
  for (const role of ROLES) {
    const params = { role, policy: v1Policy(role), ...base };
    const a = await call(proc, "R4", "permissions", params);
    const b = await call(proc, "R4", "permissions", params);
    pure.push(a, b);
    const err = firstError(
      "runtime.schema.json#/$defs/permissionsResult",
      a.result,
    );
    if (a.result?.ok !== true) r4.push(`permissions ${role}: ${shown(a)}`);
    else if (err) r4.push(`permissions ${role}: ${err.message}`);
    else if (JSON.stringify(a.result) !== JSON.stringify(b.result))
      r4.push(`permissions ${role} differs between two identical calls`);
    byRole[role] = { params, result: a.result };
  }
  R.R4 = judge(r4, true, "");

  // R5
  const r5 = [];
  for (const [role, { params, result }] of Object.entries(byRole)) {
    if (result?.ok !== true) continue;
    for (const u of Array.isArray(result.unmapped) ? result.unmapped : []) {
      if (typeof u.note !== "string" || !u.note.trim())
        r5.push(`${role}: unmapped ${short(u.rule)} has no note`);
      if (
        !params.policy.some((/** @type {any} */ p) =>
          isDeepStrictEqual(p, u.rule),
        )
      )
        r5.push(
          `${role}: unmapped ${short(u.rule)} is not a rule of the policy`,
        );
    }
    if (role === "poll") {
      const text = JSON.stringify({
        launch: result.launch,
        folder: result.folder,
      });
      const leaked = AGENT_WORKSPACE.filter((g) => text.includes(g));
      if (leaked.length)
        r5.push(
          `${role}: the output names the agent workspace ${leaked.join(", ")}`,
        );
    }
  }
  const expected = entries(ctx.scenarios.permissions).filter((e) =>
    ["launch", "folder", "unmapped"].some((f) => f in e),
  );
  for (const e of expected) {
    const role = e.role ?? "worker";
    const params = {
      role,
      policy: v1Policy(role),
      ...base,
      ...scenarioParams("permissions", e),
    };
    const c = await call(proc, "R5", "permissions", params);
    pure.push(c);
    if (c.result?.ok !== true) {
      r5.push(`permissions ${role}: ${shown(c)}`);
      continue;
    }
    for (const f of ["launch", "folder", "unmapped"]) {
      if (f in e && !isDeepStrictEqual(c.result[f], e[f]))
        r5.push(
          `permissions ${role}: ${f} is ${short(c.result[f])}, the scenario expects ${short(e[f])}`,
        );
    }
  }
  R.R5 = judge(
    r5,
    expected.length > 0,
    "no permissions scenario with an expected result",
  );

  // R6
  const r6 = [];
  for (const c of pure) {
    for (const e of c.events) {
      if (e.type === "exec") r6.push(`${c.method} ran ${short(e.argv)}`);
      else if (isWrite(e)) r6.push(`${c.method} wrote ${e.path}`);
    }
  }
  R.R6 = judge(r6, true, "");

  // R7, R8
  const skillRoot = path.join(ctx.root, "kit-skills");
  const skills = SKILLS.map((name) => {
    const dir = path.join(skillRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: Contract kit skill\n---\n\nPlexus contract kit.\n`,
    );
    return { name, path: dir };
  });
  const mcp = ["plexus", "mcp"];
  const install = (/** @type {any[]} */ list) =>
    call(proc, "R7", "installSkills", { skills: list, mcp_command: mcp });
  const names = (/** @type {any} */ c) =>
    Array.isArray(c.result?.installed) ? [...c.result.installed].sort() : null;
  const state = () => harnessState(ctx.snapshot(ctx.pluginDir));
  const remains = (/** @type {string[]} */ gone) =>
    Object.keys(state()).filter((p) => gone.some((g) => p.includes(g)));
  const r7 = [];
  const first = await install(skills);
  const state1 = state();
  const second = await install(skills);
  const state2 = state();
  if (first.result?.ok !== true) r7.push(`installSkills: ${shown(first)}`);
  else if (!isDeepStrictEqual(names(first), [...SKILLS]))
    r7.push(`installed ${short(first.result.installed)}, not ${short(SKILLS)}`);
  if (!isDeepStrictEqual(first.result, second.result))
    r7.push(
      `the same list gave ${short(first.result)}, then ${short(second.result)}`,
    );
  if (!isDeepStrictEqual(state1, state2))
    r7.push("the same list changed the plugin folder");
  const subset = await install(skills.slice(0, 1));
  if (subset.result?.ok !== true)
    r7.push(`installSkills with a subset: ${shown(subset)}`);
  else if (!isDeepStrictEqual(names(subset), [SKILLS[0]]))
    r7.push(`with a subset installed ${short(subset.result.installed)}`);
  const left = remains([SKILLS[1]]);
  if (left.length) r7.push(`a removed skill remains: ${left[0]}`);
  R.R7 = judge(r7, true, "");

  const r8 = [];
  const none = await call(proc, "R8", "installSkills", {
    skills: [],
    mcp_command: mcp,
  });
  if (none.result?.ok !== true)
    r8.push(`installSkills with an empty list: ${shown(none)}`);
  else if (names(none)?.length !== 0)
    r8.push(`an empty list installed ${short(none.result.installed)}`);
  const still = remains([...SKILLS]);
  if (still.length) r8.push(`a skill remains after an empty list: ${still[0]}`);
  R.R8 = judge(r8, true, "");
  return R;
}

/**
 * I1 to I12 (integration.md 1 to 4).
 * @param {InterfaceContext} ctx @param {any} proc @param {Caller} call @param {Call[]} calls
 * @returns {Promise<Record<string, TestResult>>}
 */
async function integrationTests(ctx, proc, call, calls) {
  /** @type {Record<string, TestResult>} */
  const R = {};
  const caps = ctx.capabilities ?? {};
  const s = ctx.scenarios;
  const limited = (/** @type {Call} */ c) =>
    c.events.some((e) => e.type === "http" && e.status === 429);

  // I1
  const i1 = caps.refs
    ? entries(s["refs.parse"]).filter((e) => Array.isArray(e.refs))
    : [];
  const i1Problems = [];
  for (const e of i1) {
    const c = await call(
      proc,
      "I1",
      "refs.parse",
      scenarioParams("refs.parse", e),
    );
    const refs = c.result?.refs;
    if (c.result?.ok !== true || !Array.isArray(refs)) {
      i1Problems.push(`refs.parse: ${shown(c)}`);
      continue;
    }
    const keys = refs.map((r) => JSON.stringify([r?.system, r?.kind, r?.id]));
    if (new Set(keys).size !== keys.length)
      i1Problems.push(`refs.parse returned duplicates: ${short(refs)}`);
    else if (refs.length > 100)
      i1Problems.push(`refs.parse returned ${refs.length} refs`);
    else if (!isDeepStrictEqual(refs, e.refs))
      i1Problems.push(
        `refs.parse gave ${short(refs)}, the scenario expects ${short(e.refs)}`,
      );
  }
  R.I1 = caps.refs
    ? judge(i1Problems, i1.length > 0, "no refs.parse scenario")
    : skip("refs capability is false");

  // I2
  const i2Problems = [];
  let i2Ran = 0;
  for (const e of caps.refs ? entries(s["refs.get"]) : []) {
    const params = scenarioParams("refs.get", e);
    const c = await call(proc, "I2", "refs.get", params);
    if (limited(c)) continue;
    i2Ran++;
    const items = c.result?.items;
    const asked = Array.isArray(params.refs) ? params.refs : [];
    if (c.result?.ok !== true || !Array.isArray(items)) {
      i2Problems.push(`refs.get: ${shown(c)}`);
      continue;
    }
    if (
      items.length !== asked.length ||
      !items.every((it, i) => isDeepStrictEqual(it?.ref, asked[i]))
    )
      i2Problems.push(
        `refs.get items ${short(items.map((it) => it?.ref?.id))} do not follow the input refs`,
      );
    const missing = c.events.some((x) => x.type === "http" && x.status === 404);
    if (
      missing &&
      !items.some((it) => it?.ok === false && it.code === "not_found")
    )
      i2Problems.push("a 404 fixture gave no item with code not_found");
  }
  R.I2 = caps.refs
    ? judge(i2Problems, i2Ran > 0, "no refs.get scenario")
    : skip("refs capability is false");

  // I12
  const i12Problems = [];
  let i12Ran = 0;
  for (const e of caps.watch === true ? entries(s["refs.watch"]) : []) {
    const params = scenarioParams("refs.watch", e);
    const c = await call(proc, "I12", "refs.watch", params);
    if (limited(c)) continue;
    i12Ran++;
    const items = c.result?.items;
    if (
      c.result?.ok !== true ||
      !Array.isArray(items) ||
      typeof c.result.complete !== "boolean"
    ) {
      i12Problems.push(`refs.watch: ${shown(c)}`);
      continue;
    }
    const max = Number.isInteger(params.max) ? Number(params.max) : 200;
    if (items.length > max)
      i12Problems.push(
        `refs.watch returned ${items.length} items, max is ${max}`,
      );
    else if (items.some((it) => it?.ok !== true))
      i12Problems.push(
        `refs.watch returned an item that is not ok: ${short(items.find((it) => it?.ok !== true))}`,
      );
  }
  R.I12 =
    caps.watch === true
      ? judge(i12Problems, i12Ran > 0, "no refs.watch scenario")
      : skip("watch capability is not true");

  // I3, I4
  const i3Problems = [];
  const i4Problems = [];
  let i3Ran = 0;
  let i4Ran = 0;
  /** @type {any} */
  let previous = null;
  for (const e of caps.poll ? entries(s.poll) : []) {
    const chained = e.cursor === "$previous";
    const test = chained ? "I4" : "I3";
    if (chained && typeof previous?.cursor !== "string") {
      i4Problems.push("a $previous poll has no earlier cursor");
      continue;
    }
    const params = {
      ...scenarioParams("poll", e),
      config: e.config ?? ctx.config,
      cursor: chained ? previous.cursor : (e.cursor ?? null),
      jobs: e.jobs ?? [],
    };
    const c = await call(proc, test, "poll", params);
    if (limited(c)) {
      previous = null;
      continue;
    }
    const r = c.result;
    const problems = chained ? i4Problems : i3Problems;
    if (r?.ok !== true || !Array.isArray(r.items)) {
      problems.push(`poll (cursor ${short(params.cursor)}): ${shown(c)}`);
      previous = null;
      continue;
    }
    if (chained) {
      i4Ran++;
      for (const item of r.items) {
        const same = previous.items.find(
          (/** @type {any} */ p) =>
            (item.url && p.url === item.url) ||
            (item.refs && isDeepStrictEqual(p.refs, item.refs)),
        );
        if (same && same.key !== item.key)
          i4Problems.push(
            `the same object has key ${same.key}, then ${item.key}`,
          );
      }
    } else if (params.cursor === null) {
      i3Ran++;
      if (typeof r.cursor !== "string")
        i3Problems.push("the first poll returned no cursor");
      const withEvent = r.items.filter((/** @type {any} */ it) => it?.event);
      if (withEvent.length)
        i3Problems.push(
          `the first poll returned an event for ${withEvent[0].key}`,
        );
    }
    previous = r;
  }
  if (!caps.poll) {
    R.I3 = skip("poll capability is false");
    R.I4 = skip("poll capability is false");
  } else {
    R.I3 = judge(i3Problems, i3Ran > 0, "no poll scenario with a null cursor");
    R.I4 = judge(
      i4Problems,
      i4Ran > 0,
      "no poll scenario with cursor $previous",
    );
  }

  // I6
  if (!caps.actions) {
    R.I6 = skip("actions capability is false");
  } else {
    const c = await call(proc, "I6", "actions.list", {});
    const i6 = [];
    if (c.result?.ok !== true || !Array.isArray(c.result.actions))
      i6.push(`actions.list: ${shown(c)}`);
    else {
      for (const a of c.result.actions) {
        for (const f of ["target_schema", "content_schema"]) {
          if (!(f in (a ?? {}))) continue;
          try {
            createAjv().compile(a[f]);
          } catch (err) {
            i6.push(
              `${a.name} ${f} does not compile: ${/** @type {Error} */ (err).message}`,
            );
          }
        }
      }
    }
    R.I6 = judge(i6, true, "");
  }

  // I7, I8, I9
  const valid = caps.actions ? entries(s["actions.valid"]) : [];
  const invalid = caps.actions ? entries(s["actions.invalid"]) : [];
  /** @type {Call[]} */
  const readOnly = [];
  const i7 = [];
  /** @type {{draft: any, target: any}[]} */
  const normalised = [];
  for (const e of valid) {
    const draft = scenarioParams("actions.validate", e);
    const c = await call(proc, "I7", "actions.validate", draft);
    readOnly.push(c);
    if (c.result?.ok !== true)
      i7.push(`valid draft ${short(draft)}: ${shown(c)}`);
    else normalised.push({ draft, target: c.result.target ?? draft.target });
  }
  for (const e of invalid) {
    const draft = scenarioParams("actions.validate", e);
    const c = await call(proc, "I7", "actions.validate", draft);
    readOnly.push(c);
    if (!failedWith(c, "invalid") || c.result.field !== e.field)
      i7.push(
        `invalid draft ${short(draft)} should give invalid at ${e.field}: ${shown(c)}`,
      );
  }
  for (const { draft, target } of normalised) {
    readOnly.push(
      await call(proc, "I8", "actions.preview", { ...draft, target }),
    );
  }
  const i9 = [];
  for (const { draft, target } of normalised) {
    const c = await call(proc, "I9", "actions.validate", { ...draft, target });
    readOnly.push(c);
    if (c.result?.ok !== true)
      i9.push(`validating the normalised target ${short(target)}: ${shown(c)}`);
    else if (
      c.result.target !== undefined &&
      !isDeepStrictEqual(c.result.target, target)
    )
      i9.push(
        `the normalised target ${short(target)} became ${short(c.result.target)}`,
      );
  }
  const i8 = [];
  for (const c of readOnly) {
    for (const e of c.events) {
      if (
        e.type === "http" &&
        !["GET", "HEAD"].includes(String(e.method).toUpperCase())
      )
        i8.push(`${c.method} made ${e.method} ${e.url}`);
    }
  }
  if (!caps.actions) {
    for (const id of ["I7", "I8", "I9"])
      R[id] = skip("actions capability is false");
  } else {
    R.I7 = judge(
      i7,
      valid.length + invalid.length > 0,
      "no actions.valid or actions.invalid scenario",
    );
    R.I8 = judge(i8, readOnly.length > 0, "no draft to validate or preview");
    R.I9 = judge(i9, valid.length > 0, "no actions.valid scenario");
  }

  // I10
  const sends = caps.actions
    ? entries(s["actions.send"]).filter((e) => Number.isInteger(e.request))
    : [];
  const i10 = [];
  for (const [n, e] of sends.entries()) {
    const params = {
      id: `plexus-kit-action-${n + 1}`,
      ...scenarioParams("actions.send", e),
    };
    const c = await call(proc, "I10", "actions.send", params);
    if (c.result?.ok !== true) {
      i10.push(`actions.send: ${shown(c)}`);
      continue;
    }
    const fixture = ctx.fixtures.http.interactions[e.request]?.request;
    if (!fixture) {
      i10.push(`there is no fixture interaction ${e.request}`);
      continue;
    }
    const made = c.events.find(
      (x) =>
        x.type === "http" &&
        String(x.method).toUpperCase() === fixture.method.toUpperCase() &&
        x.url ===
          fillPaths(fixture.url, {
            plugin_dir: ctx.pluginDir,
            data_dir: ctx.dataDir,
          }) &&
        holds(parseBody(x.body), e.content),
    );
    if (!made)
      i10.push(
        `actions.send did not put the content unchanged in ${fixture.method} ${fixture.url}`,
      );
  }
  R.I10 = caps.actions
    ? judge(i10, sends.length > 0, "no actions.send scenario with request")
    : skip("actions capability is false");

  // I5 (over every call above)
  const i5 = [];
  const hit = calls.filter(limited);
  for (const c of hit) {
    if (!failedWith(c, "rate_limited"))
      i5.push(`${c.method} after a 429 fixture: ${shown(c)}`);
    else if (
      !Number.isInteger(c.result.retry_after_s) ||
      c.result.retry_after_s < 1
    )
      i5.push(`${c.method} gave rate_limited without retry_after_s`);
  }
  R.I5 = judge(i5, hit.length > 0, "no scenario call reached a 429 fixture");

  // I11, in processes of their own, exempt from A4.
  const i11 = [];
  const offline = fs.mkdtempSync(path.join(ctx.root, "i11-offline-"));
  const down = await ctx.open({
    label: "I11",
    replayDir: offline,
    exempt: true,
  });
  if (down.init.response?.result?.ok !== true)
    i11.push(
      `init with no reachable service: ${short(down.init.response ?? down.init)}`,
    );
  const refused = ctx.fixtures.http.interactions.filter(
    (i) => i.response?.status === 401,
  );
  if (refused.length) {
    const dir = fs.mkdtempSync(path.join(ctx.root, "i11-401-"));
    fs.writeFileSync(
      path.join(dir, "http.json"),
      `${JSON.stringify({ interactions: refused })}\n`,
    );
    fs.writeFileSync(
      path.join(dir, "exec.json"),
      `${JSON.stringify(ctx.fixtures.exec)}\n`,
    );
    const denied = await ctx.open({
      label: "I11",
      replayDir: dir,
      exempt: true,
    });
    const r = denied.init.response?.result;
    if (!(r?.ok === false && r.code === "unauthorized"))
      i11.push(
        `init against a 401 fixture: ${short(denied.init.response ?? denied.init)}`,
      );
  }
  R.I11 = judge(i11, refused.length > 0, "no fixture with status 401");
  return R;
}
