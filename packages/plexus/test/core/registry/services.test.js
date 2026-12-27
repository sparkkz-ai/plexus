import assert from "node:assert/strict";
import test from "node:test";
import {
  EVENT_CATALOGUE,
  EVENT_TYPES,
} from "../../../src/core/events/index.js";
import {
  AmbiguousIdError,
  CommandError,
  createEventRelay,
  decodeCursor,
  encodeCursor,
  mayRetry,
  paginate,
  resolveShortId,
} from "../../../src/core/registry/index.js";
import { documentRev } from "../../../src/core/store/documents/store.js";
import { CARD, openWriteHarness } from "../store/write/harness.js";
import {
  allowedCaller,
  exampleInput,
  fakeSupervisor,
  LOADED,
  openInvokeHarness,
  TEST_TIMEOUT_MS,
} from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };

/**
 * The write commands of API README 4.3 and the events one call appends. Where
 * a row names alternatives, the first; where it names "and", both.
 * @type {Record<string, string[]>}
 */
const WRITES = {
  "job.create": ["job.created"],
  "job.setFields": ["job.updated"],
  "job.move": ["job.status"],
  "job.setSection": ["job.section"],
  "job.setCharter": ["job.charter"],
  "job.log": ["job.log"],
  "job.decide": ["job.decision"],
  "state.set": ["state.changed"],
  "reminder.add": ["reminder.state"],
  "reminder.done": ["reminder.state"],
  "run.create": ["run.created"],
  "run.report": ["run.status"],
  "run.abandon": ["run.status"],
  "session.start": ["session.started", "lease.changed"],
  "session.ask": ["session.started"],
  "session.startOrchestrator": ["session.started", "lease.changed"],
  "session.register": ["session.started"],
  "session.confirm": ["session.state"],
  "session.release": ["session.state"],
  "session.done": ["session.done", "message.created"],
  "session.takeover": ["lease.changed"],
  "mail.send": ["message.created"],
  "mail.ack": ["message.acked"],
  "inbox.add": ["inbox.item"],
  "cursor.set": ["inbox.item"],
  "inbox.accept": ["inbox.status", "job.created"],
  "inbox.dismiss": ["inbox.status"],
  "inbox.restore": ["inbox.status"],
  "outbox.draft": ["action.state"],
  "outbox.edit": ["action.state"],
  "outbox.submit": ["action.state"],
  "outbox.discard": ["action.state"],
  "outbox.approve": ["action.state"],
  "outbox.reject": ["action.state"],
  "outbox.approveFromChat": ["action.state"],
  "outbox.retry": ["action.state"],
  "custom.propose": ["action.state"],
  "policy.set": ["policy.changed"],
  "config.set": ["config.changed"],
  "host.use": ["config.changed"],
  "host.setOptions": ["config.changed"],
  "config.propose": ["proposal.state"],
  "config.saveFile": ["config.changed"],
  "config.applyProposal": ["proposal.state", "config.changed"],
  "config.rejectProposal": ["proposal.state"],
  "secret.set": ["secret.changed"],
  "secret.delete": ["secret.changed"],
  "package.add": ["package.changed"],
  "package.remove": ["package.changed"],
  "plugin.enable": ["plugin.state"],
  "plugin.restart": ["plugin.state"],
  "plugin.disable": ["plugin.state"],
  "schedule.run": ["schedule.run"],
  "backup.create": ["backup.created"],
  "storage.compactHistory": ["history.compacted"],
  "auth.signOut": ["auth.changed"],
  "auth.rotate": ["auth.changed"],
};

/** Commands whose real handler R5 runs; the rest get a test-only handler. */
const REAL = new Set([
  "plugin.enable",
  "plugin.disable",
  "plugin.restart",
  "package.add",
  "package.remove",
]);

/**
 * An event input of `type` whose data satisfies the catalogue.
 * @param {string} type
 * @param {string} actor
 * @param {string} session
 */
function sampleEvent(type, actor, session) {
  const spec = /** @type {any} */ (EVENT_CATALOGUE)[type];
  /** @type {Record<string, unknown>} */
  const data = {};
  for (const [key, rule] of Object.entries(
    /** @type {Record<string, any>} */ (spec.fields),
  )) {
    if (rule.optional) continue;
    if (rule.nullable) data[key] = null;
    else if (rule.type === "string") data[key] = rule.values?.[0] ?? "x";
    else if (rule.type === "number" || rule.type === "integer") data[key] = 1;
    else if (rule.type === "boolean") data[key] = true;
    else if (rule.type === "array") data[key] = [];
    else if (rule.type === "object") data[key] = {};
    else data[key] = "x";
  }
  return { type, actor, job: "node22", run: "3", session, data };
}

/**
 * The store, the write path, an event relay and `invoke` over them, with a
 * supervisor and package table that report through the relay.
 * @param {import("node:test").TestContext} t
 */
async function open(t) {
  const w = await openWriteHarness(t);
  /** @type {any[]} */
  const outside = [];
  const relay = createEventRelay({ outside: (e) => outside.push(e) });
  const sup = fakeSupervisor({
    "integration-github": { state: "ready" },
  });
  const supervisor = {
    ...sup,
    async enable(/** @type {string} */ id) {
      await sup.enable(id);
      relay.emit({
        type: "plugin.state",
        data: { plugin: id, state: "enabled" },
      });
    },
    async disable(/** @type {string} */ id) {
      await sup.disable(id);
      relay.emit({
        type: "plugin.state",
        data: { plugin: id, state: "disabled" },
      });
    },
    async restart(/** @type {string} */ id) {
      await sup.restart(id);
      relay.emit({
        type: "plugin.state",
        data: { plugin: id, state: "restarted" },
      });
    },
  };
  const packages = {
    "package.list": async () => ({ packages: [] }),
    "package.inspect": async () => ({}),
    "package.add": async () => {
      relay.emit({
        type: "package.changed",
        data: { package: "example-team-pack", op: "added", version: "1.2.0" },
      });
      return { id: "example-team-pack", version: "1.2.0" };
    },
    "package.remove": async (/** @type {any} */ args) => {
      relay.emit({
        type: "package.changed",
        data: { package: args.id, op: "removed" },
      });
      return { removed: true };
    },
  };
  const h = await openInvokeHarness(t, {
    state: w.state,
    writePath: w.wp,
    clock: w.clock,
    supervisor,
    packages,
    relay,
  });
  return { w, h, relay, outside };
}

test("api:R5", OPTS, async (t) => {
  const { w, h, outside } = await open(t);
  // Every command of the table is a registry write command.
  for (const name of Object.keys(WRITES)) {
    const entry = LOADED.get(name);
    assert.ok(entry, name);
    assert.notEqual(entry.effect, "read", name);
  }
  for (const [name, types] of Object.entries(WRITES)) {
    if (!REAL.has(name)) {
      h.handlers[name] = (/** @type {any} */ _args, /** @type {any} */ ctx) =>
        ctx.write({
          rows: () => ({
            result: null,
            events: types.map((type) =>
              sampleEvent(type, ctx.actor, h.sessions.orch),
            ),
          }),
        });
    }
    const input = exampleInput(name);
    const before = h.rev();
    const res = await h.call(name, input, allowedCaller({ name }));
    assert.equal(res.ok, true, `${name}: ${JSON.stringify(res)}`);
    assert.equal(res.rev, h.rev(), name);
    // One committed transaction: rev grows by one per event it appended.
    assert.equal(h.rev(), before + types.length, name);
    const got = w
      .all("SELECT type FROM events WHERE seq > ? ORDER BY seq", before)
      .map((r) => r.type);
    assert.deepEqual(got, types, name);
    for (const type of got) assert.ok(EVENT_TYPES.includes(type), type);
  }
  assert.deepEqual(outside, []);
  await w.fire();
});

test(
  "plan:RG-1b-1 a paginated command pages through every item once",
  OPTS,
  async (t) => {
    const h = await openInvokeHarness(t);
    const ids = Array.from(
      { length: 120 },
      (_, i) => `job-${String(i).padStart(3, "0")}`,
    );
    /** @type {any[]} */
    const pages = [];
    h.handlers["job.list"] = (
      /** @type {any} */ _args,
      /** @type {any} */ ctx,
    ) => {
      pages.push(ctx.page);
      return paginate(
        "job.list",
        ctx.page,
        ids.map((id) => ({ id })),
        (j) => [j.id],
      );
    };
    /** @type {string[]} */
    const seen = [];
    /** @type {string | undefined} */
    let cursor;
    let count = 0;
    do {
      const res = await h.call("job.list", {
        limit: 50,
        ...(cursor === undefined ? {} : { cursor }),
      });
      assert.equal(res.ok, true, JSON.stringify(res));
      seen.push(...res.result.items.map((/** @type {any} */ j) => j.id));
      cursor = res.result.next_cursor ?? undefined;
      if (res.result.next_cursor !== null) {
        assert.equal(typeof res.result.next_cursor, "string");
      }
      count += 1;
    } while (cursor !== undefined && count < 10);
    assert.equal(count, 3);
    assert.equal(new Set(seen).size, 120);
    assert.deepEqual(seen, ids);
    assert.deepEqual(pages[0], { limit: 50, after: null });
    assert.deepEqual(pages[1], { limit: 50, after: ["job-049"] });

    // Without `limit` the page size is the registry default.
    const all = await h.call("job.list", {});
    assert.equal(all.ok, true);
    assert.equal(all.result.items.length, 50);
    assert.deepEqual(pages.at(-1), { limit: 50, after: null });

    // An item written after the first page appears later and none twice.
    const first = await h.call("job.list", { limit: 2 });
    ids.splice(5, 0, "job-0045");
    const second = await h.call("job.list", {
      limit: 2,
      cursor: first.result.next_cursor,
    });
    assert.deepEqual(
      second.result.items.map((/** @type {any} */ j) => j.id),
      ["job-002", "job-003"],
    );
  },
);

test(
  "plan:RG-1b-2 a malformed cursor fails usage for every paginated command",
  OPTS,
  async (t) => {
    const h = await openInvokeHarness(t, { spy: true });
    const paginated = LOADED.list().filter((c) => c.paginated);
    assert.ok(paginated.length > 0);
    const foreign = encodeCursor("other.list", ["a"]);
    for (const entry of paginated) {
      for (const cursor of [
        "!!!",
        "bm90IGpzb24",
        foreign,
        encodeCursor(entry.name, ["a"]) + "x",
      ]) {
        const input = { ...exampleInput(entry.name), cursor };
        const res = await h.call(entry.name, input, allowedCaller(entry));
        assert.equal(res.ok, false, `${entry.name} ${cursor}`);
        assert.equal(res.error.code, "usage", entry.name);
        assert.equal(res.error.details.errors[0].path, "/cursor");
      }
    }
    assert.deepEqual(h.calls, []);
    assert.equal(h.events(), 0);
  },
);

test(
  "plan:RG-1b-3 cursors are deterministic, opaque and round-trip",
  OPTS,
  () => {
    const key = ["node22", 42];
    const a = encodeCursor("job.list", key);
    assert.equal(a, encodeCursor("job.list", key));
    assert.match(a, /^[A-Za-z0-9_-]+$/);
    assert.ok(a.length <= 512);
    assert.deepEqual(decodeCursor("job.list", a), key);
    assert.equal(decodeCursor("inbox.list", a), null);
    assert.equal(decodeCursor("job.list", ""), null);
    assert.equal(decodeCursor("job.list", "%%%"), null);

    const items = [1, 2, 3, 4, 5].map((n) => ({ n }));
    const p1 = paginate("event.list", { limit: 2, after: null }, items, (i) => [
      i.n,
    ]);
    assert.deepEqual(p1.items, [{ n: 1 }, { n: 2 }]);
    const p3 = paginate(
      "event.list",
      { limit: 2, after: decodeCursor("event.list", p1.next_cursor ?? "") },
      items,
      (i) => [i.n],
    );
    assert.deepEqual(p3.items, [{ n: 3 }, { n: 4 }]);
    const last = paginate(
      "event.list",
      { limit: 5, after: null },
      items,
      (i) => [i.n],
    );
    assert.equal(last.next_cursor, null);
  },
);

test(
  "plan:RG-1b-4 an ambiguous short id fails invalid with the matches",
  OPTS,
  async (t) => {
    const h = await openInvokeHarness(t);
    // Two action ids forced to share their last 8 characters.
    const ids = ["01JQ9D2B7C8E0F1G2H3W1Z6Y0D", "01JQ9D2B7C8E0F1G2J3W1Z6Y0D"];
    h.handlers["outbox.show"] = (/** @type {any} */ args) => {
      const id = resolveShortId(args.id, ids);
      if (!id) throw new CommandError("not_found", "No such action.");
      return { id };
    };
    const res = await h.call("outbox.show", { id: "3w1z6y0d" });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "invalid");
    assert.deepEqual(res.error.details.matches, ids);

    ids.pop();
    const one = await h.call("outbox.show", { id: "3w1z6y0d" });
    assert.deepEqual(one.result, { id: ids[0] });

    // A command that takes no short id may not answer `invalid` this way.
    h.handlers["job.show"] = () => {
      throw new AmbiguousIdError(["A", "B"]);
    };
    const bad = await h.call("job.show", exampleInput("job.show"));
    assert.equal(bad.error.code, "internal");
  },
);

/**
 * A test-only `job.setSection` handler over the write path.
 * @param {import("../store/write/harness.js").WriteHarness} w
 */
function setSectionHandler(w) {
  /** @param {any} args @param {any} ctx */
  return (args, ctx) =>
    ctx.write({
      job: args.id,
      async documents(/** @type {any} */ docs) {
        await docs.setSection(
          w.abs(CARD),
          "Job card",
          args.section,
          args.text,
          {
            expectRev: args.expect_rev,
          },
        );
      },
      rows: () => ({
        result: { id: args.id },
        events: [
          {
            type: "job.section",
            actor: ctx.actor,
            job: args.id,
            data: { section: args.section },
          },
        ],
      }),
    });
}

test(
  "plan:RG-1b-5 a stale expect_rev fails conflict with the current rev",
  OPTS,
  async (t) => {
    const w = await openWriteHarness(t);
    const h = await openInvokeHarness(t, {
      state: w.state,
      writePath: w.wp,
      clock: w.clock,
    });
    h.handlers["job.setSection"] = setSectionHandler(w);
    const loaded = documentRev(/** @type {string} */ (await w.read(CARD)));

    // Two writers to different sections without expect_rev both land.
    const [a, b] = await Promise.all([
      h.call("job.setSection", {
        id: "node22",
        section: "Where I am",
        text: "Text A.",
      }),
      h.call("job.setSection", {
        id: "node22",
        section: "Next steps",
        text: "Text B.",
      }),
    ]);
    assert.equal(a.ok, true, JSON.stringify(a));
    assert.equal(b.ok, true, JSON.stringify(b));
    const text = /** @type {string} */ (await w.read(CARD));
    assert.match(text, /Text A\./);
    assert.match(text, /Text B\./);

    const rev = h.rev();
    const events = h.events();
    const res = await h.call("job.setSection", {
      id: "node22",
      section: "Next steps",
      text: "Stale.",
      expect_rev: loaded,
    });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "conflict");
    assert.equal(res.error.details.current_rev, documentRev(text));
    assert.equal(await w.read(CARD), text);
    assert.equal(h.rev(), rev);
    assert.equal(h.events(), events);

    // With the current rev the change applies.
    const ok = await h.call("job.setSection", {
      id: "node22",
      section: "Next steps",
      text: "Fresh.",
      expect_rev: documentRev(text),
    });
    assert.equal(ok.ok, true, JSON.stringify(ok));
    await w.fire();
  },
);

test(
  "plan:RG-1b-6 only read and idempotent commands may be retried",
  OPTS,
  () => {
    for (const entry of LOADED.list()) {
      assert.equal(
        mayRetry(entry),
        entry.effect === "read" || entry.idempotent === "yes",
        entry.name,
      );
    }
    assert.equal(
      mayRetry(/** @type {any} */ (LOADED.get("job.create"))),
      false,
    );
    assert.equal(mayRetry(/** @type {any} */ (LOADED.get("job.list"))), true);
  },
);

test(
  "plan:RG-1b-7 relayed events outside a successful command go to the server",
  OPTS,
  async (t) => {
    const { w, relay, outside } = await open(t);
    // A crash report arrives outside any command.
    relay.emit({
      type: "plugin.state",
      data: { plugin: "x", state: "crashed" },
    });
    assert.equal(outside.length, 1);

    // A command that emits and then fails appends nothing.
    const real = await openInvokeHarness(t, {
      state: w.state,
      writePath: w.wp,
      clock: w.clock,
      relay,
      packages: {
        "package.list": async () => ({}),
        "package.inspect": async () => ({}),
        "package.add": async () => ({}),
        "package.remove": async (/** @type {any} */ args) => {
          relay.emit({
            type: "package.changed",
            data: { package: args.id, op: "removed" },
          });
          throw new CommandError(
            "not_found",
            `Package ${args.id} is not installed.`,
          );
        },
      },
    });
    const rev = real.rev();
    const res = await real.call("package.remove", { id: "gone" });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "not_found");
    assert.equal(real.rev(), rev);
    assert.equal(real.events(), 0);
    assert.equal(outside.length, 2);
    assert.equal(outside[1].type, "package.changed");
  },
);
