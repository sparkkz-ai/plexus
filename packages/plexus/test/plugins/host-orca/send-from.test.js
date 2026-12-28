// FU-8: host-orca send to a session that is no Orca worker. A terminal is
// named as the sender too, so Orca does not guess a pane (SCR-065). A chat
// gets a chat message, as Orca refuses mail that names a chat as its sender.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlugin } from "../../../plugins/host-orca/src/plugin.js";

const TEXT = "Plexus: 2 new messages. Run `plexus mail read`.";

/** A ctx that answers every call with a sent receipt and records argv. */
function fakeCtx() {
  /** @type {string[][]} */
  const calls = [];
  return {
    calls,
    log: { info() {}, warn() {}, error() {} },
    /** @param {string[]} argv */
    async exec(argv) {
      calls.push(argv);
      return {
        exit: 0,
        stdout: JSON.stringify({ ok: true, result: { messageId: "m1" } }),
        stderr: "",
      };
    },
  };
}

async function plugin() {
  const p = createPlugin({ env: {} });
  await p.init({ config: {} });
  return p;
}

const CHAT = {
  host: "orca",
  id: "4e2c",
  name: "4e2c",
  data: { kind: "chat", handle: "orca_session_id:4e2c" },
};

test("plan:FU-8-1 send to a chat that is no worker sends it a chat message and names no sender", async () => {
  const p = await plugin();
  const ctx = fakeCtx();
  assert.deepEqual(await p.send({ ref: CHAT, text: TEXT }, ctx), { ok: true });
  const id = "orca_session_id:4e2c";
  assert.deepEqual(ctx.calls, [
    ["orca", "agent", "show", "--id", id, "--json"],
    ["orca", "agent", "send", "--id", id, "--text", TEXT, "--json"],
  ]);
});

test("plan:FU-8-3 a chat that is closed is not_found, and one Orca cannot show returns Orca's error; neither is sent mail", async () => {
  const p = await plugin();
  const answer = (/** @type {any} */ body, exit = 0) => {
    const ctx = fakeCtx();
    ctx.exec = async (argv) => {
      ctx.calls.push(argv);
      return { exit, stdout: JSON.stringify(body), stderr: "" };
    };
    return ctx;
  };
  const closed = answer({ ok: true, result: { kind: "chat", places: [] } });
  const gone = await p.send({ ref: CHAT, text: TEXT }, closed);
  assert.equal(gone.code, "not_found");
  assert.equal(closed.calls.length, 1);

  const broken = answer(
    { ok: false, error: { code: "runtime_error", message: "no answer" } },
    1,
  );
  const failed = await p.send({ ref: CHAT, text: TEXT }, broken);
  assert.equal(failed.ok, false);
  assert.match(failed.reason, /no answer/);
  assert.equal("fallback" in failed, false);
  assert.equal(broken.calls.length, 1);
});

test("plan:FU-8-2 send to a whoami terminal ref skips worker-show and sends --to and --from its handle", async () => {
  const p = await plugin();
  const ctx = fakeCtx();
  const ref = {
    host: "orca",
    id: "term_f7fe",
    name: "term_f7fe",
    data: { kind: "terminal", handle: "term_f7fe", run: "run_41" },
  };
  assert.deepEqual(await p.send({ ref, text: TEXT }, ctx), { ok: true });
  assert.deepEqual(ctx.calls, [
    [
      "orca",
      "orchestration",
      "send",
      "--to",
      "term_f7fe",
      "--type",
      "status",
      "--subject",
      "Plexus",
      "--body",
      TEXT,
      "--run",
      "run_41",
      "--from",
      "term_f7fe",
      "--json",
    ],
  ]);
});
