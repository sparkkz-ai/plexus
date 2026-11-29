// FU-8: host-orca send to a session the user opened names that session as
// the sender, so Orca does not guess a pane (SCR-065; plugin/host.md 6).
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

test("plan:FU-8-1 send to a whoami chat ref skips worker-show and sends --to and --from its handle", async () => {
  const p = await plugin();
  const ctx = fakeCtx();
  const ref = {
    host: "orca",
    id: "4e2c",
    name: "4e2c",
    data: { kind: "chat", handle: "orca_session_id:4e2c" },
  };
  assert.deepEqual(await p.send({ ref, text: TEXT }, ctx), { ok: true });
  assert.deepEqual(ctx.calls, [
    [
      "orca",
      "orchestration",
      "send",
      "--to",
      "orca_session_id:4e2c",
      "--type",
      "status",
      "--subject",
      "Plexus",
      "--body",
      TEXT,
      "--from",
      "orca_session_id:4e2c",
      "--json",
    ],
  ]);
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
