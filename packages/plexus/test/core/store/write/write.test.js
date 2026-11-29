import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { appendEvent } from "../../../../src/core/events/index.js";
import { RECOVER_SUBJECT } from "../../../../src/core/git/index.js";
import {
  FLUSH_DELAY_MS,
  GITIGNORE_LINES,
} from "../../../../src/core/store/write.js";
import { commitFile } from "../../../helpers/index.js";
import { skipOn } from "../../../helpers/platform.js";
import {
  BRIEF,
  CARD,
  count,
  example,
  logCommand,
  openWriteHarness,
  TEST_TIMEOUT_MS,
} from "./harness.js";

const JOURNAL = "journal/2027-03-03.md";
const BRIEF8 = "jobs/node22/runs/8/brief.md";

/** Lets pending promise callbacks run. */
async function ticks(n = 20) {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

/**
 * The command left no trace: the card is the seeded one, the brief does not
 * exist, no event, no row, nothing to render or commit.
 * @param {import("./harness.js").WriteHarness} h
 */
async function assertUntouched(h) {
  assert.equal(await h.read(CARD), await example(CARD));
  assert.equal(await h.read(BRIEF), null);
  assert.equal(h.all("SELECT * FROM events").length, 0);
  assert.equal(h.all("SELECT * FROM meta WHERE key LIKE 'test:%'").length, 0);
  assert.equal(h.timers.length, 0);
  assert.equal(await h.status(), "");
}

/**
 * A command that writes a brief, then changes the card, then whatever
 * `last` does.
 * @param {import("./harness.js").WriteHarness} h
 * @param {Record<string, any>} extra
 */
function briefAndCard(h, extra) {
  return logCommand(h, "x", {
    /** @param {any} docs */
    async documents(docs) {
      await docs.write(h.abs(BRIEF), "## Goal\n\nDo it.\n", "Brief");
      await docs.setSection(h.abs(CARD), "Job card", "Where I am", "Changed.");
      await extra.last?.(docs);
    },
    ...extra,
  });
}

/**
 * A command on node22 that writes one brief and records `job.section`,
 * which needs no rendering.
 * @param {import("./harness.js").WriteHarness} h
 * @param {string} rel
 * @param {Record<string, any>} [extra]
 */
function briefCommand(h, rel, extra = {}) {
  return {
    command: "job.setSection",
    actor: "user",
    job: "node22",
    detail: rel,
    /** @param {any} docs */
    async documents(docs) {
      await docs.write(h.abs(rel), "## Goal\n\nDo it.\n", "Brief");
    },
    rows: () => ({
      result: null,
      events: [
        {
          type: "job.section",
          actor: "user",
          job: "node22",
          data: { section: "Goal" },
        },
      ],
    }),
    ...extra,
  };
}

test("plan:DS-7-command-step", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  const before = await h.subjects();

  const reply = await h.wp.run(logCommand(h, "hello"));
  assert.equal(reply.ok, true);
  assert.deepEqual(reply.result, { text: "hello" });
  assert.equal(reply.rev, h.state.storeRev());

  // The reply does not wait for render and commit.
  assert.equal(h.timers.length, 1);
  assert.ok(h.timers[0].ms > 0 && h.timers[0].ms <= 1000);
  assert.equal(FLUSH_DELAY_MS, 1000);
  assert.match(/** @type {string} */ (await h.read(CARD)), /Logged: hello/);
  assert.equal(count(await h.read(CARD), "note: hello"), 0);
  assert.deepEqual(await h.subjects(), before);
  assert.equal(h.all("SELECT * FROM events WHERE rendered = 0").length, 1);

  await h.fire();
  assert.equal(count(await h.read(CARD), "note: hello"), 1);
  assert.equal(count(await h.read(JOURNAL), "note: hello"), 1);
  assert.equal(h.all("SELECT * FROM events WHERE rendered = 0").length, 0);
  const message = await h.gitOut(h.dataDir, ["log", "-1", "--format=%B"]);
  assert.equal(
    message.trimEnd(),
    [
      "plexus: node22: job.log hello",
      "",
      "note: hello",
      "",
      "Plexus-Command: job.log",
      "Plexus-Actor: user",
      `Plexus-Events: ${reply.rev}-${reply.rev}`,
    ].join("\n"),
  );
  assert.deepEqual(await h.changed(h.dataDir, "HEAD"), [CARD, JOURNAL].sort());
  assert.equal(await h.status(), "");
  assert.deepEqual(h.logged, []);
});

test("plan:DS-7-inject-validate", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  const refusal = Object.assign(new Error("stale"), { code: "conflict" });
  let wrote = false;
  await assert.rejects(
    h.wp.run(
      briefAndCard(h, {
        check: () => {
          throw refusal;
        },
        last: () => {
          wrote = true;
        },
      }),
    ),
    (err) => err === refusal,
  );
  assert.equal(wrote, false);
  await assertUntouched(h);
});

test("plan:DS-7-inject-plugins", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  /** @type {string[]} */
  const order = [];
  await assert.rejects(
    h.wp.run(
      briefAndCard(h, {
        check: () => {
          order.push("check");
          return "plan";
        },
        plugins: async (/** @type {unknown} */ plan) => {
          order.push(`plugins:${plan}`);
          throw Object.assign(new Error("plugin down"), {
            code: "unavailable",
          });
        },
      }),
    ),
    /plugin down/,
  );
  assert.deepEqual(order, ["check", "plugins:plan"]);
  await assertUntouched(h);
});

test("plan:DS-7-inject-documents", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  await assert.rejects(
    h.wp.run(
      briefAndCard(h, {
        last: (/** @type {any} */ docs) =>
          docs.write(
            h.abs("jobs/node22/charter.md"),
            "## Instructions\n\nx\n",
            "Charter",
          ),
      }),
    ),
    (/** @type {any} */ err) => err.code === "invalid",
  );
  await assertUntouched(h);
  assert.equal(await h.read("jobs/node22/charter.md"), null);
});

test("plan:DS-7-inject-sqlite", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  await assert.rejects(
    h.wp.run(
      briefAndCard(h, {
        rows: (/** @type {any} */ tx) => {
          tx.db
            .prepare("INSERT INTO meta (key, value) VALUES (?, ?)")
            .run("test:x", "x");
          throw new Error("SQLITE_IOERR: disk I/O error");
        },
      }),
    ),
    /disk I\/O/,
  );
  await assertUntouched(h);
});

test("plan:DS-7-inject-sqlite-event", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openWriteHarness(t);
  await assert.rejects(
    h.wp.run(
      briefAndCard(h, {
        rows: () => ({
          result: null,
          events: [{ type: "job.log", actor: "user", job: "node22", data: {} }],
        }),
      }),
    ),
  );
  await assertUntouched(h);
});

test("plan:DS-7-inject-render", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  // A folder where the journal day file belongs: the journal renderer fails.
  // An empty folder is not an outside write git could commit.
  await fs.mkdir(h.abs(JOURNAL), { recursive: true });
  const reply = await h.wp.run(logCommand(h, "hello"));
  assert.equal(reply.ok, true);
  await h.fire();
  assert.ok(h.logged.length > 0);
  assert.equal(h.all("SELECT * FROM events WHERE rendered = 0").length, 1);
  // The command's own commit is still made.
  assert.equal((await h.subjects())[0], "plexus: node22: job.log hello");

  await fs.rm(h.abs(JOURNAL), { recursive: true });
  await h.wp.run(logCommand(h, "again"));
  await h.fire();
  assert.equal(h.all("SELECT * FROM events WHERE rendered = 0").length, 0);
  assert.equal(count(await h.read(CARD), "note: hello"), 1);
  assert.equal(count(await h.read(CARD), "note: again"), 1);
  assert.equal(count(await h.read(JOURNAL), "note: hello"), 1);
  assert.equal(count(await h.read(JOURNAL), "note: again"), 1);
  assert.equal((await h.subjects())[0], "plexus: node22: job.log again");
  assert.equal(await h.status(), "");
});

test("plan:DS-7-inject-commit", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  const before = await h.subjects();
  h.inject.failCommits = 1;
  const reply = await h.wp.run(logCommand(h, "hello"));
  assert.equal(reply.ok, true);
  await h.fire();
  assert.deepEqual(await h.subjects(), before);
  assert.ok(h.logged.length > 0);
  const failed = h.all(
    "SELECT data FROM events WHERE type = 'git.commit_failed'",
  );
  assert.equal(failed.length, 1);
  assert.equal(JSON.parse(failed[0].data).repo, "data");
  assert.notEqual(await h.status(), "");

  await h.wp.run(briefCommand(h, BRIEF8));
  await h.fire();
  assert.equal(
    (await h.subjects())[0],
    `plexus: node22: job.setSection ${BRIEF8}`,
  );
  const paths = await h.changed(h.dataDir, "HEAD");
  for (const p of [CARD, JOURNAL, BRIEF8]) assert.ok(paths.includes(p), p);
  assert.equal(await h.status(), "");
  assert.equal(count(await h.read(JOURNAL), "git commit failed (data)"), 1);
  assert.equal(h.all("SELECT * FROM events WHERE rendered = 0").length, 0);
});

test("plan:DS-7-close-after-failed-commit", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openWriteHarness(t);
  h.inject.failCommits = 1;
  await h.wp.run(logCommand(h, "hello"));
  await h.fire();
  assert.notEqual(await h.status(), "");
  await h.wp.close();
  assert.equal((await h.subjects())[0], RECOVER_SUBJECT);
  assert.equal(await h.status(), "");
});

test("plan:DS-7-batch-deferred", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  const a = await h.wp.run(logCommand(h, "one"));
  const b = await h.wp.run(logCommand(h, "two"));
  assert.equal(h.timers.length, 1);
  assert.ok(h.timers[0].ms <= 1000);
  // Command two writes the card, so command one is rendered and committed
  // before two's step 3 (operations.md section 2); two is still deferred.
  assert.equal(count(await h.read(CARD), "note: one"), 1);
  assert.equal(count(await h.read(CARD), "note: two"), 0);

  await h.fire();
  const subjects = await h.subjects();
  assert.deepEqual(subjects.slice(0, 2), [
    "plexus: node22: job.log two",
    "plexus: node22: job.log one",
  ]);
  const first = await h.gitOut(h.dataDir, [
    "log",
    "-1",
    "--format=%B",
    "HEAD~1",
  ]);
  assert.match(first, /\n\nnote: one\n\n/);
  assert.match(first, new RegExp(`Plexus-Events: ${a.rev}-${a.rev}`));
  const second = await h.gitOut(h.dataDir, ["log", "-1", "--format=%B"]);
  assert.match(second, /\n\nnote: two\n\n/);
  assert.match(second, new RegExp(`Plexus-Events: ${b.rev}-${b.rev}`));
  const cardThen = await h.gitOut(h.dataDir, ["show", `HEAD~1:${CARD}`]);
  assert.equal(count(cardThen, "note: one"), 1);
  assert.equal(count(cardThen, "note: two"), 0);
  assert.equal(count(await h.read(CARD), "note: two"), 1);
  assert.equal(await h.status(), "");
});

test("plan:DS-7-batch-separate-commits", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openWriteHarness(t);
  await h.wp.run(briefCommand(h, BRIEF));
  await h.wp.run(briefCommand(h, BRIEF8));
  await h.fire();
  assert.deepEqual(await h.changed(h.dataDir, "HEAD~1"), [BRIEF]);
  assert.deepEqual(await h.changed(h.dataDir, "HEAD"), [BRIEF8]);
  assert.equal(await h.status(), "");
});

test("plan:DS-7-batch-serialised", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  await h.wp.run(logCommand(h, "first"));
  /** @type {string[]} */
  const order = [];
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((r) => {
    release = () => r(undefined);
  });
  /** @type {() => void} */
  let reachedA3 = () => {};
  const atA3 = new Promise((r) => {
    reachedA3 = () => r(undefined);
  });
  // `a` holds the lock until released; release it whatever happens below,
  // so a failed assertion cannot leave `a`, `b` and `flushed` pending.
  const a = h.wp.run(
    briefCommand(h, BRIEF, {
      check: () => order.push("A1"),
      /** @param {any} docs */
      async documents(docs) {
        await docs.write(h.abs(BRIEF), "## Goal\n\nDo it.\n", "Brief");
        order.push("A3");
        reachedA3();
        await gate;
      },
      rows: () => {
        order.push("A4");
        return { result: null, events: [] };
      },
    }),
  );
  /** @type {Promise<unknown>} */
  let b = Promise.resolve();
  /** @type {Promise<unknown>} */
  let flushed = Promise.resolve();
  try {
    // Wait until A is inside step 3, holding the lock. Its first document
    // write runs a real render and git commit first, so wait on the event
    // with a time bound rather than a tick count.
    await Promise.race([
      atA3,
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("A never reached step 3")),
          30000,
        ).unref(),
      ),
    ]);
    b = h.wp.run(
      briefCommand(h, BRIEF8, {
        check: () => order.push("B1"),
      }),
    );
    flushed = h.wp.flush().then(() => order.push("flush"));
    await ticks();
    assert.deepEqual(order, ["A1", "A3"]);
    // A's first document write committed the queued "first" (finding 1).
    const before = await h.subjects();
    assert.equal(before.length, 4);
  } finally {
    release();
  }
  await Promise.all([a, b, flushed]);
  assert.deepEqual(order, ["A1", "A3", "A4", "B1", "flush"]);
  const subjects = await h.subjects();
  assert.deepEqual(subjects.slice(0, 3), [
    `plexus: node22: job.setSection ${BRIEF8}`,
    `plexus: node22: job.setSection ${BRIEF}`,
    "plexus: node22: job.log first",
  ]);
  assert.deepEqual(await h.changed(h.dataDir, "HEAD"), [BRIEF8]);
  assert.deepEqual(await h.changed(h.dataDir, "HEAD~1"), [BRIEF]);
  assert.deepEqual(
    await h.changed(h.dataDir, "HEAD~2"),
    [CARD, JOURNAL].sort(),
  );
  assert.equal(await h.status(), "");
});

test("plan:DS-7-setsection-no-create", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openWriteHarness(t);
  await assert.rejects(
    h.wp.run(
      logCommand(h, "x", {
        /** @param {any} docs */
        documents: (docs) =>
          docs.setSection(
            h.abs("jobs/new-job/job.md"),
            "Job card",
            "Where I am",
            "x",
          ),
      }),
    ),
    (/** @type {any} */ err) => err.code === "not_found",
  );
  assert.equal(await h.read("jobs/new-job/job.md"), null);
  await assertUntouched(h);
});

test("behaviour:SRV-04", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  // A crash after step 3 of the command step: the document is written, no row.
  await h.store.setSection(h.abs(CARD), "Job card", "Where I am", "Crashed.");
  await h.restart({ crashed: true });
  assert.equal((await h.subjects())[0], RECOVER_SUBJECT);
  assert.deepEqual(await h.changed(h.dataDir, "HEAD"), [CARD]);
  assert.match(/** @type {string} */ (await h.read(CARD)), /Crashed\./);
  assert.equal(await h.status(), "");
});

test("behaviour:SRV-06", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  await h.state.writeTransaction((tx) => {
    appendEvent(tx, {
      type: "job.log",
      actor: "user",
      job: "node22",
      data: { text: "left over" },
    });
    appendEvent(tx, {
      type: "job.log",
      actor: "user",
      job: "node22",
      data: { text: "also left" },
    });
  });
  const first = await h.restart({ crashed: true });
  assert.equal(first.rendered, 2);
  assert.equal(h.all("SELECT * FROM events WHERE rendered = 0").length, 0);
  assert.equal(count(await h.read(CARD), "note: left over"), 1);
  assert.equal(count(await h.read(CARD), "note: also left"), 1);
  assert.equal(count(await h.read(JOURNAL), "note: left over"), 1);
  assert.equal((await h.subjects())[0], "plexus: startup render");
  assert.equal(await h.status(), "");
  const card = await h.read(CARD);
  const commits = (await h.subjects()).length;

  const second = await h.restart({ crashed: true });
  assert.equal(second.rendered, 0);
  assert.equal(await h.read(CARD), card);
  assert.equal((await h.subjects()).length, commits);
});

test("behaviour:SRV-11", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  const temp = "jobs/node22/.job.md.plexus-tmp-0123abcd";
  await h.put(temp, "---\ntype: ta");
  const old = (h.clock.nowMs() - 2 * 60 * 60 * 1000) / 1000;
  await fs.utimes(h.abs(temp), old, old);
  const result = await h.restart({ crashed: true });
  assert.equal(await h.read(temp), null);
  assert.equal(result.removed.length, 1);
  assert.equal(await h.read(CARD), await example(CARD));
  assert.equal(await h.status(), "");
});

test("plan:DS-7-gitignore-before-recover", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openWriteHarness(t);
  const data = /** @type {string} */ (await h.read(".gitignore"));
  await commitFile(
    h.dataDir,
    ".gitignore",
    data.replace("/.plexus/\n", ""),
    "lose a line",
  );
  const config = /** @type {string} */ (
    await h.read(".gitignore", h.configDir)
  );
  await commitFile(
    h.configDir,
    ".gitignore",
    config.replace("/config/local.yaml\n", ""),
    "lose a line",
  );
  await h.put("config/local.yaml", "port: 7421\n", h.configDir);
  await h.put(".plexus/agent.token", "secret\n");

  const result = await h.restart({ crashed: true });
  assert.deepEqual([...result.gitignore].sort(), ["config", "data"]);
  assert.match(
    /** @type {string} */ (await h.read(".gitignore")),
    /^\/\.plexus\/$/m,
  );
  assert.match(
    /** @type {string} */ (await h.read(".gitignore", h.configDir)),
    /^\/config\/local\.yaml$/m,
  );
  assert.equal(await h.gitOut(h.dataDir, ["ls-files", ".plexus"]), "");
  assert.equal(await h.gitOut(h.configDir, ["ls-files", "config"]), "");
  assert.equal(await h.status(), "");
  assert.equal(await h.status(h.configDir), "");
  assert.equal(await h.read(".plexus/agent.token"), "secret\n");
});

test("plan:SV-1-9", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  // SCR-040: the .gitignore repair is its own commit, made before the R2
  // recovery commit, which holds the other uncommitted changes.
  const h = await openWriteHarness(t);
  const data = /** @type {string} */ (await h.read(".gitignore"));
  await commitFile(
    h.dataDir,
    ".gitignore",
    data.replace("/.plexus/\n", ""),
    "lose a line",
  );
  await h.store.setSection(h.abs(CARD), "Job card", "Where I am", "Crashed.");

  await h.restart({ crashed: true });
  assert.deepEqual((await h.subjects()).slice(0, 2), [
    RECOVER_SUBJECT,
    "plexus: startup gitignore",
  ]);
  assert.deepEqual(await h.changed(h.dataDir, "HEAD~1"), [".gitignore"]);
  assert.deepEqual(await h.changed(h.dataDir, "HEAD"), [CARD]);
  const message = await h.gitOut(h.dataDir, [
    "log",
    "-1",
    "--format=%B",
    "HEAD~1",
  ]);
  assert.match(message, /^Plexus-Command: startup$/m);
  assert.match(message, /^Plexus-Actor: server$/m);
  assert.equal(await h.status(), "");
});

test("plan:DS-7-attachments-ignored", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openWriteHarness(t);
  const attachment = "jobs/node22/runs/3/attachments/log.txt";
  await h.put(attachment, "big log\n");
  await h.wp.run(logCommand(h, "hello"));
  await h.fire();
  await h.restart({ crashed: true });
  assert.equal(
    await h.gitOut(h.dataDir, ["ls-files", "jobs/node22/runs/3"]),
    "",
  );
  assert.equal(await h.read(attachment), "big log\n");
  assert.equal(await h.status(), "");
});

test("plan:DS-7-batch-same-file", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  await h.wp.run(logCommand(h, "one"));
  await h.wp.run(logCommand(h, "two"));
  await h.fire();
  assert.deepEqual((await h.subjects()).slice(0, 2), [
    "plexus: node22: job.log two",
    "plexus: node22: job.log one",
  ]);
  // Command one's commit holds none of command two's step 3 change.
  const cardThen = await h.gitOut(h.dataDir, ["show", `HEAD~1:${CARD}`]);
  assert.equal(count(cardThen, "Logged: two"), 0);
  assert.equal(count(cardThen, "Logged: one"), 1);
  const diff = await h.gitOut(h.dataDir, ["show", "--format=", "HEAD"]);
  assert.equal(count(diff, "+Logged: two"), 1);
  assert.equal(await h.status(), "");
});

test("plan:DS-7-batch-shared-path-only", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openWriteHarness(t);
  const before = await h.subjects();
  /** @param {string} text */
  const writeBrief = (text) =>
    briefCommand(h, BRIEF, {
      detail: text,
      /** @param {any} docs */
      documents: (docs) =>
        docs.write(h.abs(BRIEF), `## Goal\n\n${text}\n`, "Brief"),
    });
  await h.wp.run(writeBrief("A"));
  await h.wp.run(writeBrief("B"));
  await h.fire();
  const subjects = await h.subjects();
  assert.equal(subjects.length, before.length + 2);
  assert.deepEqual(subjects.slice(0, 2), [
    "plexus: node22: job.setSection B",
    "plexus: node22: job.setSection A",
  ]);
  assert.equal(
    await h.gitOut(h.dataDir, ["show", `HEAD~1:${BRIEF}`]),
    "## Goal\n\nA\n",
  );
  assert.equal(
    await h.gitOut(h.dataDir, ["show", `HEAD:${BRIEF}`]),
    "## Goal\n\nB\n",
  );
  const message = await h.gitOut(h.dataDir, ["log", "-1", "--format=%B"]);
  assert.match(message, /^Plexus-Command: job\.setSection$/m);
  assert.equal(await h.status(), "");
});

skipOn(
  ["win32"],
  "plan:DS-7-gitignore-symlink-skipped",
  { timeout: TEST_TIMEOUT_MS },
  async (/** @type {import("node:test").TestContext} */ t) => {
    const h = await openWriteHarness(t);
    const outside = path.join(path.dirname(h.dataDir), "secret.txt");
    await fs.writeFile(outside, "TOPSECRET\n");
    await fs.rm(h.abs(".gitignore"));
    await fs.symlink(outside, h.abs(".gitignore"));

    const result = await h.restart({ crashed: true });
    assert.ok(result.gitignore.includes("data"));
    assert.equal(await fs.readFile(outside, "utf8"), "TOPSECRET\n");
    const stat = await fs.lstat(h.abs(".gitignore"));
    assert.ok(stat.isFile() && !stat.isSymbolicLink());
    assert.equal(
      await h.read(".gitignore"),
      `${GITIGNORE_LINES.data.join("\n")}\n`,
    );
    assert.ok(h.logged.some((l) => l.message.includes(".gitignore")));
    const committed = await h.gitOut(h.dataDir, ["show", "HEAD:.gitignore"]);
    assert.equal(count(committed, "TOPSECRET"), 0);
    assert.equal(await h.gitOut(h.dataDir, ["ls-files", ".plexus"]), "");
    assert.equal(await h.status(), "");
  },
);
