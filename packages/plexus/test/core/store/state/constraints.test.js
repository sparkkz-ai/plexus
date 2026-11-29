import assert from "node:assert/strict";
import test from "node:test";
import { openStateDb } from "../../../../src/core/store/state/index.js";
import { id, openTempStateDb } from "./helpers.js";

// Every SQL CHECK case from spec/tools/check-data.mjs, run through the
// module's write transaction. A rejected case must roll back and leave the
// queue usable for the next case.

/**
 * @param {any} state
 * @param {string} sql
 * @param {any[]} [args]
 * @returns {Promise<boolean>}
 */
async function tries(state, sql, args = []) {
  try {
    await state.writeTransaction((/** @type {any} */ tx) => {
      tx.db.prepare(sql).run(...args);
    });
    return true;
  } catch {
    return false;
  }
}

const MSG =
  "INSERT INTO messages (id, mailbox, kind, from_actor, reply_to, created_at, resolved_at) VALUES (?,?,?,?,?,?,?)";
const SES =
  "INSERT INTO sessions (id, role, job, run, name, host, runtime, credential, token_sha256, reviewer, action_id, state, created_at, report_to) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'user')";
const ACT =
  "INSERT INTO actions (id, integration, action, target, content, summary, state, policy, awaiting, content_sha256, drafted_by, created_at, updated_at, submitted_at, snapshot_path) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)";
const PR =
  "INSERT INTO proposals (id, job, run, name, path, session, reason, tier, files, state, created_at, decided_at, decision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)";

test("data:DS-4-check-01 messages CHECK cases", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  assert.equal(
    await tries(state, MSG, [
      id(1),
      "role:orchestrator",
      "chat",
      "user",
      null,
      1,
      null,
    ]),
    true,
    "message to role:orchestrator accepted",
  );
  assert.equal(
    await tries(state, MSG, [
      id(2),
      "role:job_orchestrator:node22",
      "notice",
      "server",
      null,
      1,
      null,
    ]),
    true,
    "message to role:job_orchestrator:node22 accepted",
  );
  assert.equal(
    await tries(state, MSG, [
      id(3),
      "orchestrator",
      "chat",
      "user",
      null,
      1,
      null,
    ]),
    false,
    "message to bare orchestrator rejected",
  );
  assert.equal(
    await tries(state, MSG, [
      id(4),
      "user",
      "feedback",
      "server",
      null,
      1,
      null,
    ]),
    false,
    "message kind feedback rejected",
  );
  assert.equal(
    await tries(state, MSG, [id(5), "user", "answer", "server", null, 1, null]),
    false,
    "answer without reply_to rejected",
  );
  assert.equal(
    await tries(state, MSG, [id(6), "user", "notice", "server", null, 1, 5]),
    false,
    "resolved_at on a non-request rejected",
  );
  const n = /** @type {any} */ (
    state.db.prepare("SELECT count(*) AS n FROM messages").get()
  ).n;
  assert.equal(n, 2, "only accepted messages were written");
});

test("data:DS-4-check-02 sessions CHECK cases", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  const tok = "a".repeat(64);
  assert.equal(
    await tries(
      state,
      `INSERT INTO sessions (id, role, name, host, runtime, credential, token_sha256, state, created_at, report_to) VALUES ('${id(14)}','poll','p','orca','claude-code','agent','${"e".repeat(64)}','live',1,'orchestrator')`,
    ),
    false,
    "session with report_to orchestrator (no role: prefix) rejected",
  );
  assert.equal(
    await tries(state, SES, [
      id(10),
      "worker",
      "node22",
      "3",
      "w",
      "orca",
      "claude-code",
      "agent",
      tok,
      null,
      null,
      "live",
      1,
    ]),
    true,
    "worker session with token accepted",
  );
  assert.equal(
    await tries(state, SES, [
      id(11),
      "worker",
      "node22",
      "3",
      "w",
      "orca",
      "claude-code",
      "agent",
      null,
      null,
      null,
      "live",
      1,
    ]),
    false,
    "session without token rejected",
  );
  assert.equal(
    await tries(state, SES, [
      id(12),
      "poll",
      null,
      null,
      "p",
      "orca",
      "claude-code",
      "agent",
      tok,
      null,
      null,
      "live",
      1,
    ]),
    false,
    "duplicate token rejected",
  );
  assert.equal(
    await tries(state, SES, [
      id(13),
      "reviewer",
      null,
      null,
      "r",
      "orca",
      "claude-code",
      "reviewer",
      "b".repeat(64),
      "code-reviewer",
      id(20),
      "live",
      1,
    ]),
    true,
    "reviewer session accepted",
  );
});

test("data:DS-4-check-03 actions CHECK cases and the actions_log append-only triggers", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  const sha = "c".repeat(64);
  assert.equal(
    await tries(state, ACT, [
      id(20),
      "github",
      "pr.create",
      "{}",
      "{}",
      "s",
      "submitted",
      "ask",
      "user",
      sha,
      "user",
      1,
      1,
      1,
      "actions/x.md",
    ]),
    true,
    "submitted action with awaiting accepted",
  );
  assert.equal(
    await tries(state, ACT, [
      id(21),
      "github",
      "pr.create",
      "{}",
      "{}",
      "s",
      "submitted",
      "ask",
      null,
      sha,
      "user",
      1,
      1,
      1,
      "actions/x.md",
    ]),
    false,
    "submitted action without awaiting rejected",
  );
  assert.equal(
    await tries(state, ACT, [
      id(22),
      "github",
      "pr.create",
      "{}",
      "{}",
      "s",
      "draft",
      null,
      "user",
      sha,
      "user",
      1,
      1,
      null,
      "actions/x.md",
    ]),
    false,
    "draft action with awaiting rejected",
  );

  assert.equal(
    await tries(
      state,
      "INSERT INTO actions_log (action_id, at, from_state, to_state, actor) VALUES (?, ?, ?, ?, ?)",
      [id(20), 1, "draft", "submitted", "user"],
    ),
    true,
    "actions_log insert accepted",
  );
  assert.equal(
    await tries(state, "UPDATE actions_log SET actor = 'x'"),
    false,
    "actions_log update rejected",
  );
  assert.equal(
    await tries(state, "DELETE FROM actions_log"),
    false,
    "actions_log delete rejected",
  );
  const log = /** @type {any} */ (
    state.db.prepare("SELECT actor FROM actions_log").all()
  );
  assert.deepEqual(
    log.map((/** @type {any} */ r) => r.actor),
    ["user"],
  );
});

test("data:DS-4-check-04 proposals CHECK cases", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  const files = JSON.stringify([
    {
      path: "custom/fragments/ci-triage.md",
      sha256: "d".repeat(64),
      base_sha256: null,
    },
  ]);
  assert.equal(
    await tries(state, PR, [
      id(30),
      "node22",
      "3",
      "ci-triage",
      "jobs/node22/runs/3/work/proposals/ci-triage",
      id(10),
      "Add a fragment for CI log triage",
      "custom",
      files,
      "proposed",
      1,
      null,
      null,
    ]),
    true,
    "proposed proposal accepted",
  );
  assert.equal(
    await tries(state, PR, [
      id(31),
      "node22",
      "3",
      "a",
      "p/a",
      id(10),
      "r",
      "custom",
      files,
      "proposed",
      1,
      null,
      '{"by":"user","via":"dashboard"}',
    ]),
    false,
    "proposed with decision rejected",
  );
  assert.equal(
    await tries(state, PR, [
      id(32),
      "node22",
      "3",
      "b",
      "p/b",
      id(10),
      "r",
      "protected",
      files,
      "applied",
      1,
      2,
      '{"by":"policy","via":"auto"}',
    ]),
    false,
    "protected applied by policy rejected",
  );
  assert.equal(
    await tries(state, PR, [
      id(33),
      "node22",
      "3",
      "c",
      "p/c",
      id(10),
      "r",
      "protected",
      files,
      "applied",
      1,
      2,
      '{"by":"user","via":"tray"}',
    ]),
    true,
    "protected applied by user accepted",
  );
  assert.equal(
    await tries(state, PR, [
      id(34),
      "node22",
      "3",
      "d",
      "p/d",
      id(10),
      "r",
      "custom",
      files,
      "applied",
      1,
      2,
      '{"by":"policy","via":"auto"}',
    ]),
    true,
    "custom applied by policy accepted",
  );
  assert.equal(
    await tries(state, PR, [
      id(35),
      "node22",
      "3",
      "e",
      "p/e",
      id(10),
      "r",
      "custom",
      "[]",
      "proposed",
      1,
      null,
      null,
    ]),
    false,
    "proposal with no files rejected",
  );
});

test("data:DS-4-check-05 schedules CHECK cases", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  assert.equal(
    await tries(
      state,
      "INSERT INTO schedules (id, owner, kind, interval_s) VALUES ('digest:x/y','x','digest',60)",
    ),
    false,
    "schedule kind digest rejected",
  );
  assert.equal(
    await tries(
      state,
      "INSERT INTO schedules (id, owner, kind, interval_s) VALUES ('core:retention','core','core',86400)",
    ),
    true,
    "core schedule accepted",
  );
});

test("data:DS-4-check-06 foreign keys are enforced on the module's connection", async (t) => {
  const { state } = await openTempStateDb(t, openStateDb);
  assert.equal(
    await tries(
      state,
      "INSERT INTO deliveries (message_id, attempt, channel, at, outcome) VALUES (?, 1, 'dashboard', 1, 'ok')",
      [id(99)],
    ),
    false,
    "delivery for a missing message rejected",
  );
});
