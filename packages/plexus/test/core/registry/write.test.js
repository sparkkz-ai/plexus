import assert from "node:assert/strict";
import test from "node:test";
import { CommandError } from "../../../src/core/registry/index.js";
import { CARD, example, openWriteHarness } from "../store/write/harness.js";
import { exampleInput, openInvokeHarness, TEST_TIMEOUT_MS } from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };

/**
 * The store, the write path and `invoke` over them.
 * @param {import("node:test").TestContext} t
 */
async function open(t) {
  const w = await openWriteHarness(t);
  const h = await openInvokeHarness(t, {
    state: w.state,
    writePath: w.wp,
    clock: w.clock,
  });
  return { w, h };
}

/**
 * A test-only `job.move` handler: moving to `done` needs an outcome, refused
 * in step 1 of the write path (`check`) or, with `late`, in step 4 after the
 * card was written.
 * @param {import("../store/write/harness.js").WriteHarness} w
 * @param {{ late?: boolean }} [opts]
 */
function moveHandler(w, opts = {}) {
  /** @param {any} args @param {any} ctx */
  return (args, ctx) =>
    ctx.write({
      job: args.id,
      detail: args.status,
      check() {
        if (!opts.late && args.status === "done" && !args.outcome) {
          throw new CommandError(
            "invalid",
            `Job ${args.id} needs an outcome to move to done.`,
          );
        }
      },
      /** @param {any} docs */
      async documents(docs) {
        await docs.setSection(w.abs(CARD), "Job card", "Where I am", "Moved.");
      },
      /** @param {any} tx */
      rows(tx) {
        tx.db
          .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
          .run(`test:move:${args.status}`, args.status);
        if (opts.late && args.status === "done" && !args.outcome) {
          throw new CommandError(
            "invalid",
            `Job ${args.id} needs an outcome to move to done.`,
          );
        }
        return {
          result: { id: args.id, status: args.status },
          events: [
            {
              type: "job.status",
              actor: ctx.actor,
              job: args.id,
              data: { from: "active", to: args.status },
            },
          ],
        };
      },
    });
}

test("api:R4", OPTS, async (t) => {
  for (const late of [false, true]) {
    const { w, h } = await open(t);
    h.handlers["job.move"] = moveHandler(w, { late });
    const subjects = await w.subjects();
    const rev = h.rev();

    const res = await h.call("job.move", { id: "node22", status: "done" });
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error.code, "invalid");
    assert.equal(res.error.command, "job.move");

    await w.fire();
    await w.wp.flush();
    assert.equal(h.events(), 0);
    assert.equal(h.rev(), rev);
    assert.deepEqual(await w.subjects(), subjects);
    assert.equal(await w.status(), "");
    assert.equal(await w.read(CARD), await example(CARD));
    assert.equal(w.all("SELECT * FROM meta WHERE key LIKE 'test:%'").length, 0);
  }
});

test(
  "plan:RG-1a-11 steps 6 to 9 run through the write path",
  OPTS,
  async (t) => {
    const { w, h } = await open(t);
    h.handlers["job.move"] = moveHandler(w);
    const subjects = await w.subjects();
    assert.equal(h.rev(), 0);

    // A failing git commit in step 8 never fails the call.
    w.inject.failCommits = 1;
    const input = exampleInput("job.move");
    const res = await h.call("job.move", input, "orch");
    // Step 9: the reply, with the global rev of the committed transaction.
    assert.deepEqual(res, {
      ok: true,
      result: { id: "node22", status: input.status },
      rev: 1,
    });
    assert.equal(h.rev(), 1);
    // Step 7: the event is in the same transaction, with the caller's actor.
    const events = w.all("SELECT type, actor, job FROM events");
    assert.deepEqual(
      events.map((e) => ({ ...e })),
      [
        {
          type: "job.status",
          actor: `session:${h.sessions.orch}`,
          job: "node22",
        },
      ],
    );
    assert.match(/** @type {string} */ (await w.read(CARD)), /Moved\./);
    // Step 8 is deferred: nothing is committed when the reply is returned.
    assert.deepEqual(await w.subjects(), subjects);
    assert.equal(w.timers.length, 1);

    await w.fire();
    assert.deepEqual(await w.subjects(), subjects);
    assert.ok(w.logged.some((l) => /git commit failed/.test(l.message)));

    // The next command's commit carries the failed paths.
    const again = await h.call(
      "job.move",
      { ...input, status: "active" },
      "user",
    );
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.equal(again.rev, h.rev());
    await w.fire();
    assert.equal((await w.subjects()).length, subjects.length + 1);
    assert.equal(await w.status(), "");
  },
);

test(
  "plan:RG-1a-14 a write by the agent file token has no actor and fails internal",
  OPTS,
  async (t) => {
    const { w, h } = await open(t);
    /** @type {unknown[]} */
    const actors = [];
    h.handlers["job.log"] = (
      /** @type {any} */ args,
      /** @type {any} */ ctx,
    ) => {
      actors.push(ctx.actor);
      return ctx.write({
        job: args.id,
        rows: () => ({
          events: [
            {
              type: "job.log",
              actor: ctx.actor,
              job: args.id,
              data: { text: args.text },
            },
          ],
        }),
      });
    };
    const subjects = await w.subjects();
    const res = await h.call("job.log", exampleInput("job.log"), "agent");
    assert.equal(res.ok, false, JSON.stringify(res));
    assert.equal(res.error.code, "internal");
    assert.ok(h.logged.some((l) => /no event actor/.test(l.message)));
    await w.fire();
    assert.equal(h.events(), 0);
    assert.deepEqual(await w.subjects(), subjects);

    // The same handler with a session token or the user credential writes.
    for (const who of /** @type {const} */ (["worker", "user"])) {
      const ok = await h.call("job.log", exampleInput("job.log"), who);
      assert.equal(ok.ok, true, JSON.stringify(ok));
    }
    assert.deepEqual(actors, [null, `session:${h.sessions.worker}`, "user"]);
    assert.deepEqual(
      w.all("SELECT actor FROM events ORDER BY seq").map((r) => r.actor),
      [`session:${h.sessions.worker}`, "user"],
    );
  },
);
