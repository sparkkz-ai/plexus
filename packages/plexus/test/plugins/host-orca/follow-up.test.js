// HO-3: host-orca follows a woken worker's follow-up dispatch: it resolves a
// ref to its current dispatch through `handedOnTo` (plugin/host.md 6), with
// an injected exec, and against the fake orca.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createPlugin } from "../../../plugins/host-orca/src/plugin.js";
import { createTempFolders } from "../../helpers/index.js";

const run = promisify(execFile);
const FAKE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fake-orca.js",
);
const HANDLE = "structworker_4e2c9a17-6b0d-4c1e-9f3a-2b7c8d9e0f11";
const WORKER = Object.freeze({
  host: "orca",
  id: "ctx_a",
  name: "ctx_a",
  data: {
    run: "run_77",
    task: "task_a",
    from: HANDLE,
    handle: "structworker_1",
  },
});
const TEXT = "Plexus: 2 new messages. Run `plexus mail read`.";

/**
 * A ctx whose exec answers each call with the first unused answer whose
 * `match` (a joined argv prefix) the call starts with, and records calls.
 * @param {{match: string, stdout?: any}[]} answers
 */
function fakeCtx(answers) {
  /** @type {string[]} */
  const calls = [];
  const left = [...answers];
  return {
    calls,
    log: { info() {}, warn() {}, error() {} },
    /** @param {string[]} argv */
    async exec(argv) {
      const line = argv.join(" ");
      calls.push(line);
      const i = left.findIndex((a) => line.startsWith(a.match));
      if (i < 0) throw new Error(`unexpected command ${line}`);
      const [a] = left.splice(i, 1);
      return {
        exit: 0,
        stdout: JSON.stringify(a.stdout ?? ok({})),
        stderr: "",
      };
    },
  };
}

/** @param {any} result */
const ok = (result) => ({ ok: true, result });

async function plugin() {
  const p = createPlugin({ env: {} });
  await p.init({ config: {} });
  return p;
}

/** @param {string} id @param {any} [over] */
const show = (id, over = {}) => ({
  match: `orca orchestration worker-show --dispatch ${id} --json`,
  stdout: ok({
    dispatchId: id,
    state: "ready",
    liveness: "live",
    activity: "idle",
    terminalState: "active",
    handedOnTo: null,
    ...over,
  }),
});

/**
 * One `worker-list --full` row.
 * @param {string} id @param {string} origin @param {string} owner
 * @param {"working" | "done"} activity @param {any} [over]
 */
const row = (id, origin, owner, activity, over = {}) => ({
  dispatchId: id,
  taskId: `task_${id}`,
  runId: "run_77",
  agentTerminalHandle: "structworker_1",
  resource: { originDispatchId: origin, ownerDispatchId: owner },
  projection: {
    dispatchId: id,
    stage: { activity },
    liveness: { verdict: "live" },
  },
  ...over,
});

const listAnswer = (/** @type {any[]} */ workers) => ({
  match: "orca orchestration worker-list --json --full",
  stdout: ok({ workers, page: { nextCursor: null } }),
});

test("plan:HO-3-1 send resolves the chain from the original to the head and sends to the head", async () => {
  const ctx = fakeCtx([
    show("ctx_a", { handedOnTo: "ctx_b" }),
    show("ctx_b", { handedOnTo: "ctx_c" }),
    show("ctx_c"),
    { match: "orca orchestration send --to dispatch:ctx_c " },
  ]);
  const r = await (await plugin()).send({ ref: WORKER, text: TEXT }, ctx);
  assert.deepEqual(r, { ok: true });
  assert.equal(ctx.calls.filter((c) => c.includes("worker-show")).length, 3);
  assert.ok(!ctx.calls.some((c) => c.includes("dispatch:ctx_a")));
  assert.ok(!ctx.calls.some((c) => c.includes("dispatch:ctx_b")));
});

test("plan:HO-3-1 send to a head that has exited is not_found", async () => {
  const ctx = fakeCtx([
    show("ctx_a", { handedOnTo: "ctx_b" }),
    show("ctx_b", { liveness: "exited" }),
  ]);
  const r = await (await plugin()).send({ ref: WORKER, text: TEXT }, ctx);
  assert.equal(r.code, "not_found");
  assert.ok(!ctx.calls.some((c) => c.includes("send")));
});

test("plan:HO-3-2 a chain longer than 10 is unavailable and sends nothing", async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `ctx_h${i}`);
  const ref = { ...WORKER, id: ids[0] };
  const ctx = fakeCtx(
    ids.slice(0, 11).map((id, i) => show(id, { handedOnTo: ids[i + 1] })),
  );
  const r = await (await plugin()).send({ ref, text: TEXT }, ctx);
  assert.equal(r.ok, false);
  assert.equal(r.code, "unavailable");
  assert.ok(!ctx.calls.some((c) => c.includes("orchestration send")));
  assert.ok(!ctx.calls.some((c) => c.includes("ctx_h11")));
});

test("plan:HO-3-2 a chain of exactly 10 hand-ons still resolves", async () => {
  const ids = Array.from({ length: 11 }, (_, i) => `ctx_h${i}`);
  const ref = { ...WORKER, id: ids[0] };
  const ctx = fakeCtx([
    ...ids.map((id, i) => show(id, { handedOnTo: ids[i + 1] ?? null })),
    { match: "orca orchestration send --to dispatch:ctx_h10 " },
  ]);
  const r = await (await plugin()).send({ ref, text: TEXT }, ctx);
  assert.deepEqual(r, { ok: true });
});

test("plan:HO-3-3 release of a handed-on ref stops and releases the head, never the stale id", async () => {
  const ctx = fakeCtx([
    show("ctx_a", { handedOnTo: "ctx_b" }),
    show("ctx_b"),
    { match: "orca orchestration worker-stop --dispatch ctx_b --json" },
    { match: "orca orchestration worker-release --dispatch ctx_b --json" },
  ]);
  const r = await (await plugin()).release(
    { ref: WORKER, children: "stop", worktree: "keep" },
    ctx,
  );
  assert.deepEqual(r, { ok: true });
  assert.ok(
    !ctx.calls.some((c) =>
      /worker-(stop|release|abandon) --dispatch ctx_a/.test(c),
    ),
  );
});

test("plan:HO-3-3 release of a settled head releases it without a stop", async () => {
  const ctx = fakeCtx([
    show("ctx_a", { handedOnTo: "ctx_b" }),
    show("ctx_b", { state: "succeeded" }),
    { match: "orca orchestration worker-release --dispatch ctx_b --json" },
  ]);
  const r = await (await plugin()).release(
    { ref: WORKER, children: "keep", worktree: "keep" },
    ctx,
  );
  assert.deepEqual(r, { ok: true });
  assert.ok(!ctx.calls.some((c) => c.includes("worker-stop")));
});

test("plan:HO-3-3 an original that is exited and released with no handedOnTo returns ok", async () => {
  const ctx = fakeCtx([
    show("ctx_a", { liveness: "exited", terminalState: "released" }),
  ]);
  const r = await (await plugin()).release(
    { ref: WORKER, children: "stop", worktree: "keep" },
    ctx,
  );
  assert.deepEqual(r, { ok: true });
  assert.equal(ctx.calls.length, 1);
});

test("plan:HO-3-4 list omits superseded rows, reports the origin id once, and running while the head works", async () => {
  const rows = [
    row("ctx_a", "ctx_a", "ctx_b", "done"),
    row("ctx_b", "ctx_a", "ctx_b", "working"),
  ];
  const r = await (await plugin()).list({}, fakeCtx([listAnswer(rows)]));
  assert.equal(r.sessions.length, 1);
  assert.equal(r.sessions[0].ref.id, "ctx_a");
  assert.equal(r.sessions[0].liveness, "running");
});

test("plan:HO-3-4 list reports idle once the head is done, and exited when it has exited", async () => {
  const ids = ["ctx_a", "ctx_a"];
  const idle = await (await plugin()).list(
    {},
    fakeCtx([
      listAnswer([
        row("ctx_a", ids[0], "ctx_b", "done"),
        row("ctx_b", ids[1], "ctx_b", "done"),
      ]),
    ]),
  );
  assert.equal(idle.sessions[0].liveness, "idle");
  const gone = await (await plugin()).list(
    {},
    fakeCtx([
      listAnswer([
        row("ctx_a", "ctx_a", "ctx_b", "done"),
        row("ctx_b", "ctx_a", "ctx_b", "done", {
          projection: { liveness: { verdict: "exited" } },
        }),
      ]),
    ]),
  );
  assert.equal(gone.sessions[0].liveness, "exited");
});

test("plan:HO-3-5 whoami by terminal handle returns the origin dispatch id", async () => {
  const rows = [
    row("ctx_a", "ctx_a", "ctx_b", "done", { agentTerminalHandle: null }),
    row("ctx_b", "ctx_a", "ctx_b", "working"),
  ];
  const r = await (await plugin()).whoami(
    { env: { ORCA_TERMINAL_HANDLE: "structworker_1" } },
    fakeCtx([listAnswer(rows)]),
  );
  assert.equal(r.ok, true);
  assert.equal(r.ref.id, "ctx_a");
});

test("plan:HO-3-6 a worker never handed on sends and releases as before", async () => {
  const send = fakeCtx([
    show("ctx_a"),
    { match: "orca orchestration send --to dispatch:ctx_a " },
  ]);
  assert.deepEqual(
    await (await plugin()).send({ ref: WORKER, text: TEXT }, send),
    { ok: true },
  );
  const rel = fakeCtx([
    show("ctx_a"),
    { match: "orca orchestration worker-stop --dispatch ctx_a --json" },
    { match: "orca orchestration worker-release --dispatch ctx_a --json" },
  ]);
  assert.deepEqual(
    await (await plugin()).release(
      { ref: WORKER, children: "stop", worktree: "keep" },
      rel,
    ),
    { ok: true },
  );
  const listed = await (await plugin()).list(
    {},
    fakeCtx([listAnswer([row("ctx_a", "ctx_a", "ctx_a", "working")])]),
  );
  assert.equal(listed.sessions[0].ref.id, "ctx_a");
});

/**
 * Runs the fake orca once, with its state under `home`.
 * @param {string} home @param {string[]} args
 */
async function orca(home, args) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !k.startsWith("ORCA_")),
  );
  try {
    const pending = run(process.execPath, [FAKE, ...args], {
      env: { ...env, HOME: home, USERPROFILE: home },
    });
    pending.child.stdin?.end();
    return JSON.parse((await pending).stdout);
  } catch (err) {
    return JSON.parse(/** @type {any} */ (err).stdout);
  }
}

test("plan:HO-3-7 the fake orca forks a settled dispatch, delivers in place to an unsettled one, and ignores release of a superseded one", async (t) => {
  const { rootDir } = await createTempFolders({ t, prefix: "px-ho3-" });
  const home = fs.realpathSync(rootDir);
  const start = await orca(home, [
    "orchestration",
    "worker-start",
    "--from",
    HANDLE,
    "--display-name",
    "w",
    "--json",
  ]);
  const a = start.result.dispatchId;
  const send = () =>
    orca(home, [
      "orchestration",
      "send",
      "--to",
      `dispatch:${a}`,
      "--body",
      "x",
      "--json",
    ]);
  const shown = (/** @type {string} */ id) =>
    orca(home, ["orchestration", "worker-show", "--dispatch", id, "--json"]);

  assert.equal((await send()).result.delivery, "queued");
  assert.equal((await shown(a)).result.handedOnTo, null);

  const statePath = path.join(home, "fake-orca", "state.json");
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  state.workers[a].state = "succeeded";
  fs.writeFileSync(statePath, JSON.stringify(state));
  assert.equal((await send()).result.delivery, "follow_up");
  const b = (await shown(a)).result.handedOnTo;
  assert.ok(b && b !== a);

  /** @type {any[]} */
  const workers = [];
  let cursor = "0";
  while (cursor) {
    const page = await orca(home, [
      "orchestration",
      "worker-list",
      "--cursor",
      cursor,
      "--json",
      "--full",
    ]);
    workers.push(...page.result.workers);
    cursor = page.result.page.nextCursor;
  }
  const mine = workers.filter(
    (/** @type {any} */ w) => w.resource.originDispatchId === a,
  );
  assert.deepEqual(
    mine
      .map((/** @type {any} */ w) => [w.dispatchId, w.resource.ownerDispatchId])
      .sort(),
    [
      [a, b],
      [b, b],
    ].sort(),
  );

  const stale = await orca(home, [
    "orchestration",
    "worker-release",
    "--dispatch",
    a,
    "--json",
  ]);
  assert.equal(stale.result.reason, "ownership_transferred");
  assert.equal(stale.result.processAction, "none");
  assert.notEqual((await shown(b)).result.terminalState, "released");

  await orca(home, [
    "orchestration",
    "worker-release",
    "--dispatch",
    b,
    "--json",
  ]);
  assert.equal((await shown(b)).result.terminalState, "released");
  assert.equal((await shown(a)).result.liveness, "exited");
});

test("plan:HO-3-8 the fake orca shows a turn as working in one worker-list, however late, then as done", async (t) => {
  const { rootDir } = await createTempFolders({ t, prefix: "px-ho3-" });
  const home = fs.realpathSync(rootDir);
  const start = await orca(home, [
    "orchestration",
    "worker-start",
    "--from",
    HANDLE,
    "--json",
  ]);
  const { dispatchId, runId } = start.result;
  const listed = async () => {
    const page = await orca(home, [
      "orchestration",
      "worker-list",
      "--run",
      runId,
      "--json",
      "--full",
    ]);
    return page.result.workers.map(
      (/** @type {any} */ w) => w.projection.stage.activity,
    );
  };
  assert.deepEqual(await listed(), ["working"]);
  assert.deepEqual(await listed(), ["done"]);
  await orca(home, [
    "orchestration",
    "send",
    "--to",
    `dispatch:${dispatchId}`,
    "--body",
    "x",
    "--json",
  ]);
  assert.deepEqual(await listed(), ["working"]);
  assert.deepEqual(await listed(), ["done"]);
});
