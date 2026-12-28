import assert from "node:assert/strict";
import test from "node:test";
import { NOT_IMPLEMENTED } from "../../../../src/core/registry/index.js";
import { createHandlers } from "../../../../src/core/server/handlers.js";
import {
  fakePackages,
  fakeSupervisor,
  LOADED,
  openInvokeHarness,
  POLL_SOURCE,
  TEST_TIMEOUT_MS,
} from "../../registry/harness.js";
import { openWriteHarness } from "../../store/write/harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };

const INBOX = [
  "inbox.list",
  "inbox.show",
  "inbox.add",
  "cursor.set",
  "inbox.accept",
  "inbox.dismiss",
  "inbox.restore",
];

const REF = { system: "github", kind: "issue", id: "example-org/app#412" };

/**
 * A `jobs` double: each job write inserts a row into `fake_jobs` inside the
 * command's transaction, then fails with `self.fail` when it is set.
 */
function fakeJobs() {
  /** @type {{ fail: null | { code: string, message: string }, calls: any[] }} */
  const self = { fail: null, calls: [] };
  /**
   * @param {string} op
   * @param {string} id
   * @param {any[]} refs
   * @param {string} actor
   */
  function jobWrite(op, id, refs, actor) {
    self.calls.push({ op, id, refs, actor });
    return {
      rows(/** @type {any} */ tx) {
        tx.db
          .prepare("INSERT INTO fake_jobs (id, op) VALUES (?, ?)")
          .run(id, op);
        if (self.fail) {
          throw Object.assign(new Error(self.fail.message), self.fail);
        }
        return {
          job: {
            id,
            type: "task",
            status: "todo",
            title: "t",
            labels: [],
            refs,
            rank: "a0",
            created: "2027-03-03T10:02:00+00:00",
            updated: "2027-03-03T10:02:00+00:00",
            pending: 0,
            archived: false,
            rev: "1",
          },
          events: [],
        };
      },
    };
  }
  return {
    self,
    jobs: {
      create: (/** @type {any} */ args, /** @type {string} */ actor) =>
        jobWrite("create", args.id, args.refs, actor),
      track: (
        /** @type {string} */ job,
        /** @type {any[]} */ refs,
        /** @type {string} */ actor,
      ) => jobWrite("track", job, refs, actor),
    },
  };
}

/**
 * The write harness, and `invoke` with the inbox handlers `createHandlers`
 * builds over its state.
 * @param {import("node:test").TestContext} t
 * @param {{ isSource?: (source: string) => boolean }} [options]
 */
async function open(t, options = {}) {
  const w = await openWriteHarness(t);
  w.state.db.exec("CREATE TABLE fake_jobs (id TEXT, op TEXT)");
  const fj = fakeJobs();
  const h = await openInvokeHarness(t, {
    state: w.state,
    writePath: w.wp,
    clock: w.clock,
  });
  const table = createHandlers({
    registry: LOADED,
    supervisor: fakeSupervisor({}),
    packages: fakePackages(),
    state: w.state,
    inbox: { isSource: options.isSource, jobs: fj.jobs, timezone: "UTC" },
  });
  for (const name of INBOX) h.handlers[name] = table[name];
  /** @param {string} sql @param {any[]} args @returns {any[]} */
  const all = (sql, ...args) => w.state.db.prepare(sql).all(...args);
  /** @param {string} name @param {any} input @param {any} [who] */
  async function ok(name, input, who = "user") {
    const res = await h.call(name, input, who);
    assert.equal(res.ok, true, `${name}: ${JSON.stringify(res)}`);
    const entry = /** @type {any} */ (LOADED.get(name));
    const errors = LOADED.validateArgs(
      /** @type {any} */ ({ name: `result:${name}`, args: entry.result }),
      res.result,
    );
    assert.deepEqual(errors, [], `${name} result matches its schema`);
    return res.result;
  }
  /**
   * @param {string} name
   * @param {any} input
   * @param {string} code
   * @param {any} [who]
   */
  async function fails(name, input, code, who = "user") {
    const res = await h.call(name, input, who);
    assert.equal(res.ok, false, `${name} should fail: ${JSON.stringify(res)}`);
    assert.equal(res.error.code, code, JSON.stringify(res.error));
    return res.error;
  }
  /** @param {string} [type] */
  const events = (type) =>
    (type
      ? all(
          "SELECT type, actor, job, data FROM events WHERE type = ? ORDER BY seq",
          type,
        )
      : all("SELECT type, actor, job, data FROM events ORDER BY seq")
    ).map((e) => ({ ...e, data: JSON.parse(e.data) }));
  /** @param {Record<string, unknown>} [extra] */
  const add = (extra = {}) =>
    ok("inbox.add", {
      source: POLL_SOURCE,
      key: "C01:1709.1",
      title: "Question about the release",
      ...extra,
    });
  return { w, h, fj, all, ok, fails, events, add };
}

/** @param {any} r */
const ids = (r) => r.items.map((/** @type {any} */ i) => i.id);

test("api:V6", OPTS, async (t) => {
  const { add, all, events } = await open(t);
  const first = await add();
  assert.equal(first.created, true);
  const second = await add();
  assert.equal(second.created, false);
  assert.equal(second.item.id, first.item.id);
  assert.equal(all("SELECT id FROM intake_items").length, 1);
  assert.equal(events("inbox.item").length, 1);
});

test("behaviour:IN-03", OPTS, async (t) => {
  const { add, all, events, h } = await open(t);
  const extra = {
    kind: "mention",
    url: "https://x.test/1",
    body: "Hi",
    refs: [{ ...REF, role: "related" }],
  };
  const first = await add(extra);
  const rev = h.rev();
  const before = all("SELECT * FROM intake_items");
  const again = await add(extra);
  assert.equal(again.created, false);
  assert.deepEqual(all("SELECT * FROM intake_items"), before);
  assert.equal(h.rev(), rev);
  assert.equal(events().length, 1);
  assert.equal(all("SELECT * FROM messages").length, 0);
  assert.deepEqual(again.item, first.item);
});

test("behaviour:IN-04", OPTS, async (t) => {
  const { add, ok, events } = await open(t);
  const { item } = await add();
  await ok("inbox.dismiss", { id: item.id });
  const changed = await add({ title: "Question about the release, edited" });
  assert.equal(changed.created, false);
  assert.equal(changed.item.status, "dismissed");
  assert.equal(changed.item.title, "Question about the release, edited");
  const items = events("inbox.item");
  assert.deepEqual(
    items.map((e) => e.data.change),
    ["seen", "changed"],
  );
  assert.equal(items[1].data.item_id, item.id);
  assert.equal(items[1].data.title, "Question about the release, edited");
});

test("behaviour:IN-05", OPTS, async (t) => {
  const { add, ok, all, events } = await open(t);
  const a = (await add({ key: "a" })).item;
  const b = (await add({ key: "b" })).item;
  const inSet = (/** @type {string} */ id) => ({
    ...all("SELECT in_set, status FROM intake_items WHERE id = ?", id)[0],
  });

  // S reported without a: a leaves the set and stays new.
  const left = await ok("cursor.set", {
    source: POLL_SOURCE,
    cursor: "c1",
    set: ["b"],
  });
  assert.deepEqual(left, { source: POLL_SOURCE, cursor: "c1", left: [a.id] });
  assert.deepEqual(inSet(a.id), { in_set: 0, status: "new" });
  assert.deepEqual(inSet(b.id), { in_set: 1, status: "new" });

  // S omitted: unchanged.
  const omitted = await ok("cursor.set", {
    source: POLL_SOURCE,
    cursor: "c2",
  });
  assert.deepEqual(omitted.left, []);
  assert.deepEqual(inSet(a.id), { in_set: 0, status: "new" });

  // S includes a again.
  await ok("cursor.set", {
    source: POLL_SOURCE,
    cursor: "c3",
    set: ["a", "b"],
  });
  assert.deepEqual(inSet(a.id), { in_set: 1, status: "new" });
  assert.deepEqual(
    events("inbox.item").map((e) => [e.data.item_id, e.data.change]),
    [
      [a.id, "seen"],
      [b.id, "seen"],
      [a.id, "left_set"],
      [a.id, "returned"],
    ],
  );
});

test("behaviour:IN-08", OPTS, async (t) => {
  const { add, ok, all, events, fj } = await open(t);
  const { item } = await add({ refs: [{ ...REF, role: "related" }] });
  const res = await ok("inbox.accept", {
    id: item.id,
    create: { id: "release-question" },
  });
  assert.equal(res.item.status, "accepted");
  assert.equal(res.item.job, "release-question");
  assert.equal(res.job.id, "release-question");
  assert.deepEqual(
    all("SELECT id, op FROM fake_jobs").map((r) => ({ ...r })),
    [{ id: "release-question", op: "create" }],
  );
  const call = fj.self.calls[0];
  assert.equal(call.actor, "user");
  assert.deepEqual(call.refs, [{ ...REF, role: "primary" }]);
  const status = events("inbox.status");
  assert.equal(status.length, 1);
  assert.deepEqual(status[0].data, {
    item_id: item.id,
    from: "new",
    to: "accepted",
    job: "release-question",
  });
});

test(
  "plan:RG-7-1 inbox.add stores a new item keyed by source and key",
  OPTS,
  async (t) => {
    const { add, all, events, ok } = await open(t);
    const res = await add({
      kind: "mention",
      summary: "Short",
      body: "Long text",
      refs: [{ ...REF, role: "related" }],
    });
    assert.equal(res.created, true);
    const item = res.item;
    assert.equal(item.source, POLL_SOURCE);
    assert.equal(item.key, "C01:1709.1");
    assert.equal(item.kind, "mention");
    assert.equal(item.summary, "Short");
    assert.equal(item.body, "Long text");
    assert.equal(item.status, "new");
    assert.equal(item.job, null);
    assert.equal(item.url, null);
    assert.equal(item.received, "2027-03-03T10:02:00+00:00");
    assert.deepEqual(
      item.events.map((/** @type {any} */ e) => e.text),
      ["seen"],
    );
    assert.deepEqual(
      { ...all("SELECT source, key, in_set FROM intake_items")[0] },
      {
        source: `source:${POLL_SOURCE}`,
        key: `source:${POLL_SOURCE}|C01:1709.1`,
        in_set: 1,
      },
    );
    const seen = events("inbox.item");
    assert.deepEqual(seen[0].data, {
      item_id: item.id,
      change: "seen",
      title: "Question about the release",
    });
    assert.equal(seen[0].actor, "user");
    // A poll session for the source may add; its session is the actor.
    const fromPoll = await ok(
      "inbox.add",
      { source: POLL_SOURCE, key: "k2", title: "Two" },
      "poll",
    );
    assert.equal(fromPoll.created, true);
    assert.match(events("inbox.item")[1].actor, /^session:/);
    // Minimal input: kind, summary and body are null.
    assert.equal(fromPoll.item.kind, null);
    assert.equal(fromPoll.item.summary, null);
    assert.equal(fromPoll.item.body, null);
  },
);

test("plan:RG-7-2 the source must be an agent-run source", OPTS, async (t) => {
  const { fails, all } = await open(t, {
    isSource: (s) => s === POLL_SOURCE,
  });
  await fails(
    "inbox.add",
    { source: "pack/other", key: "k", title: "T" },
    "invalid",
  );
  await fails("cursor.set", { source: "pack/other", cursor: "c" }, "invalid");
  assert.equal(all("SELECT * FROM intake_items").length, 0);
  assert.equal(all("SELECT * FROM cursors").length, 0);

  // Without isSource, any <package-id>/<name> is accepted, nothing else.
  const loose = await open(t);
  await loose.ok("inbox.add", { source: "pack/other", key: "k", title: "T" });
  await loose.fails(
    "inbox.add",
    { source: "nopackage", key: "k", title: "T" },
    "invalid",
  );
});

test(
  "plan:RG-7-3 inbox.list filters, orders newest first and pages",
  OPTS,
  async (t) => {
    const { add, ok, w } = await open(t);
    const a = (await add({ key: "a", title: "A" })).item;
    w.clock.advance(1000);
    const b = (await add({ key: "b", title: "B" })).item;
    w.clock.advance(1000);
    const c = (await add({ key: "c", title: "C" })).item;
    w.clock.advance(1000);
    await ok("inbox.dismiss", { id: b.id });
    w.clock.advance(1000);
    const x = (
      await ok("inbox.add", { source: "pack/two", key: "x", title: "X" })
    ).item;

    // Default status new, newest first.
    assert.deepEqual(ids(await ok("inbox.list", {})), [x.id, c.id, a.id]);
    assert.deepEqual(ids(await ok("inbox.list", { status: ["dismissed"] })), [
      b.id,
    ]);
    const both = { source: POLL_SOURCE, status: ["new", "dismissed"] };
    // Dismissing b updated it, so it comes first.
    assert.deepEqual(ids(await ok("inbox.list", both)), [b.id, c.id, a.id]);
    const p1 = await ok("inbox.list", { ...both, limit: 2 });
    assert.deepEqual(ids(p1), [b.id, c.id]);
    assert.equal(typeof p1.next_cursor, "string");
    const p2 = await ok("inbox.list", {
      ...both,
      limit: 2,
      cursor: p1.next_cursor,
    });
    assert.deepEqual(ids(p2), [a.id]);
    assert.equal(p2.next_cursor, null);

    // A new item that left its set is not in the inbox view.
    await ok("cursor.set", { source: POLL_SOURCE, cursor: "c", set: ["c"] });
    assert.deepEqual(ids(await ok("inbox.list", { source: POLL_SOURCE })), [
      c.id,
    ]);
  },
);

test(
  "plan:RG-7-4 inbox.show resolves short ids and lists events",
  OPTS,
  async (t) => {
    const { add, ok, fails } = await open(t);
    const { item } = await add();
    await ok("inbox.dismiss", { id: item.id, reason: "not mine" });
    const shown = await ok("inbox.show", {
      id: item.id.slice(-8).toLowerCase(),
    });
    assert.equal(shown.id, item.id);
    assert.equal(shown.status, "dismissed");
    assert.deepEqual(
      shown.events.map((/** @type {any} */ e) => e.text),
      ["seen", "dismissed: not mine"],
    );
    await fails("inbox.show", { id: "ZZZZZZZZ" }, "not_found");
  },
);

test(
  "plan:RG-7-5 dismiss and restore follow the status rules",
  OPTS,
  async (t) => {
    const { add, ok, fails, events } = await open(t);
    const { item } = await add();
    const d = await ok("inbox.dismiss", { id: item.id });
    assert.equal(d.status, "dismissed");
    // Idempotent: a repeat changes nothing.
    await ok("inbox.dismiss", { id: item.id });
    const r = await ok("inbox.restore", { id: item.id });
    assert.equal(r.status, "new");
    await ok("inbox.restore", { id: item.id });
    assert.deepEqual(
      events("inbox.status").map((e) => [e.data.from, e.data.to]),
      [
        ["new", "dismissed"],
        ["dismissed", "new"],
      ],
    );
    await ok("inbox.accept", { id: item.id, job: "node22" });
    await fails("inbox.dismiss", { id: item.id }, "conflict");
    await fails("inbox.restore", { id: item.id }, "conflict");
    await fails("inbox.dismiss", { id: "ZZZZZZZZ" }, "not_found");
    await fails("inbox.restore", { id: "ZZZZZZZZ" }, "not_found");
  },
);

test(
  "iter:TRIAGE-REF-1 an item with a link and no refs is shown with the ref its job would get; one without a link has none",
  OPTS,
  async (t) => {
    const { add, ok } = await open(t);
    const key = "example-org/app#214";
    const { item } = await add({ key, url: "https://x.test/214" });
    const [ref] = item.refs;
    assert.equal(ref.id, key);
    assert.equal(ref.system, item.source);
    assert.equal(ref.kind, item.kind ?? "item");
    assert.deepEqual((await ok("inbox.show", { id: item.id })).refs, item.refs);
    assert.deepEqual((await add({ key: "example-org/app#215" })).item.refs, []);
  },
);

test("plan:RG-7-6 inbox.accept rules and one transaction", OPTS, async (t) => {
  const { add, ok, fails, all, events, fj } = await open(t);
  const { item } = await add({ refs: [{ ...REF, role: "related" }] });
  await fails("inbox.accept", { id: item.id }, "usage");
  await fails(
    "inbox.accept",
    { id: item.id, job: "node22", create: { id: "x" } },
    "usage",
  );
  await fails("inbox.accept", { id: "ZZZZZZZZ", job: "node22" }, "not_found");

  // A failing job write leaves neither change.
  fj.self.fail = { code: "conflict", message: "create.id is taken" };
  await fails(
    "inbox.accept",
    { id: item.id, create: { id: "taken" } },
    "conflict",
  );
  assert.equal(all("SELECT * FROM fake_jobs").length, 0);
  assert.equal(all("SELECT status FROM intake_items")[0].status, "new");
  assert.equal(events("inbox.status").length, 0);
  fj.self.fail = null;

  // Linking to an existing job adds the refs as tracked.
  const res = await ok("inbox.accept", { id: item.id, job: "node22" });
  assert.equal(res.item.job, "node22");
  assert.equal(res.job.id, "node22");
  assert.deepEqual(fj.self.calls.at(-1).refs, [{ ...REF, role: "tracked" }]);
  assert.equal(events("inbox.status")[0].job, "node22");
  // Accepted is final.
  await fails("inbox.accept", { id: item.id, job: "node22" }, "conflict");
});

test(
  "plan:RG-7-7 cursor.set stores and replaces the cursor",
  OPTS,
  async (t) => {
    const { ok, all } = await open(t);
    await ok("cursor.set", { source: POLL_SOURCE, cursor: "1709.1" });
    const res = await ok(
      "cursor.set",
      { source: POLL_SOURCE, cursor: "1709.9" },
      "poll",
    );
    assert.deepEqual(res, { source: POLL_SOURCE, cursor: "1709.9", left: [] });
    assert.deepEqual(
      all("SELECT source, cursor FROM cursors").map((r) => ({ ...r })),
      [{ source: `source:${POLL_SOURCE}`, cursor: "1709.9" }],
    );
  },
);

test("plan:RG-7-8 the inbox commands are no longer stubs", OPTS, () => {
  for (const name of INBOX) {
    assert.equal(NOT_IMPLEMENTED.includes(name), false, name);
  }
});

test(
  "plan:UI7-url inbox.accept --create caches the item's url for the job's primary ref, and gives an item with a url and no refs a ref of its own",
  OPTS,
  async (t) => {
    const { add, ok, all, fj } = await open(t);
    const url = "https://github.com/example-org/app/issues/412";
    const first = await add({ url, refs: [{ ...REF, role: "related" }] });
    await ok("inbox.accept", { id: first.item.id, create: { id: "has-ref" } });
    assert.deepEqual(
      all("SELECT key, url, fetched_at FROM ref_cache").map((r) => ({ ...r })),
      [{ key: "github:issue:example-org/app#412", url, fetched_at: 0 }],
    );

    const slack = await add({ key: "C02:1.2", url: "https://x.test/p1" });
    await ok("inbox.accept", { id: slack.item.id, create: { id: "no-ref" } });
    const ref = fj.self.calls.at(-1).refs;
    assert.equal(ref.length, 1);
    assert.equal(ref[0].role, "primary");
    assert.equal(ref[0].id, "C02:1.2");
    assert.deepEqual(
      all("SELECT url FROM ref_cache WHERE ref_id = ?", "C02:1.2").map((r) => ({
        ...r,
      })),
      [{ url: "https://x.test/p1" }],
    );
  },
);
