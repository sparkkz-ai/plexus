import assert from "node:assert/strict";
import test from "node:test";
import { contentSha256 } from "../../../src/core/jcs/index.js";
import { isoWithOffset, snapshotPath } from "../../../src/core/render/index.js";
import {
  parseDocument,
  renderDocument,
} from "../../../src/core/store/documents/index.js";
import { ACTION, allEventRows } from "../events/helpers.js";
import { example, openCardHarness } from "./card-helpers.js";

const EXAMPLE = "actions/2027-03/01JQ9C4RXT5N7Q2M8W0B3D6F9H.md";
const DRAFTER = "session:01JQ8M2Z7VK3R9TX5B2N4H6CDE";
const ms = (/** @type {string} */ iso) => Date.parse(iso);

const TARGET = {
  repo: "example-org/app",
  head: "feature/node22",
  base: "main",
};
const CONTENT = {
  title: "Upgrade the build to Node 22",
  body: "Upgrades the build and CI images to Node 22.\n\nKeeps Node 20 in the CI matrix for one more release.\n",
  draft: false,
};

/**
 * Inserts an `actions` row and its log rows.
 * @param {Awaited<ReturnType<typeof openCardHarness>>} h
 * @param {Record<string, any>} row
 * @param {{ at: string, from?: string, to: string, actor: string, note?: string }[]} log
 */
async function insertAction(h, row, log) {
  /** @type {Record<string, any>} */
  const full = {
    id: ACTION,
    job: "node22",
    integration: "github",
    action: "pr.create",
    target: TARGET,
    content: CONTENT,
    summary: "Open the PR for the Node 22 upgrade",
    drafted_by: DRAFTER,
    created_at: ms("2027-03-03T10:38:02Z"),
    attempts: 0,
    ...row,
  };
  const sha = contentSha256({
    integration: full.integration,
    action: full.action,
    target: full.target,
    content: full.content,
  });
  const json = (/** @type {unknown} */ v) =>
    v === undefined || v === null ? null : JSON.stringify(v);
  await h.state.writeTransaction((tx) => {
    tx.db
      .prepare(
        `INSERT INTO actions (id, job, integration, action, target, content, summary, state, policy, awaiting, chat_approval, reviewer, content_sha256, drafted_by, created_at, updated_at, submitted_at, sent_at, approval, rejection, result, error, attempts, snapshot_path)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        full.id,
        full.job,
        full.integration,
        full.action,
        JSON.stringify(full.target),
        JSON.stringify(full.content),
        full.summary,
        full.state,
        full.policy ?? null,
        full.awaiting ?? null,
        full.chat_approval ? 1 : 0,
        full.reviewer ?? null,
        sha,
        full.drafted_by,
        full.created_at,
        full.created_at,
        full.submitted_at ?? null,
        full.sent_at ?? null,
        json(full.approval),
        json(full.rejection),
        json(full.result),
        json(full.error),
        full.attempts,
        `actions/2027-03/${full.id}.md`,
      );
    for (const entry of log) {
      tx.db
        .prepare(
          "INSERT INTO actions_log (action_id, at, from_state, to_state, actor, data) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run(
          full.id,
          ms(entry.at),
          entry.from ?? null,
          entry.to,
          entry.actor,
          JSON.stringify(entry.note ? { note: entry.note } : {}),
        );
    }
  });
  return sha;
}

const SENT_LOG = [
  { at: "2027-03-03T10:38:02Z", to: "draft", actor: DRAFTER },
  {
    at: "2027-03-03T10:39:40Z",
    from: "draft",
    to: "submitted",
    actor: DRAFTER,
  },
  {
    at: "2027-03-03T10:45:12Z",
    from: "submitted",
    to: "sending",
    actor: "user",
  },
  { at: "2027-03-03T10:45:13Z", from: "sending", to: "sent", actor: "server" },
];

/** @param {Awaited<ReturnType<typeof openCardHarness>>} h */
async function insertSentExample(h) {
  return insertAction(
    h,
    {
      state: "sent",
      policy: "ask",
      submitted_at: ms("2027-03-03T10:39:40Z"),
      sent_at: ms("2027-03-03T10:45:13Z"),
      approval: {
        by: "user",
        via: "tray",
        at: ms("2027-03-03T10:45:12Z"),
        content_sha256:
          "c0551228c2e5d9d29185dad57a89361b6578314760ee4064663710fad13468b3",
      },
      result: { url: "https://github.com/example-org/app/pull/413" },
      attempts: 1,
    },
    SENT_LOG,
  );
}

/**
 * @param {Awaited<ReturnType<typeof openCardHarness>>} h
 * @param {string} to
 * @param {string | null} from
 */
function stateEvent(h, to, from, extra = {}) {
  return h.event({
    type: "action.state",
    job: "node22",
    data: {
      action_id: ACTION,
      integration: "github",
      action: "pr.create",
      from,
      to,
      ...extra,
    },
  });
}

test("data:snapshot-example renders the action example", async (t) => {
  const h = await openCardHarness(t);
  const sha = await insertSentExample(h);
  const text = await example(EXAMPLE);
  const expected = parseDocument(text, "Action snapshot");
  assert.equal(sha, expected.frontMatter?.content_sha256);
  await stateEvent(h, "sent", "sending", {
    url: "https://github.com/example-org/app/pull/413",
  });
  await h.runner.run();
  const written = String(await h.read(EXAMPLE));
  const doc = parseDocument(written, "Action snapshot");
  assert.deepEqual(doc.frontMatter, expected.frontMatter);
  assert.equal(doc.preamble, expected.preamble);
  // Byte for byte with the example as the serialiser writes it (SCR-006
  // moves the example's two over-long flow mappings to block style).
  assert.equal(written, renderDocument(expected, "Action snapshot"));
});

test("data:snapshot-path is the creation month in UTC", () => {
  // 23:30 UTC on 31 March is 1 April in Auckland; the folder stays 2027-03.
  assert.equal(
    snapshotPath(ACTION, ms("2027-03-31T23:30:00Z")),
    `actions/2027-03/${ACTION}.md`,
  );
});

test("data:snapshot-times use the timezone offset", async (t) => {
  assert.equal(
    isoWithOffset(ms("2027-03-03T10:38:02.900Z"), "Pacific/Auckland"),
    "2027-03-03T23:38:02+13:00",
  );
  assert.equal(
    isoWithOffset(ms("2027-03-03T10:38:02Z"), "America/St_Johns"),
    "2027-03-03T07:08:02-03:30",
  );
  assert.equal(
    isoWithOffset(ms("2027-03-03T10:38:02Z"), "UTC"),
    "2027-03-03T10:38:02+00:00",
  );
  const h = await openCardHarness(t, { timezone: "Pacific/Auckland" });
  await insertSentExample(h);
  await h.renderers.snapshots.writeSnapshot(ACTION);
  const fm = /** @type {Record<string, any>} */ (
    parseDocument(String(await h.read(EXAMPLE)), "Action snapshot").frontMatter
  );
  assert.equal(fm.created, "2027-03-03T23:38:02+13:00");
  assert.equal(fm.approval.at, "2027-03-03T23:45:12+13:00");
});

test("data:snapshot-string-content is the body verbatim", async (t) => {
  const h = await openCardHarness(t);
  const content = "Thanks, merged.\n\n> quoted\n";
  await insertAction(
    h,
    {
      state: "submitted",
      policy: "review",
      awaiting: "reviewer",
      reviewer: "careful",
      chat_approval: true,
      action: "comment.create",
      content,
      submitted_at: ms("2027-03-03T10:39:40Z"),
    },
    SENT_LOG.slice(0, 2),
  );
  await stateEvent(h, "submitted", "draft", {
    policy: "review",
    awaiting: "reviewer",
  });
  await h.runner.run();
  const text = String(await h.read(EXAMPLE));
  assert.ok(text.endsWith(`---\n${content}`), text);
  const fm = /** @type {Record<string, any>} */ (
    parseDocument(text, "Action snapshot").frontMatter
  );
  assert.equal(fm.awaiting, "reviewer");
  assert.equal(fm.reviewer, "careful");
  assert.equal(fm.chat_approval, true);
  assert.equal(fm.approval, null);
  assert.equal(fm.content_sha256.length, 64);
});

test("data:snapshot-json-content is fenced, two-space, keys sorted", async (t) => {
  const h = await openCardHarness(t);
  await insertAction(
    h,
    {
      state: "rejected",
      policy: "ask",
      content: { z: [{ b: 1, a: 2 }], a: { y: true, x: null } },
      submitted_at: ms("2027-03-03T10:39:40Z"),
      rejection: {
        by: "user",
        at: ms("2027-03-03T10:50:00Z"),
        note: "not yet",
      },
    },
    [
      ...SENT_LOG.slice(0, 2),
      {
        at: "2027-03-03T10:50:00Z",
        from: "submitted",
        to: "rejected",
        actor: "user",
        note: "not yet",
      },
    ],
  );
  await stateEvent(h, "rejected", "submitted");
  await h.runner.run();
  const text = String(await h.read(EXAMPLE));
  const body = text.slice(text.lastIndexOf("---\n") + 4);
  assert.equal(
    body,
    '```json\n{\n  "a": {\n    "x": null,\n    "y": true\n  },\n  "z": [\n    {\n      "a": 2,\n      "b": 1\n    }\n  ]\n}\n```\n',
  );
  const fm = /** @type {Record<string, any>} */ (
    parseDocument(text, "Action snapshot").frontMatter
  );
  assert.deepEqual(fm.rejection, {
    by: "user",
    at: "2027-03-03T10:50:00+00:00",
    note: "not yet",
  });
  assert.deepEqual(fm.log[2], {
    at: "2027-03-03T10:50:00+00:00",
    from: "submitted",
    to: "rejected",
    actor: "user",
    note: "not yet",
  });
  assert.equal("awaiting" in fm, false);
  assert.equal("chat_approval" in fm, false);
});

test("data:snapshot-rewritten-whole after every state change", async (t) => {
  const h = await openCardHarness(t);
  await insertAction(
    h,
    {
      state: "submitted",
      policy: "ask",
      awaiting: "user",
      submitted_at: ms("2027-03-03T10:39:40Z"),
    },
    SENT_LOG.slice(0, 2),
  );
  await stateEvent(h, "submitted", "draft", {
    policy: "ask",
    awaiting: "user",
  });
  await h.runner.run();
  assert.match(String(await h.read(EXAMPLE)), /\nstate: submitted\n/);

  // A hand edit is replaced; the next state comes from the rows.
  await h.put(EXAMPLE, "edited by hand\n");
  await h.exec(
    `UPDATE actions SET state = 'failed', awaiting = NULL, attempts = 1, error = ? WHERE id = ?`,
    JSON.stringify({ code: "timeout", reason: "no answer" }),
    ACTION,
  );
  await h.exec(
    "INSERT INTO actions_log (action_id, at, from_state, to_state, actor) VALUES (?, ?, 'submitted', 'failed', 'server')",
    ACTION,
    ms("2027-03-03T10:46:00Z"),
  );
  await stateEvent(h, "failed", "submitted", {
    error: { code: "timeout", reason: "no answer" },
  });
  await h.runner.run();
  const fm = /** @type {Record<string, any>} */ (
    parseDocument(String(await h.read(EXAMPLE)), "Action snapshot").frontMatter
  );
  assert.equal(fm.state, "failed");
  assert.deepEqual(fm.error, { code: "timeout", reason: "no answer" });
  assert.equal(fm.attempts, 1);
  assert.equal(fm.log.length, 3);
  assert.equal("awaiting" in fm, false);
});

test("data:snapshot-state-events without a journal line are rendered when handed over", async (t) => {
  const h = await openCardHarness(t);
  await insertSentExample(h);
  await h.exec(
    "UPDATE actions SET state = 'sending', sent_at = NULL, result = NULL WHERE id = ?",
    ACTION,
  );
  // submitted -> sending has no card Log or journal line, but the snapshot
  // renderer uses it, so it is inserted rendered = 0 and the runner hands it
  // over (state.md 3, steps 3 and 4).
  const ev = await stateEvent(h, "sending", "submitted");
  assert.equal(ev.rendered, 0);
  assert.equal(h.renderers.snapshots.applies(ev), true);
  await h.runner.run();
  assert.equal(allEventRows(h.state)[0].rendered, 1);
  const fm = /** @type {Record<string, any>} */ (
    parseDocument(String(await h.read(EXAMPLE)), "Action snapshot").frontMatter
  );
  assert.equal(fm.state, "sending");
});

test("data:snapshot-repair rewrites every snapshot that differs from its rows", async (t) => {
  const h = await openCardHarness(t);
  await insertSentExample(h);
  await h.renderers.snapshots.writeSnapshot(ACTION);
  const good = await h.read(EXAMPLE);
  assert.deepEqual(await h.renderers.snapshots.repairSnapshots(), []);
  await h.put(EXAMPLE, String(good).replace("attempts: 1", "attempts: 7"));
  assert.deepEqual(await h.renderers.snapshots.repairSnapshots(), [
    h.abs(EXAMPLE),
  ]);
  assert.equal(await h.read(EXAMPLE), good);
});

test("data:render-invalid-snapshot-holds-only-its-action", async (t) => {
  const h = await openCardHarness(t);
  const BAD = "01JQ9C4RXT5N7Q2M8W0B3D6F9J";
  const BAD_FILE = `actions/2027-03/${BAD}.md`;
  await insertSentExample(h);
  // A summary the schema refuses (one line only), so BAD's snapshot fails
  // validation with `invalid`.
  await insertAction(
    h,
    {
      id: BAD,
      state: "submitted",
      policy: "ask",
      awaiting: "user",
      summary: "two\nlines",
      submitted_at: ms("2027-03-03T10:39:40Z"),
    },
    SENT_LOG.slice(0, 2),
  );
  const badEvent = (/** @type {string} */ to, /** @type {string} */ from) =>
    h.event({
      type: "action.state",
      job: "node22",
      data: {
        action_id: BAD,
        integration: "github",
        action: "pr.create",
        from,
        to,
        ...(to === "submitted" ? { policy: "ask", awaiting: "user" } : {}),
      },
    });
  await badEvent("draft", /** @type {any} */ (null));
  await stateEvent(h, "submitted", "draft", {
    policy: "ask",
    awaiting: "user",
  });
  await badEvent("submitted", "draft");
  await stateEvent(h, "sending", "submitted");
  await stateEvent(h, "sent", "sending", {
    url: "https://github.com/example-org/app/pull/413",
  });
  const unrendered = () =>
    allEventRows(h.state)
      .filter((r) => r.rendered === 0)
      .map((r) => [JSON.parse(r.data).action_id, JSON.parse(r.data).to]);

  await h.runner.run();
  const journal = await h.read("journal/2027-03-03.md");
  await h.runner.run();
  assert.notEqual(await h.read(EXAMPLE), null);
  assert.equal(await h.read(BAD_FILE), null);
  // Each journal line once: submitted for both actions, and sent.
  assert.equal(String(journal).split("\n").filter(Boolean).length, 4);
  assert.equal(await h.read("journal/2027-03-03.md"), journal);
  assert.deepEqual(unrendered(), [
    [BAD, "draft"],
    [BAD, "submitted"],
  ]);

  await h.exec("UPDATE actions SET summary = 'fixed' WHERE id = ?", BAD);
  await h.runner.run();
  const fm = /** @type {Record<string, any>} */ (
    parseDocument(String(await h.read(BAD_FILE)), "Action snapshot").frontMatter
  );
  assert.equal(fm.summary, "fixed");
  assert.equal(fm.state, "submitted");
  assert.equal(await h.read("journal/2027-03-03.md"), journal);
  assert.deepEqual(unrendered(), []);
});
