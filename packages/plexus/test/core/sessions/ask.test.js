// Quick sessions (`session.ask`): what the session starts with, and that it
// leaves no run, notice or card line behind.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createSessionReconciler } from "../../../src/core/sessions/lifecycle.js";
import { repoFolders } from "../../../src/core/sessions/repo-folders.ts";
import { OPTS, openSessionsHarness } from "./harness.js";

const QUESTION = "Which tests need {{job}} on Node 20?\nAnd why?";

test(
  "iter:ASK-2 session.ask starts a quick session with the job and the question in its first message, brought forward, in its own folder",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await h.ok("session.ask", {
      job: "node22",
      question: QUESTION,
    });
    assert.equal(session.role, "quick");
    assert.equal(session.job, "node22");
    assert.equal(session.run, null);
    assert.equal(session.name, "node22-ask");
    assert.equal(session.report_to, "user");
    const [spawn] = h.plugins.params("spawn");
    assert.equal(spawn.role, "quick");
    assert.equal(spawn.foreground, true);
    assert.equal(spawn.parent, undefined);
    assert.deepEqual(spawn.placement, {
      kind: "folder",
      path: path.resolve(h.w.dataDir, "..", "quick"),
    });
    assert.ok(spawn.prompt.endsWith(QUESTION), spawn.prompt);
    assert.match(spawn.prompt, /You only read/);
    assert.doesNotMatch(spawn.prompt.replace(QUESTION, ""), /\{\{/);
    assert.deepEqual(h.permissionCalls, [
      { runtime: "runtime-fake", role: "quick" },
    ]);

    // From a terminal it is the user's too; a second one gets its own name.
    const second = await h.ok(
      "session.ask",
      { job: "node22", question: "Why?" },
      h.tokens.file,
    );
    assert.equal(second.session.name, "node22-ask-2");
    assert.equal(h.plugins.params("spawn")[1].foreground, true);

    const none = await h.call("session.ask", { job: "nope", question: "x" });
    assert.equal(none.error.code, "not_found");
  },
);

test(
  "iter:ASK-3 a question adds no run, card line or notice, also when its tab is closed",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { session } = await h.ok("session.ask", {
      job: "node22",
      question: "Why?",
    });
    h.host.listed = [];
    const r = createSessionReconciler(/** @type {any} */ (h.sessions));
    await r.reconcile(h.w.wp);
    assert.equal(h.row(session.id).state, "live");
    await r.reconcile(h.w.wp);
    assert.equal(h.row(session.id).state, "ended");
    await h.w.fire();
    // Neither the Sessions section nor the Log names it.
    const card = /** @type {string} */ (await h.w.read("jobs/node22/job.md"));
    assert.doesNotMatch(card, /node22-ask|quick/);
    // Only the question itself is kept, for the job's conversation.
    assert.deepEqual(h.all("SELECT kind, mailbox FROM messages"), [
      { kind: "request", mailbox: `session:${session.id}` },
    ]);
    assert.equal((await h.ok("job.show", { id: "node22" })).pending, 0);
  },
);

test(
  "iter:ASK-4 the repository is where the job's own sessions worked, else its charter's; folders that are gone do not count",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const root = path.resolve(h.w.dataDir, "..");
    const repo = (/** @type {string} */ name) => {
      const dir = path.join(root, name);
      fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
      return dir;
    };
    const deps = /** @type {any} */ (h.sessions);
    assert.deepEqual(await repoFolders(deps, "node22"), []);

    const app = repo("app");
    await h.ok("job.setCharter", { id: "node22", text: "Keep going." });
    const charter = path.join(h.w.dataDir, "jobs/node22/charter.md");
    fs.writeFileSync(
      charter,
      fs
        .readFileSync(charter, "utf8")
        .replace(
          "---\n",
          `---\nworktree: ${JSON.stringify({ path: path.join(root, "gone"), repo: app })}\n`,
        ),
    );
    assert.deepEqual(await repoFolders(deps, "node22"), [app]);

    const tree = repo("app-node22");
    await h.ok("session.start", {
      role: "worker",
      job: "node22",
      run: await h.plannedRun(),
      placement: { kind: "worktree", path: tree },
    });
    assert.deepEqual(await repoFolders(deps, "node22"), [tree, app]);
    await h.ok("session.ask", { job: "node22", question: "Where?" });
    const { prompt } = h.plugins.params("spawn").at(-1);
    assert.ok(prompt.includes(`\`${tree}\`, then \`${app}\``), prompt);
  },
);
