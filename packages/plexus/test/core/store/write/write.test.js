import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  COMMIT_DELAY_MS,
  GITIGNORE_LINES,
} from "../../../../src/core/write/index.js";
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
 * exist, no event, no row, nothing to commit.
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
 * which leaves no log line.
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
  // The log lines are written by the time the command replies.
  assert.match(/** @type {string} */ (await h.read(CARD)), /Logged: hello/);
  assert.equal(count(await h.read(CARD), "note: hello"), 1);
  assert.equal(count(await h.read(JOURNAL), "note: hello"), 1);

  // The commit follows within five minutes.
  assert.deepEqual(await h.subjects(), before);
  assert.equal(COMMIT_DELAY_MS, 5 * 60 * 1000);
  assert.deepEqual(
    h.timers.map((x) => x.ms),
    [COMMIT_DELAY_MS],
  );
  await h.fire();
  const message = await h.gitOut(h.dataDir, ["log", "-1", "--format=%B"]);
  assert.equal(
    message.trimEnd(),
    "plexus: node22: job.log hello\n\nnote: hello",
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

test("plan:DS-7-inject-log-lines", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  // A folder where the journal day file belongs: the journal cannot be
  // written. The command still succeeds and the card has its line.
  await fs.mkdir(h.abs(JOURNAL), { recursive: true });
  const reply = await h.wp.run(logCommand(h, "hello"));
  assert.equal(reply.ok, true);
  assert.equal(h.logged.length, 1);
  assert.equal(count(await h.read(CARD), "note: hello"), 1);
  assert.equal(h.all("SELECT * FROM events").length, 1);

  await fs.rm(h.abs(JOURNAL), { recursive: true });
  await h.wp.run(logCommand(h, "again"));
  assert.equal(count(await h.read(JOURNAL), "note: again"), 1);
});

test("plan:DS-7-inject-commit", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  const before = await h.subjects();
  h.inject.failCommits = 1;
  const reply = await h.wp.run(logCommand(h, "hello"));
  assert.equal(reply.ok, true);
  await h.wp.flush();
  assert.deepEqual(await h.subjects(), before);
  assert.ok(h.logged.length > 0);
  const failed = h.all(
    "SELECT data FROM events WHERE type = 'git.commit_failed'",
  );
  assert.equal(failed.length, 1);
  assert.equal(JSON.parse(failed[0].data).repo, "data");
  assert.notEqual(await h.status(), "");

  await h.wp.run(briefCommand(h, BRIEF8));
  await h.wp.flush();
  // The next commit names both commands' work.
  assert.equal((await h.subjects())[0], "plexus: 2 changes");
  const paths = await h.changed(h.dataDir, "HEAD");
  for (const p of [CARD, JOURNAL, BRIEF8]) assert.ok(paths.includes(p), p);
  assert.equal(await h.status(), "");
  assert.equal(count(await h.read(JOURNAL), "git commit failed (data)"), 1);
});

test("plan:DS-7-close-after-failed-commit", {
  timeout: TEST_TIMEOUT_MS,
}, async (t) => {
  const h = await openWriteHarness(t);
  h.inject.failCommits = 1;
  await h.wp.run(logCommand(h, "hello"));
  await h.wp.flush();
  assert.notEqual(await h.status(), "");
  await h.wp.close();
  assert.equal((await h.subjects())[0], "plexus: node22: job.log hello");
  assert.equal(await h.status(), "");
});

test("plan:DS-7-batch", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  const before = (await h.subjects()).length;
  await h.wp.run(logCommand(h, "one"));
  await h.wp.run(logCommand(h, "two"));
  await h.put("jobs/node22/notes/mine.md", "by hand\n");
  await h.put("custom/fragments/mine.md", "by hand\n", h.configDir);
  // One timer, from the first write.
  assert.equal(h.timers.length, 1);
  assert.equal(count(await h.read(CARD), "note: one"), 1);
  assert.equal(count(await h.read(CARD), "note: two"), 1);

  await h.fire();
  // One commit per repository, whoever made the changes.
  assert.equal((await h.subjects()).length, before + 1);
  const message = await h.gitOut(h.dataDir, ["log", "-1", "--format=%B"]);
  assert.equal(message.trimEnd(), "plexus: 2 changes\n\nnote: one\nnote: two");
  assert.deepEqual(
    await h.changed(h.dataDir, "HEAD"),
    [CARD, JOURNAL, "jobs/node22/notes/mine.md"].sort(),
  );
  assert.equal((await h.subjects(h.configDir))[0], "plexus: outside changes");
  assert.equal(await h.status(), "");

  // The next write starts a new timer; the last commit is not named again.
  await h.wp.run(briefCommand(h, BRIEF8));
  assert.equal(h.timers.length, 1);
  await h.fire();
  assert.equal(
    (await h.subjects())[0],
    `plexus: node22: job.setSection ${BRIEF8}`,
  );
});

test("plan:DS-7-batch-serialised", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const h = await openWriteHarness(t);
  const before = (await h.subjects()).length;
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
    // Wait until A is inside step 3, holding the lock: on the event, with a
    // time bound, rather than a tick count.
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
  } finally {
    release();
  }
  await Promise.all([a, b, flushed]);
  assert.deepEqual(order, ["A1", "A3", "A4", "B1", "flush"]);
  assert.equal((await h.subjects()).length, before + 1);
  assert.deepEqual(await h.changed(h.dataDir, "HEAD"), [BRIEF, BRIEF8].sort());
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
  assert.equal((await h.subjects())[0], "plexus: recover uncommitted changes");
  assert.deepEqual(await h.changed(h.dataDir, "HEAD"), [CARD]);
  assert.match(/** @type {string} */ (await h.read(CARD)), /Crashed\./);
  assert.equal(await h.status(), "");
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
  // The .gitignore is repaired before the recovery commit, which holds both.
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
  assert.equal((await h.subjects())[0], "plexus: recover uncommitted changes");
  assert.deepEqual(await h.changed(h.dataDir, "HEAD"), [".gitignore", CARD]);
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
