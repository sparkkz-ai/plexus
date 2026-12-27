// After a poll, review jobs whose pull request was merged or closed are
// finished; nothing else is.

import assert from "node:assert/strict";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createMemorySecretStore } from "../../helpers/index.js";
import {
  FIXTURES,
  openServerHarness,
  TEST_TIMEOUT_MS,
  USER_TOKEN,
  waitFor,
} from "./harness.js";

const ID = "integration-pollfake";

test("iter:REVIEW-MERGED a poll finishes the reviews whose pull request was merged or closed, once, and leaves other work alone", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openServerHarness(t);
  const { port } = await h.start({
    secrets: createMemorySecretStore(),
    plugins: [
      {
        id: ID,
        interface: "integration",
        dir: FIXTURES,
        entry: { node: "poll-plugin.js" },
        capabilities: { poll: true },
      },
    ],
  });
  /** @param {string} name @param {Record<string, unknown>} args */
  const call = async (name, args) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/cmd/${name}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${USER_TOKEN}`,
        "X-Plexus-Client": "other",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
    });
    const body = /** @type {any} */ (await res.json());
    assert.equal(body.ok, true, `${name}: ${JSON.stringify(body)}`);
    return body.result;
  };
  const pr = (/** @type {number} */ n, role = "primary") => ({
    system: "pollfake",
    kind: "pr",
    id: `example-org/app#${n}`,
    role,
  });
  /** @param {string} id @param {string} type @param {any[]} refs */
  const make = (id, type, refs) =>
    call("job.create", { id, title: `Job ${id}`, type, refs });
  const shown = async (/** @type {string} */ id) => {
    const { status, outcome } = await call("job.show", { id });
    return outcome ? `${status} ${outcome}` : status;
  };
  const entry = async () =>
    (await call("schedule.list", {})).schedules.find(
      (/** @type {any} */ e) => e.id === `poll:${ID}`,
    );
  /** Polls and waits until it has ended. */
  const poll = async () => {
    h.clock.advance(60_000);
    const last = (await entry()).last_run;
    await call("schedule.run", { id: `poll:${ID}` });
    await waitFor(async () => {
      const now = await entry();
      return now.last_run !== last && !now.running && now.last_exit !== null;
    }, "the poll to end");
    assert.equal((await entry()).last_exit, "ok");
  };

  await make("merged", "review", [pr(1)]);
  await make("closed", "review", [pr(2)]);
  await make("open", "review", [pr(3)]);
  await make("linked", "review", [pr(1, "related")]);
  await make("either", "review", [pr(1, "related"), pr(3, "related")]);
  await make("mine", "task", [pr(1)]);
  await make("busy", "review", [pr(1)]);
  // Closed before the harness removes the folder.
  const db = new DatabaseSync(path.join(h.dataDir, ".plexus", "state.db"));
  db.prepare(
    `INSERT INTO sessions (id, role, job, name, host, runtime, report_to, credential, token_sha256, state, created_at)
     VALUES (?, 'job_orchestrator', 'busy', 'w', 'host-fake', 'runtime-fake', 'user', 'agent', ?, 'live', 1)`,
  ).run("01JQ9D0000000000000000000A", "0".repeat(64));

  await poll();
  assert.deepEqual(
    {
      merged: await shown("merged"),
      closed: await shown("closed"),
      open: await shown("open"),
      linked: await shown("linked"),
      either: await shown("either"),
      mine: await shown("mine"),
      busy: await shown("busy"),
    },
    {
      merged: "done completed",
      closed: "done cancelled",
      open: "todo",
      linked: "done completed",
      either: "todo",
      mine: "todo",
      busy: "todo",
    },
  );
  const { actor } = /** @type {any} */ (
    db
      .prepare(
        "SELECT actor FROM events WHERE job = 'merged' AND type = 'job.status'",
      )
      .get()
  );
  db.close();
  assert.equal(actor, `schedule:poll:${ID}`);

  // Brought back by the user, it stays.
  await call("job.move", { id: "merged", status: "todo" });
  await poll();
  assert.equal(await shown("merged"), "todo");
});
