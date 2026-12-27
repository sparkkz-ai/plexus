// send_policy.<outlet>.auto_when: rules that send a matching action as auto
// at submit (behaviour `actions.md` "Effective mode", data `config.md`
// section 2).

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { worktreePath } from "../../../src/core/hosts/worktree-path.js";
import { autoRuleFor, globMatch } from "../../../src/core/outbox/auto-when.js";
import { createTempFolders } from "../../helpers/index.js";
import { OPTS, openOutboxHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/** A `push`-shaped action for the fake `integration-github`. */
const PUSH = Object.freeze({
  name: "push",
  target_schema: {
    type: "object",
    required: ["repo", "branch"],
    properties: { repo: { type: "string" }, branch: { type: "string" } },
  },
});

const RULE = Object.freeze({
  name: "push-own-branch",
  action: "push",
  target: { repo: ["example-org/*"], branch: ["iter/*", "fix/**"] },
});

/** A `pr.create`-shaped action for the fake `integration-github`. */
const PR = Object.freeze({
  name: "pr.create",
  target_schema: {
    type: "object",
    required: ["repo", "head", "base"],
    properties: {
      repo: { type: "string" },
      head: { type: "string" },
      base: { type: "string" },
    },
  },
});

/** @param {import("node:test").TestContext} t */
async function harness(t) {
  const h = await openOutboxHarness(t);
  h.plugins.plugins["integration-github"].actions.push(PUSH, PR);
  return h;
}

/**
 * A `worktrees` row as `session.start` writes it for a `new_worktree`
 * placement.
 * @param {import("./harness.js").OutboxHarness} h
 * @param {{ path: string, branch: string, job: string, removed?: number }} wt
 */
function addWorktree(h, wt) {
  h.w.state.db
    .prepare(
      `INSERT INTO worktrees (path, repo, branch, root, created_by_job, created_at, removed_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(
      worktreePath(wt.path),
      path.dirname(wt.path),
      wt.branch,
      path.dirname(wt.path),
      wt.job,
      wt.removed ?? null,
    );
}

/**
 * @param {import("./harness.js").OutboxHarness} h
 * @param {Record<string, unknown>} target
 * @param {string} [job]
 */
async function submitPr(h, target = {}, job) {
  const a = await h.draft({
    action: "pr.create",
    target: {
      repo: "example-org/app",
      head: "iter/x",
      base: "main",
      ...target,
    },
    content: "# Title\nBody",
  });
  if (job !== undefined) h.force(a.id, { job });
  return h.ok("outbox.submit", { id: a.id });
}

/**
 * @param {import("./harness.js").OutboxHarness} h
 * @param {Record<string, unknown>} [target]
 * @param {string} [job]
 */
async function submitPush(h, target = {}, job) {
  const a = await h.draft({
    action: "push",
    target: { repo: "example-org/app", branch: "iter/x", ...target },
    content: "",
  });
  if (job !== undefined) h.force(a.id, { job });
  return h.ok("outbox.submit", { id: a.id });
}

test("plan:AUTO-WHEN-1 glob operators match the whole string", () => {
  /** @type {[string, string, boolean][]} */
  const cases = [
    ["main", "main", true],
    ["main", "Main", false],
    ["main", "main2", false],
    ["main", "xmain", false],
    ["iter/*", "iter/x", true],
    ["iter/*", "iter/", true],
    ["iter/*", "iter/x/y", false],
    ["iter/*", "iterx", false],
    ["fix/**", "fix/a/b/c", true],
    ["fix/**", "fix/a", true],
    ["**", "a/b", true],
    ["*", "a/b", false],
    ["a?c", "abc", true],
    ["a?c", "a/c", false],
    ["a?c", "ac", false],
    ["example-org/*", "example-org/app", true],
    ["example-org/*", "example-org/app/x", false],
    ["example-org/*", "other-org/app", false],
    ["*/app", "example-org/app", true],
    ["a.b+c", "a.b+c", true],
    ["a.b+c", "axb+c", false],
    ["(x)[y]", "(x)[y]", true],
    ["**/z", "a/b/z", true],
  ];
  for (const [glob, text, want] of cases) {
    assert.equal(globMatch(glob, text), want, `${glob} ~ ${text}`);
  }
});

test("plan:AUTO-WHEN-2 autoRuleFor: action, target, jobs and until", () => {
  const row = {
    action: "push",
    target: { repo: "example-org/app", branch: "iter/x", number: 7 },
    job: "plexus-dev",
  };
  const now = Date.parse("2027-03-03T10:00:00Z");
  /** @param {any[]} rules */
  const name = (rules, r = row, at = now) =>
    autoRuleFor({ auto_when: rules }, r, at)?.name ?? null;

  assert.equal(name([RULE]), "push-own-branch");
  assert.equal(name([]), null);
  assert.equal(autoRuleFor({}, row, now), null);
  assert.equal(name([{ ...RULE, action: "comment" }]), null);
  // The first matching rule wins.
  assert.equal(
    name([
      { name: "a", action: "comment" },
      { name: "b", action: "push" },
    ]),
    "b",
  );
  // No target: any target.
  assert.equal(name([{ name: "any", action: "push" }]), "any");
  // Any glob of a field may match; every field must.
  assert.equal(
    name([{ ...RULE, target: { repo: ["x/*"], branch: ["iter/*"] } }]),
    null,
  );
  // A field absent from the target never matches.
  assert.equal(name([{ ...RULE, target: { base: ["**"] } }]), null);
  // A number is matched by its decimal text.
  assert.equal(
    name([{ name: "n", action: "push", target: { number: ["7"] } }]),
    "n",
  );
  // An empty glob list matches nothing.
  assert.equal(name([{ ...RULE, target: { repo: [] } }]), null);
  // jobs
  assert.equal(name([{ ...RULE, jobs: ["plexus-*"] }]), "push-own-branch");
  assert.equal(name([{ ...RULE, jobs: ["other"] }]), null);
  assert.equal(name([{ ...RULE, jobs: ["**"] }], { ...row, job: null }), null);
  // until: matches up to and including the instant.
  const until = "2027-03-03T10:00:00Z";
  assert.equal(name([{ ...RULE, until }], row, now), "push-own-branch");
  assert.equal(name([{ ...RULE, until }], row, now + 1000), null);
  assert.equal(
    name([{ ...RULE, until: "2027-03-03T23:00:00+13:00" }], row, now),
    "push-own-branch",
  );
});

test("behaviour:AC-29", OPTS, async (t) => {
  const h = await harness(t);
  h.plexus.send_policy.github = { mode: "ask", auto_when: [RULE] };
  const s = await submitPush(h);
  assert.equal(s.state, "sent");
  assert.equal(s.policy, "auto");
  assert.equal(s.awaiting, null);
  assert.equal(s.approval.by, "policy");
  assert.equal(s.approval.via, "auto");
  assert.equal(s.approval.rule, "push-own-branch");
  assert.equal(h.plugins.count("actions.send"), 1);
  const log = h.w.all(
    "SELECT data FROM actions_log WHERE action_id = ? AND to_state = 'sending'",
    s.id,
  );
  assert.equal(JSON.parse(log[0].data).approval.rule, "push-own-branch");
  await h.w.fire();
  const text = String(await h.w.read(`actions/2027-03/${s.id}.md`));
  assert.match(text, /rule: push-own-branch/);
  const shown = await h.ok("outbox.show", { id: s.id }, "agent");
  assert.equal(shown.approval.rule, "push-own-branch");
});

test("behaviour:AC-30", OPTS, async (t) => {
  const h = await harness(t);
  h.plexus.send_policy.github = { mode: "ask", auto_when: [RULE] };
  for (const target of [
    { branch: "main" },
    { repo: "other-org/app" },
    { branch: "iter/a/b" },
  ]) {
    const s = await submitPush(h, target);
    assert.equal(s.state, "submitted");
    assert.equal(s.policy, "ask");
    assert.equal(s.awaiting, "user");
    assert.equal(s.approval, null);
  }
  // A comment matches no push rule.
  const a = await h.draft();
  const c = await h.ok("outbox.submit", { id: a.id });
  assert.equal(c.state, "submitted");
  assert.equal(h.plugins.count("actions.send"), 0);
  // fix/** reaches nested branches.
  const f = await submitPush(h, { branch: "fix/a/b" });
  assert.equal(f.state, "sent");
});

test("behaviour:AC-31", OPTS, async (t) => {
  const h = await harness(t);
  h.plexus.send_policy.github = {
    mode: "ask",
    auto_when: [
      { ...RULE, jobs: ["plexus-dev"], until: "2027-03-03T11:00:00Z" },
    ],
  };
  assert.equal((await submitPush(h, {}, "plexus-dev")).state, "sent");
  assert.equal((await submitPush(h, {}, "other")).state, "submitted");
  assert.equal((await submitPush(h)).state, "submitted");
  h.w.clock.set("2027-03-03T11:00:01Z");
  const late = await submitPush(h, {}, "plexus-dev");
  assert.equal(late.state, "submitted");
  assert.equal(late.awaiting, "user");
});

test("behaviour:AC-32", OPTS, async (t) => {
  const h = await harness(t);
  // A target field the action lacks never matches.
  h.plexus.send_policy.github = {
    mode: "ask",
    auto_when: [{ name: "base", action: "push", target: { base: ["**"] } }],
  };
  assert.equal((await submitPush(h)).state, "submitted");
});

test("behaviour:AC-33", OPTS, async (t) => {
  const h = await harness(t);
  // Mode already auto: sent as before, no rule recorded.
  h.plexus.send_policy.github = { mode: "auto", auto_when: [RULE] };
  const s = await submitPush(h);
  assert.equal(s.state, "sent");
  assert.equal(s.approval.via, "auto");
  assert.equal(s.approval.rule, null);
  // A rule loosens an ask override and an ask outlet.
  h.plexus.send_policy.github = {
    mode: "ask",
    actions: { push: "ask" },
    auto_when: [RULE],
  };
  const r = await submitPush(h);
  assert.equal(r.state, "sent");
  assert.equal(r.policy, "auto");
  assert.equal(r.approval.rule, "push-own-branch");
});

test("behaviour:AC-34", OPTS, async (t) => {
  const h = await harness(t);
  // Rules are read at submit only: a pending action is not released by a
  // later rule, and tightening still applies at approval.
  h.plexus.send_policy.github = { mode: "ask", actions: { push: "ask" } };
  const s = await submitPush(h);
  assert.equal(s.state, "submitted");
  h.plexus.send_policy.github = { mode: "ask", auto_when: [RULE] };
  const shown = await h.ok("outbox.show", { id: s.id });
  assert.equal(shown.state, "submitted");
  assert.equal(shown.awaiting, "user");
  assert.equal(h.plugins.count("actions.send"), 0);
  const a = await h.ok("outbox.approve", {
    id: s.id,
    content_sha256: s.content_sha256,
  });
  assert.equal(a.approval.by, "user");
  assert.equal(a.approval.rule, null);
});

test("plan:AUTO-WHEN-3 policy.set round-trips auto_when", OPTS, async (t) => {
  const h = await harness(t);
  await h.w.put("plexus.yaml", "git_commits: true\n", h.w.configDir);
  const seq = h.lastSeq();
  const rule = {
    ...RULE,
    jobs: ["plexus-dev"],
    until: "2027-12-31T00:00:00Z",
    require: [],
  };
  const res = await h.ok("policy.set", { outlet: "github", auto_when: [rule] });
  const github = {
    outlet: "github",
    mode: "ask",
    actions: {},
    projects: {},
    directable: ["label"],
    direct_default: ["pr.create", "ci.rerun"],
    chat_approval: false,
  };
  assert.deepEqual(res.outlets[0], { ...github, auto_when: [rule] });
  const text = String(await h.w.read("plexus.yaml", h.w.configDir));
  assert.match(text, /auto_when:\n/);
  assert.match(text, /name: push-own-branch/);
  assert.deepEqual(
    (await h.ok("policy.show", { outlet: "github" }, "agent")).outlets[0]
      .auto_when,
    [rule],
  );
  const ev = h.events(seq).filter((e) => e.type === "policy.changed");
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0].data, {
    outlet: "github",
    before: {
      ...github,
      direct_default: ["push", "pr.create", "ci.rerun"],
      auto_when: [],
    },
    after: { ...github, auto_when: [rule] },
  });
  // The outbox reads the new rules.
  assert.equal(
    (await submitPush(h, {}, "plexus-dev")).approval.rule,
    rule.name,
  );
  // An empty list removes the rules.
  const r2 = await h.ok("policy.set", { outlet: "github", auto_when: [] });
  assert.deepEqual(r2.outlets[0].auto_when, []);
  assert.doesNotMatch(
    String(await h.w.read("plexus.yaml", h.w.configDir)),
    /push-own-branch/,
  );
});

test("plan:AUTO-WHEN-4 policy.set refuses bad rules", OPTS, async (t) => {
  const h = await harness(t);
  const before = h.rev();
  /** @type {[any, string][]} */
  const bad = [
    [[RULE, RULE], "invalid"],
    [[{ ...RULE, action: "merge" }], "invalid"],
    // The registry's AutoRule shape: refused before the handler.
    [[{ ...RULE, action: "" }], "usage"],
    [[{ action: "push" }], "usage"],
    [[{ ...RULE, colour: "red" }], "usage"],
    [[{ ...RULE, target: { repo: "example-org/*" } }], "usage"],
    [[{ ...RULE, target: { repo: [1] } }], "usage"],
    [[{ ...RULE, until: "tomorrow" }], "usage"],
    [[{ ...RULE, require: ["owned"] }], "usage"],
    [[{ ...RULE, require: ["plexus_worktree", "plexus_worktree"] }], "usage"],
  ];
  for (const [rules, code] of bad) {
    const res = await h.call("policy.set", {
      outlet: "github",
      auto_when: rules,
    });
    refused(res, code);
  }
  refused(await h.call("policy.set", { auto_when: [RULE] }), "usage");
  assert.equal(h.rev(), before);
});

test("plan:AUTO-WHEN-5 autoRuleFor: require conditions", () => {
  const row = { action: "push", target: { branch: "iter/x" }, job: "j" };
  const both = {
    ...RULE,
    target: {},
    require: ["plexus_worktree", "pushed_by_job"],
  };
  /** @param {string[]} held */
  const name = (held) =>
    autoRuleFor({ auto_when: [both] }, row, 0, (c) => held.includes(c))?.name ??
    null;
  assert.equal(name(["plexus_worktree", "pushed_by_job"]), "push-own-branch");
  assert.equal(name(["plexus_worktree"]), null);
  assert.equal(name([]), null);
  // Without a condition reader every condition fails.
  assert.equal(autoRuleFor({ auto_when: [both] }, row, 0), null);
  // An empty require needs nothing.
  assert.equal(
    autoRuleFor({ auto_when: [{ ...both, require: [] }] }, row, 0)?.name,
    "push-own-branch",
  );
});

test("behaviour:AC-35", OPTS, async (t) => {
  const h = await harness(t);
  const dir = path.join(h.w.dataDir, "wt", "app-x");
  fs.mkdirSync(dir, { recursive: true });
  addWorktree(h, { path: dir, branch: "iter/x", job: "plexus-dev" });
  addWorktree(h, {
    path: path.join(h.w.dataDir, "wt", "gone"),
    branch: "iter/x",
    job: "plexus-dev",
    removed: 1,
  });
  h.plexus.send_policy.github = {
    mode: "ask",
    auto_when: [{ ...RULE, require: ["plexus_worktree"] }],
  };
  // The path is compared after resolving it as the worktrees table stores it.
  const unresolved = path.join(dir, "..", "app-x");
  const s = await submitPush(h, { worktree: unresolved }, "plexus-dev");
  assert.equal(s.state, "sent");
  assert.equal(s.approval.rule, "push-own-branch");
  /** @type {[Record<string, unknown>, string | undefined][]} */
  const fails = [
    [{ worktree: dir }, "other"],
    [{ worktree: dir, branch: "iter/y" }, "plexus-dev"],
    [{ worktree: path.join(h.w.dataDir, "wt", "gone") }, "plexus-dev"],
    [{ worktree: path.join(h.w.dataDir, "wt", "none") }, "plexus-dev"],
    [{}, "plexus-dev"],
    [{ worktree: dir }, undefined],
  ];
  for (const [target, job] of fails) {
    const f = await submitPush(h, target, job);
    assert.equal(f.state, "submitted", JSON.stringify(target));
    assert.equal(f.policy, "ask");
    assert.equal(f.awaiting, "user");
  }
  assert.equal(h.plugins.count("actions.send"), 1);
});

test("behaviour:AC-36", OPTS, async (t) => {
  const h = await harness(t);
  const pushed = { ...RULE, name: "push" };
  const pr = {
    name: "pr-own-branch",
    action: "pr.create",
    target: { base: ["main"] },
    require: ["pushed_by_job"],
  };
  const actions = { push: "ask" };
  h.plexus.send_policy.github = { mode: "ask", actions, auto_when: [pr] };
  // No earlier push: the rule does not match.
  assert.equal((await submitPr(h, {}, "plexus-dev")).state, "submitted");
  // A push submitted but not sent does not count.
  assert.equal((await submitPush(h, {}, "plexus-dev")).state, "submitted");
  assert.equal((await submitPr(h, {}, "plexus-dev")).state, "submitted");
  h.plexus.send_policy.github = { mode: "ask", auto_when: [pushed, pr] };
  assert.equal((await submitPush(h, {}, "plexus-dev")).state, "sent");
  const s = await submitPr(h, {}, "plexus-dev");
  assert.equal(s.state, "sent");
  assert.equal(s.approval.rule, "pr-own-branch");
  // Another job, another head, another repo, or no job.
  for (const [
    target,
    job,
  ] of /** @type {[Record<string, unknown>, string | undefined][]} */ ([
    [{}, "other"],
    [{ head: "iter/y" }, "plexus-dev"],
    [{ repo: "example-org/lib" }, "plexus-dev"],
    [{}, undefined],
  ])) {
    const f = await submitPr(h, target, job);
    assert.equal(f.state, "submitted", JSON.stringify(target));
    assert.equal(f.awaiting, "user");
  }
  // A later push to the same branch also counts the earlier one.
  h.plexus.send_policy.github = {
    mode: "ask",
    auto_when: [{ ...RULE, require: ["pushed_by_job"] }],
  };
  assert.equal((await submitPush(h, {}, "plexus-dev")).state, "sent");
  assert.equal(
    (await submitPush(h, { branch: "iter/z" }, "plexus-dev")).state,
    "submitted",
  );
});

test(
  "iter:DIRECT-WORK-2 pushed_by_job holds for the branch of a job's own worktree, which the agent pushed with git",
  OPTS,
  async (t) => {
    const h = await harness(t);
    const { rootDir } = await createTempFolders(t);
    const repo = path.join(rootDir, "app");
    fs.mkdirSync(repo);
    execFileSync("git", ["init", "-q"], { cwd: repo });
    execFileSync(
      "git",
      ["remote", "add", "origin", "git@example.com:Example-Org/app.git"],
      { cwd: repo },
    );
    addWorktree(h, {
      path: path.join(repo, "wt"),
      branch: "iter/x",
      job: "plexus-dev",
    });
    const rule = {
      name: "pr",
      action: "pr.create",
      require: ["pushed_by_job"],
    };
    h.plexus.send_policy.github = { mode: "ask", auto_when: [rule] };
    assert.equal((await submitPr(h, {}, "plexus-dev")).state, "sent");
    for (const [target, job] of /** @type {const} */ ([
      [{}, "other"],
      [{ head: "iter/y" }, "plexus-dev"],
      [{ repo: "example-org/lib" }, "plexus-dev"],
      [{ repo: "org/app" }, "plexus-dev"],
    ])) {
      const f = await submitPr(h, target, job);
      assert.equal(f.state, "submitted", JSON.stringify(target));
    }
    // A push still needs an earlier push, or plexus_worktree.
    h.plexus.send_policy.github = {
      mode: "ask",
      auto_when: [{ ...rule, action: "push" }],
    };
    assert.equal((await submitPush(h, {}, "plexus-dev")).state, "submitted");
  },
);

test("behaviour:AC-37", OPTS, async (t) => {
  const h = await harness(t);
  h.plexus.send_policy.github = {
    mode: "ask",
    auto_when: [
      { ...RULE, name: "needs-wt", require: ["plexus_worktree"] },
      { ...RULE, name: "one-job", jobs: ["plexus-dev"] },
      { ...RULE, name: "expired", until: "2020-01-01T00:00:00Z" },
      { name: "other-target", action: "push", target: { repo: ["x/*"] } },
      { ...RULE, name: "other-action", action: "pr.create" },
    ],
  };
  const s = await submitPush(h, { worktree: "/tmp/none" }, "other");
  assert.equal(s.state, "submitted");
  assert.deepEqual(s.auto_skipped, [
    {
      rule: "needs-wt",
      reason:
        "require plexus_worktree not met: no worktree row for branch iter/x and job other",
    },
    { rule: "one-job", reason: "jobs does not include job other" },
    { rule: "expired", reason: "until 2020-01-01T00:00:00Z has passed" },
  ]);
  // outbox.show returns it while submitted.
  const shown = await h.ok("outbox.show", { id: s.id });
  assert.deepEqual(shown.auto_skipped, s.auto_skipped);
  // No job: the reason names the missing job.
  const n = await submitPush(h, {}, undefined);
  assert.equal(
    n.auto_skipped[0].reason,
    "require plexus_worktree not met: the action has no job",
  );
  assert.equal(
    n.auto_skipped[1].reason,
    "jobs is set and the action has no job",
  );
  // A sent action and a plain ask outlet record nothing.
  h.plexus.send_policy.github = { mode: "ask", auto_when: [RULE] };
  assert.deepEqual((await submitPush(h)).auto_skipped, []);
  h.plexus.send_policy.github = { mode: "ask" };
  assert.deepEqual((await submitPush(h)).auto_skipped, []);
});
